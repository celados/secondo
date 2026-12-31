import { existsSync, realpathSync } from 'node:fs'
import net, { type Socket } from 'node:net'
import { join } from 'node:path'

import { home } from '../wire.ts'

type Answer = {
	id?: number
	ok?: boolean
	result?: unknown
	error?: { code: string; message: string }
	event?: string
}

type Hello = {
	version: string
	recording: boolean
	permissions: { accessibility: boolean; screen: boolean }
}

/** An error Secondo.app answered with; `code` is UPPER_SNAKE. */
class AppError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message)
	}
}

/** Secondo.app's path: the one this CLI is inside of, else the installed one. */
export function appPath() {
	const inside = /^(.*\/Secondo\.app)\/Contents\/Resources\/secondo\.js$/.exec(
		realpathSync(Bun.main),
	)
	const path = inside?.[1] ?? '/Applications/Secondo.app'
	return existsSync(path) ? path : undefined
}

const socketPath = () => join(home(), 'app.sock')

/**
 * One lease on Secondo.app, the process that holds this Mac's permissions. What is
 * started through it ends when the connection does, so it cannot outlive us.
 */
export class AppLease {
	#next = 0
	#pending = new Map<
		number,
		{ resolve: (value: never) => void; reject: (error: Error) => void }
	>()
	#listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
	#rest = ''
	#gone: AppError | undefined
	readonly closed: Promise<void>

	private constructor(private readonly socket: Socket) {
		this.closed = new Promise((resolve) => {
			socket.on('close', () => {
				this.#gone = new AppError('APP_GONE', 'Secondo.app went away.')
				for (const { reject } of this.#pending.values()) reject(this.#gone)
				this.#pending.clear()
				resolve()
			})
		})
		socket.on('error', () => {})
		socket.setEncoding('utf8').on('data', (chunk) => this.#receive(`${chunk}`))
	}

	/** Connects, starting the installed app when it is not running. */
	static async open(signal: AbortSignal) {
		const running = await AppLease.connect()
		if (running) return running
		const path = process.platform === 'darwin' ? appPath() : undefined
		if (!path)
			throw new AppError(
				'APP_MISSING',
				'This needs Secondo.app on this Mac: https://static.celados.com/secondo/latest.dmg.',
			)
		// LaunchServices must start it, or macOS asks this terminal for its permissions.
		Bun.spawn(['/usr/bin/open', '-g', path, '--args', '--background'], {
			stdio: ['ignore', 'ignore', 'ignore'],
		})
		for (let attempt = 0; attempt < 100; attempt++) {
			await Bun.sleep(100)
			signal.throwIfAborted()
			const lease = await AppLease.connect()
			if (lease) return lease
		}
		throw new AppError('APP_TIMEOUT', `${path} did not start in 10 s.`)
	}

	/** Undefined when no Secondo.app is running. */
	static connect() {
		return new Promise<AppLease | undefined>((resolve) => {
			const socket = net.createConnection(socketPath())
			socket.once('connect', () => resolve(new AppLease(socket)))
			socket.once('error', () => resolve(undefined))
		})
	}

	#receive(chunk: string) {
		const lines = (this.#rest + chunk).split('\n')
		this.#rest = lines.pop() ?? ''
		for (const line of lines) {
			const answer = JSON.parse(line) as Answer
			if (answer.event) {
				for (const listener of this.#listeners.get(answer.event) ?? [])
					listener(answer as Record<string, unknown>)
				continue
			}
			if (answer.id === undefined) continue
			const call = this.#pending.get(answer.id)
			this.#pending.delete(answer.id)
			if (answer.ok) call?.resolve(answer.result as never)
			else
				call?.reject(
					new AppError(
						answer.error?.code ?? 'FAILED',
						answer.error?.message ?? 'Secondo.app gave no reason.',
					),
				)
		}
	}

	request<T>(op: string, params: Record<string, unknown> = {}) {
		const id = ++this.#next
		return new Promise<T>((resolve, reject) => {
			if (this.#gone) return reject(this.#gone)
			this.#pending.set(id, { resolve, reject })
			this.socket.write(`${JSON.stringify({ ...params, id, op })}\n`)
		})
	}

	on(event: string, listener: (params: Record<string, unknown>) => void) {
		const listeners = this.#listeners.get(event) ?? new Set()
		this.#listeners.set(event, listeners.add(listener))
		return () => void listeners.delete(listener)
	}

	close() {
		this.socket.destroy()
	}
}

/** For `secondo status`: reads what is there, starts nothing. */
export async function appStatus() {
	const path = appPath()
	const lease = await AppLease.connect()
	if (!lease) return { installed: path ?? false, running: false }
	try {
		const { version, recording, permissions } =
			await lease.request<Hello>('hello')
		return {
			installed: path ?? false,
			running: true,
			version,
			recording,
			permissions,
		}
	} finally {
		lease.close()
	}
}
