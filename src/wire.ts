import type { Socket } from 'node:net'

import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Caller } from './caller.ts'
import type { CaptureAction } from './driver/sessions.ts'

/**
 * The CLI and its daemon speak one JSON line each way per connection: one
 * request, one response, then the daemon ends the socket. A client that hangs
 * up early cancels its request.
 */
export const PROTOCOL = 7

export type Request =
	| { op: 'hello' }
	| {
			op: 'exec'
			session: string
			code: string
			timeoutMs: number
			caller: Caller
	  }
	| { op: 'capture'; session: string; work: CaptureAction }
	| { op: 'wait'; session: string; timeoutMs: number }
	| { op: 'close'; session: string }
	| { op: 'status' }
	| { op: 'stop' }

/** What a script prints: its text, and a file path per image. */
export type CallOutput = { isError: boolean; text: string }

export type Response =
	| { ok: true; result: unknown }
	| { ok: false; error: { code: string; message: string } }

/** State lives under `$SECONDO_HOME` (default `~/.agents/secondo`). */
export function home() {
	return process.env.SECONDO_HOME ?? join(homedir(), '.agents', 'secondo')
}

export const socketPath = () => join(home(), 'secondod.sock')
export const lockPath = () => join(home(), 'secondod.lock')
export const shotsDir = () => join(home(), 'shots')
/** Full copies of results too long to print. */
export const outDir = () => join(home(), 'out')
/** Browser profiles, each for one window's life. */
export const profilesDir = () => join(home(), 'profiles')
/** One folder per recording; they are the user's, stay, and are where the user looks. */
export const capturesDir = () =>
	process.env.SECONDO_HOME
		? join(home(), 'captures')
		: join(homedir(), 'Movies', 'Secondo')
export const logPath = () => join(home(), 'daemon.log')

/** Reads the first JSON line from `socket`. */
export function readLine(socket: Socket): Promise<unknown> {
	return new Promise((resolve, reject) => {
		let buffer = ''
		const onData = (chunk: Buffer) => {
			buffer += chunk.toString('utf8')
			const newline = buffer.indexOf('\n')
			if (newline === -1) return
			done()
			try {
				resolve(JSON.parse(buffer.slice(0, newline)))
			} catch (error) {
				reject(error)
			}
		}
		const onEnd = () => {
			done()
			reject(new Error('Connection closed before a response.'))
		}
		const onError = (error: Error) => {
			done()
			reject(error)
		}
		const done = () => {
			socket.off('data', onData)
			socket.off('end', onEnd)
			socket.off('error', onError)
		}
		socket.on('data', onData)
		socket.once('end', onEnd)
		socket.once('error', onError)
	})
}

export function writeLine(socket: Socket, value: unknown) {
	socket.write(`${JSON.stringify(value)}\n`)
}
