import { mkdir, open } from 'node:fs/promises'
import net from 'node:net'

import packageJson from '../package.json' with { type: 'json' }
import {
	type Request,
	type Response,
	PROTOCOL,
	home,
	logPath,
	readLine,
	socketPath,
	writeLine,
} from './wire.ts'

const START_TIMEOUT_MS = 5_000
// The daemon waits up to 20 s for session cleanups when it stops.
const STOP_TIMEOUT_MS = 25_000

class Unreachable extends Error {}

/** An error returned by the secondo daemon; `code` is UPPER_SNAKE. */
export class DaemonError extends Error {
	readonly code: string
	constructor(code: string, message: string) {
		super(message)
		const normalized = code
			.replace(/[^A-Za-z0-9]+/g, '_')
			.toUpperCase()
			.replace(/^_+|_+$/g, '')
		this.code = /^[A-Z][A-Z0-9_]+$/.test(normalized)
			? normalized
			: 'DAEMON_ERROR'
	}
}

/** One request to the running daemon; `Unreachable` when there is none. */
async function send(request: Request, timeoutMs?: number): Promise<Response> {
	const socket = await new Promise<net.Socket>((resolve, reject) => {
		const candidate = net.createConnection(socketPath())
		candidate.once('connect', () => resolve(candidate))
		candidate.once('error', (error) => reject(new Unreachable(error.message)))
	})
	try {
		writeLine(socket, request)
		const response = readLine(socket) as Promise<Response>
		if (!timeoutMs) return await response
		let timer: Timer | undefined
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() =>
					reject(
						new Error(
							`The secondo daemon did not answer ${request.op} in time.`,
						),
					),
				timeoutMs,
			)
		})
		try {
			return await Promise.race([response, timeout])
		} finally {
			clearTimeout(timer)
		}
	} finally {
		socket.destroy()
	}
}

type State = 'yes' | 'no' | 'stopping' | 'missing'

async function state(): Promise<State> {
	try {
		const response = await send({ op: 'hello' }, 5_000)
		if (!response.ok) return 'stopping'
		const { protocol, version } = response.result as Record<string, unknown>
		return protocol === PROTOCOL && version === packageJson.version
			? 'yes'
			: 'no'
	} catch (error) {
		if (error instanceof Unreachable) return 'missing'
		throw error
	}
}

/** Waits for one of `states`; a concurrent CLI may get there first. */
async function until(states: State[], timeoutMs = START_TIMEOUT_MS) {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		const now = await state()
		if (states.includes(now)) return now
		await Bun.sleep(50)
	}
	throw new Error(
		`The secondo daemon did not become ${states.join(' or ')} in time; see ${logPath()}.`,
	)
}

/** Starts the daemon if none (or another build) is serving the socket. */
async function ensureDaemon() {
	let now = await state()
	if (now === 'yes') return
	if (now === 'no') await send({ op: 'stop' }, STOP_TIMEOUT_MS).catch(() => {})
	// A stopping daemon finishes its cleanups first.
	if (now !== 'missing') now = await until(['missing', 'yes'], STOP_TIMEOUT_MS)
	if (now === 'yes') return
	await mkdir(home(), { recursive: true, mode: 0o700 })
	const log = await open(logPath(), 'a')
	Bun.spawn([process.execPath, Bun.main, '@daemon'], {
		// Not the first caller's directory: it may be a worktree removed later.
		cwd: home(),
		stdin: 'ignore',
		stdout: log.fd,
		stderr: log.fd,
		// Its own process group: a Ctrl-C or killed shell must not reach it.
		detached: true,
	}).unref()
	await log.close()
	// Losing a concurrent start is fine: the winner answers.
	await until(['yes'])
}

/**
 * Sends `request`, starting the daemon on demand. Without `start`, a missing
 * daemon answers `undefined` instead.
 */
export async function request(
	request: Request,
	options: { start?: boolean } = { start: true },
): Promise<unknown> {
	for (let attempt = 0; ; attempt++) {
		if (options.start) await ensureDaemon()
		let response: Response
		try {
			response = await send(
				request,
				request.op === 'stop' ? STOP_TIMEOUT_MS : undefined,
			)
		} catch (error) {
			if (!(error instanceof Unreachable)) throw error
			if (!options.start) return undefined
			// It stopped between the handshake and this request.
			if (attempt) throw error
			continue
		}
		if (response.ok) return response.result
		// An idle daemon was exiting just as this request arrived; ensureDaemon waits it out.
		if (
			response.error.code.toUpperCase() === 'STOPPING' &&
			options.start &&
			!attempt
		)
			continue
		throw new DaemonError(response.error.code, response.error.message)
	}
}
