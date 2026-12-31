import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import net, { type Socket } from 'node:net'

import packageJson from '../package.json' with { type: 'json' }
import { finishedCapture } from './capture/finished.ts'
import { DriverError } from './driver/errors.ts'
import { DriverProcess, LOST, stopped } from './driver/sessions.ts'
import { pruneShots } from './shots.ts'
import {
	type Request,
	type Response,
	PROTOCOL,
	home,
	lockPath,
	profilesDir,
	readLine,
	shotsDir,
	socketPath,
	writeLine,
} from './wire.ts'

type Timing = {
	/** A session with no call for this long closes (JavaScript state dropped). */
	sessionIdleMs: number
	/** The daemon exits once it has had no session for this long. */
	emptyMs: number
	sweepMs: number
	/** How long `stop` waits for session cleanups before exiting anyway. */
	stopMs: number
}

const defaultTiming: Timing = {
	sessionIdleMs: 15 * 60_000,
	emptyMs: 10_000,
	sweepMs: 5_000,
	stopMs: 20_000,
}

/**
 * Owns every session for the user. Requests come from short-lived CLI
 * processes; sessions outlive them and end by `close`, by idling out, or
 * with the daemon.
 */
export class Daemon {
	readonly drivers = new Map<string, DriverProcess>()
	/** Sessions the person ended between two calls, until the next call hears of it. */
	readonly #stopped = new Map<string, number>()
	#closing = new Set<Promise<void>>()
	#emptySince = Date.now()
	#stopping: Promise<void> | undefined
	onStop: () => Promise<void> | void = () => {}

	constructor(private readonly options: { timing?: Partial<Timing> } = {}) {}

	get timing(): Timing {
		return { ...defaultTiming, ...this.options.timing }
	}

	async handle(request: Request, signal: AbortSignal): Promise<unknown> {
		if (this.#stopping && request.op !== 'stop')
			throw Object.assign(new Error('The secondo daemon is stopping.'), {
				code: 'STOPPING',
			})
		switch (request.op) {
			case 'hello':
				return { protocol: PROTOCOL, version: packageJson.version }
			case 'exec': {
				const { session, code, timeoutMs, caller } = request
				const known = this.#driver(session)
				const driver = known && !known.dead ? known : new DriverProcess(session)
				this.drivers.set(session, driver)
				const late = AbortSignal.timeout(timeoutMs)
				return driver.exec(code, caller, AbortSignal.any([signal, late]))
			}
			case 'capture': {
				const { work } = request
				if (work.action === 'wait' && work.capture)
					return this.#waitFor(work, signal)
				const driver = this.#driver(request.session)
				if (driver && !driver.dead) return driver.capture(work, signal)
				throw new DriverError(
					'CAPTURE_UNSUPPORTED',
					`There is no session \`${request.session}\` to film. Open a window with \`secondo exec\` first.`,
				)
			}
			case 'wait': {
				const driver = this.#driver(request.session)
				if (!driver || driver.dead)
					throw new DriverError(
						'NO_SESSION',
						`There is no session \`${request.session}\`; its windows are closed. Start anew with \`secondo exec\`.`,
					)
				const late = AbortSignal.timeout(request.timeoutMs)
				try {
					return await driver.wait(AbortSignal.any([signal, late]))
				} catch (error) {
					if (!late.aborted || signal.aborted) throw error
					return {
						control: 'user',
						note: 'The user still has it. Wait again; do not go on without them.',
					}
				}
			}
			case 'close': {
				const driver = this.drivers.get(request.session)
				if (driver) await this.#closeDriver(driver)
				return { closed: Boolean(driver) }
			}
			case 'status': {
				const now = Date.now()
				return {
					sessions: await Promise.all(
						[...this.drivers.values()]
							.filter((driver) => !driver.dead)
							.map(async (driver) => ({
								name: driver.name,
								idle_s: Math.round((now - driver.lastUsed) / 1000),
								...(await driver.status()),
							})),
					),
				}
			}
			case 'stop':
				await this.stop()
				return { stopped: true }
		}
	}

	/** The session's process; throws, once, if the person has ended it. */
	#driver(name: string) {
		const driver = this.drivers.get(name)
		if (driver?.dead && driver.untold) {
			driver.untold = false
			throw stopped()
		}
		if (this.#stopped.delete(name)) throw stopped()
		return driver
	}

	/** The recording may be any session's, and may not be written yet. */
	async #waitFor(
		work: { action: 'wait'; capture?: string },
		signal: AbortSignal,
	) {
		const asked = [...this.drivers.values()]
			.filter((driver) => !driver.dead)
			.map(async (driver) => {
				try {
					return { value: await driver.capture(work, signal) }
				} catch (error) {
					const { code } = error as DriverError
					// Not this one's; the others may still know.
					if (code === 'NO_CAPTURE' || code === LOST) throw error
					return { error }
				}
			})
		const answer = await Promise.any(asked).catch(() => undefined)
		if (answer?.error) throw answer.error
		if (answer) return answer.value
		// Of no session here: its folder has all there is to know.
		return finishedCapture(work.capture!)
	}

	#closeDriver(driver: DriverProcess, now = Date.now()) {
		if (this.drivers.get(driver.name) === driver) {
			this.drivers.delete(driver.name)
			if (driver.dead && driver.untold) this.#stopped.set(driver.name, now)
		}
		const closing = driver.close().finally(() => {
			this.#closing.delete(closing)
			this.#emptySince = now
		})
		this.#closing.add(closing)
		return closing
	}

	/** Closes idle sessions, and stops an empty daemon. */
	async sweep(now = Date.now()) {
		const { sessionIdleMs, emptyMs } = this.timing
		// A forgotten recording ends with its session, finished rather than lost.
		for (const driver of [...this.drivers.values()])
			if (
				driver.dead ||
				(!driver.busy && !driver.held && now - driver.lastUsed >= sessionIdleMs)
			)
				await this.#closeDriver(driver, now)
		for (const [name, at] of this.#stopped)
			if (now - at >= sessionIdleMs) this.#stopped.delete(name)
		if (
			!this.drivers.size &&
			!this.#stopped.size &&
			!this.#closing.size &&
			now - this.#emptySince >= emptyMs
		)
			await this.stop()
	}

	/** Closes every session (canceling running calls), then stops serving. */
	stop() {
		this.#stopping ??= (async () => {
			for (const driver of [...this.drivers.values()])
				void this.#closeDriver(driver)
			const started = Date.now()
			await Promise.race([
				Promise.allSettled([...this.#closing]),
				Bun.sleep(this.timing.stopMs),
			])
			console.error(`secondod: stopping after ${Date.now() - started} ms`)
			await this.onStop()
		})()
		return this.#stopping
	}
}

/**
 * Serves `daemon` on the user's socket until it stops. A lock file held for
 * the daemon's lifetime makes start-up exclusive, so a stale socket is only
 * ever removed by the one daemon about to listen on it.
 */
export async function serve(daemon = new Daemon()) {
	await mkdir(home(), { recursive: true, mode: 0o700 })
	if (!(await lock())) return
	const path = socketPath()
	await rm(path, { force: true })
	// What sessions that were killed left behind; none of this daemon's runs yet.
	await rm(profilesDir(), { recursive: true, force: true }).catch(() => {})
	const server = net.createServer((socket) => void connection(daemon, socket))
	const timer = setInterval(() => void daemon.sweep(), daemon.timing.sweepMs)
	const closed = new Promise<void>((resolve) => {
		daemon.onStop = async () => {
			clearInterval(timer)
			await rm(path, { force: true })
			await rm(lockPath(), { force: true })
			server.close(() => resolve())
		}
	})
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject)
		server.listen(path, () => resolve())
	})
	await chmod(path, 0o600)
	void pruneShots(shotsDir())
	// Started detached; a closing terminal must not take the sessions with it.
	process.on('SIGHUP', () => {})
	process.once('SIGTERM', () => void daemon.stop())
	process.once('SIGINT', () => void daemon.stop())
	await closed
}

/**
 * Takes the daemon lock; false when a live daemon holds it. A lock whose
 * process is gone, or that is old and has no socket answering (its pid was
 * reused), is stale.
 */
async function lock(): Promise<boolean> {
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			await writeFile(lockPath(), String(process.pid), { flag: 'wx' })
			return true
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
		}
		const held = await readFile(lockPath(), 'utf8').catch(() => '')
		const info = await stat(lockPath()).catch(() => undefined)
		const owner = Number(held)
		const live =
			owner > 0 &&
			running(owner) &&
			(Date.now() - (info?.mtimeMs ?? 0) < 30_000 || (await answers()))
		if (live) return false
		// Only remove the lock we judged stale, not one a racing start just took.
		if ((await readFile(lockPath(), 'utf8').catch(() => '')) === held)
			await rm(lockPath(), { force: true })
	}
	return false
}

function answers() {
	return new Promise<boolean>((resolve) => {
		const socket = net.createConnection(socketPath())
		socket.once('connect', () => {
			socket.destroy()
			resolve(true)
		})
		socket.once('error', () => resolve(false))
	})
}

function running(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

async function connection(daemon: Daemon, socket: Socket) {
	const abort = new AbortController()
	// The CLI hung up (Ctrl-C, a killed shell): cancel its request.
	socket.once('close', () => abort.abort())
	socket.on('error', () => {})
	let response: Response
	try {
		const request = (await readLine(socket)) as Request
		response = { ok: true, result: await daemon.handle(request, abort.signal) }
	} catch (error) {
		response = {
			ok: false,
			error: {
				code: (error as { code?: string }).code ?? 'FAILED',
				message: error instanceof Error ? error.message : String(error),
			},
		}
	}
	if (!socket.destroyed) {
		writeLine(socket, response)
		socket.end()
	}
}
