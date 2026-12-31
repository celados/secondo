import type { Subprocess } from 'bun'

import type { Caller } from '../caller.ts'

import { home } from '../wire.ts'
import { DriverError } from './errors.ts'

export type CaptureAction =
	| { action: 'start'; options: { label?: string; fps?: number } }
	| { action: 'mark'; name: string; note?: string }
	| { action: 'pause' | 'resume' | 'stop' }
	| { action: 'wait'; capture?: string }

type Work =
	| { op: 'exec'; code: string; caller: Caller }
	| ({ op: 'capture' } & CaptureAction)
	| { op: 'wait' }
	| { op: 'status' }
	| { op: 'close' }
export type SessionRequest = { id: number } & Work
export type SessionReply = { id: number } & (
	| { ok: true; result: unknown }
	| { ok: false; error: { code: string; message: string } }
)

/** The session cannot go on; its process ends. */
export const LOST = 'SESSION_LOST'

/** The person ended the session. */
const STOPPED = 'STOPPED_BY_USER'
export const stopped = () =>
	new DriverError(
		STOPPED,
		'The user ended this session from the menu bar; its windows are closed, and what was filmed until then is kept. Do not start it again on your own: ask the user first.',
	)

/** What Secondo.app sends a session that does not end when the person asks. */
const ENDED_BY_APP = 'SIGUSR2'

/** Long enough to finish a film; then the process is ended anyway. */
const CLOSE_MS = 15_000
/** A cancelled script that never yields cannot be stopped any other way. */
const CANCEL_MS = 5_000

/**
 * The daemon's side of a driver session: a process of its own, so a script that
 * blocks or crashes takes nothing else with it, and killing it cleans it up.
 */
export class DriverProcess {
	lastUsed = Date.now()
	#busy = 0
	#next = 0
	/** `own`: the work of an agent in this session, not a question about it. */
	#waiting = new Map<
		number,
		{
			resolve: (value: unknown) => void
			reject: (error: Error) => void
			own: boolean
		}
	>()
	#queue: Promise<unknown> = Promise.resolve()
	readonly #process: Subprocess
	dead = false
	/** The person ended it, and no call has heard so yet. */
	untold = false
	/** The person has its windows: however long that takes, it is not idle. */
	held = false

	constructor(readonly name: string) {
		this.#process = Bun.spawn([process.execPath, Bun.main, '@session', name], {
			cwd: home(),
			stdin: 'ignore',
			stdout: 'inherit',
			stderr: 'inherit',
			serialization: 'json',
			ipc: (reply: SessionReply | { stopped: true } | { held: boolean }) => {
				if ('held' in reply) {
					this.held = reply.held
					this.lastUsed = Date.now()
					return
				}
				if ('stopped' in reply) {
					this.untold = true
					return
				}
				const call = this.#waiting.get(reply.id)
				this.#waiting.delete(reply.id)
				if (reply.ok) return call?.resolve(reply.result)
				if (reply.error.code === LOST) {
					// It has told why; the next call gets a new one.
					this.dead = true
					this.#process.kill()
				}
				if (reply.error.code === STOPPED && call) this.untold = false
				call?.reject(new DriverError(reply.error.code, reply.error.message))
			},
			onExit: (_, code, signal) => {
				this.dead = true
				// One that no longer listens is ended by Secondo.app itself.
				const byPerson = signal === ENDED_BY_APP
				if (byPerson) this.untold = true
				const lost = new DriverError(
					LOST,
					`The driver session ended (${signal ?? `exit ${code}`}); its windows are closed. The next call starts a new one.`,
				)
				for (const { reject, own } of this.#waiting.values()) {
					if (byPerson && own) this.untold = false
					reject(byPerson && own ? stopped() : lost)
				}
				this.#waiting.clear()
			},
		})
	}

	/** A call is queued or running. */
	get busy() {
		return this.#busy > 0
	}

	async #ask<T>(work: Work, signal?: AbortSignal): Promise<T> {
		signal?.throwIfAborted()
		if (this.dead) throw new DriverError(LOST, 'The driver session ended.')
		const id = ++this.#next
		const { promise, resolve, reject } = Promise.withResolvers<unknown>()
		const own =
			work.op === 'exec' ||
			work.op === 'wait' ||
			(work.op === 'capture' && !('capture' in work && work.capture))
		this.#waiting.set(id, { resolve, reject, own })
		this.#process.send({ ...work, id })
		let timer: Timer | undefined
		const cancel = () => {
			// Only a script needs stopping; whoever waited for a film just leaves.
			if (work.op !== 'exec') {
				this.#waiting.delete(id)
				return reject(signal!.reason)
			}
			const timedOut = signal!.reason?.name === 'TimeoutError'
			if (!this.dead) this.#process.send({ cancel: id, timedOut })
			timer = setTimeout(() => this.#process.kill('SIGKILL'), CANCEL_MS)
		}
		signal?.addEventListener('abort', cancel, { once: true })
		// Being asked how it is does not keep a session alive.
		const used = work.op !== 'status'
		this.#busy++
		if (used) this.lastUsed = Date.now()
		try {
			return (await promise) as T
		} finally {
			clearTimeout(timer)
			signal?.removeEventListener('abort', cancel)
			this.#busy--
			if (used) this.lastUsed = Date.now()
		}
	}

	/** Scripts of one session run one at a time. */
	exec(code: string, caller: Caller, signal: AbortSignal) {
		const next = this.#queue.then(() =>
			this.#ask<{ isError: boolean; text: string }>(
				{ op: 'exec', code, caller },
				signal,
			),
		)
		this.#queue = next.catch(() => {})
		return next
	}

	capture(action: CaptureAction, signal: AbortSignal) {
		return this.#ask({ op: 'capture', ...action }, signal)
	}

	/** What it holds; nothing when a script keeps it from answering. */
	status() {
		return Promise.race([
			this.#ask<object>({ op: 'status' }).catch(() => ({})),
			Bun.sleep(1_000).then(() => ({ busy: true })),
		])
	}

	/** Until the person has handed the windows back. */
	wait(signal: AbortSignal) {
		return this.#ask<object>({ op: 'wait' }, signal)
	}

	async close() {
		if (this.dead) return
		const timer = setTimeout(() => this.#process.kill('SIGKILL'), CLOSE_MS)
		// It answers and exits; an exit without an answer is just as closed.
		await this.#ask({ op: 'close' }).catch(() => {})
		await this.#process.exited
		clearTimeout(timer)
	}
}
