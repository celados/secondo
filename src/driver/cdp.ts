import type { Readable, Writable } from 'node:stream'

type Message = {
	id?: number
	method?: string
	params?: Record<string, unknown>
	sessionId?: string
	result?: Record<string, unknown>
	error?: { message: string }
}

type Listener = (params: Record<string, unknown>, sessionId?: string) => void

/**
 * The DevTools protocol over Chromium's `--remote-debugging-pipe`: JSON
 * messages, each ended by a NUL. The browser quits when the pipe closes, so it
 * cannot outlive the process that holds the other end.
 */
export class Cdp {
	#next = 0
	#pending = new Map<
		number,
		{
			resolve: (value: never) => void
			reject: (error: Error) => void
			method: string
		}
	>()
	#listeners = new Map<string, Set<Listener>>()
	#write: Writable
	#closed: Error | undefined

	/** `toBrowser` is the browser's fd 3, `fromBrowser` its fd 4. */
	constructor(toBrowser: Writable, fromBrowser: Readable) {
		this.#write = toBrowser
		this.#write.on('error', () => this.close())
		let rest = ''
		const decoder = new TextDecoder()
		fromBrowser
			.on('data', (chunk) => {
				const parts = (
					rest + decoder.decode(chunk as Buffer, { stream: true })
				).split('\0')
				rest = parts.pop() ?? ''
				for (const part of parts) this.#receive(JSON.parse(part) as Message)
			})
			.on('error', () => this.close())
			.on('close', () => this.close())
	}

	#receive(message: Message) {
		if (message.id !== undefined) {
			const call = this.#pending.get(message.id)
			this.#pending.delete(message.id)
			if (message.error)
				call?.reject(new Error(`${call.method}: ${message.error.message}`))
			else call?.resolve((message.result ?? {}) as never)
			return
		}
		for (const listener of this.#listeners.get(message.method ?? '') ?? [])
			listener(message.params ?? {}, message.sessionId)
	}

	send<T = Record<string, unknown>>(
		method: string,
		params: Record<string, unknown> = {},
		sessionId?: string,
	): Promise<T> {
		if (this.#closed) return Promise.reject(this.#closed)
		const id = ++this.#next
		return new Promise<T>((resolve, reject) => {
			this.#pending.set(id, { resolve, reject, method })
			this.#write.write(
				`${JSON.stringify({ id, method, params, sessionId })}\0`,
			)
		})
	}

	/** Returns the function that stops listening. */
	on(method: string, listener: Listener) {
		const set = this.#listeners.get(method) ?? new Set()
		this.#listeners.set(method, set.add(listener))
		return () => void set.delete(listener)
	}

	close() {
		if (this.#closed) return
		this.#closed = new Error('The isolated browser is gone.')
		this.#write.destroy()
		for (const { reject } of this.#pending.values()) reject(this.#closed)
		this.#pending.clear()
	}
}
