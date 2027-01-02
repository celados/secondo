import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DriverProcess } from './driver/sessions.ts'

import { Daemon, serve } from './daemon.ts'

const dirs: string[] = []
afterAll(() =>
	Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))),
)

/** A session as the daemon sees it, without its process. */
function idleSession(daemon: Daemon, name: string) {
	const state = {
		name,
		lastUsed: Date.now(),
		busy: false,
		held: false,
		dead: false,
		untold: false,
		closed: 0,
		close: async () => void state.closed++,
		status: async () => ({ control: 'agent' }),
	}
	daemon.drivers.set(name, state as unknown as DriverProcess)
	return state
}

test('idle sessions close, but not one at work or with the user; an empty daemon stops', async () => {
	const daemon = new Daemon({ timing: { sessionIdleMs: 10_000, emptyMs: 500 } })
	let stopped = false
	daemon.onStop = () => void (stopped = true)
	const [idle, busy, held] = ['idle', 'busy', 'held'].map((name) =>
		idleSession(daemon, name),
	)
	busy!.busy = held!.held = true
	const t0 = Date.now()
	await daemon.sweep(t0 + 5_000)
	expect(daemon.drivers.size).toBe(3)
	await daemon.sweep(t0 + 11_000)
	expect([idle, busy, held].map((session) => session!.closed)).toEqual([
		1, 0, 0,
	])
	busy!.busy = held!.held = false
	await daemon.sweep(t0 + 12_000)
	expect(daemon.drivers.size).toBe(0)
	expect(stopped).toBe(false)
	await daemon.sweep(t0 + 12_600)
	expect(stopped).toBe(true)
})

test('a session the user ended is said once, also after it was swept', async () => {
	const daemon = new Daemon()
	const session = idleSession(daemon, 'default')
	session.dead = session.untold = true
	await daemon.sweep()
	const wait = () =>
		daemon.handle(
			{ op: 'wait', session: 'default', timeoutMs: 100 },
			new AbortController().signal,
		)
	await expect(wait()).rejects.toMatchObject({ code: 'STOPPED_BY_USER' })
	await expect(wait()).rejects.toMatchObject({ code: 'NO_SESSION' })
})

test('stop does not wait forever for a session that will not close', async () => {
	const daemon = new Daemon({ timing: { stopMs: 100 } })
	idleSession(daemon, 'stuck').close = () => new Promise(() => {})
	const started = Date.now()
	await daemon.stop()
	expect(Date.now() - started).toBeLessThan(2_000)
	await expect(
		daemon.handle({ op: 'status' }, new AbortController().signal),
	).rejects.toMatchObject({ code: 'STOPPING' })
})

test('over the socket: status, close, stop', async () => {
	const home = await mkdtemp(join(tmpdir(), 'secondo-home-'))
	dirs.push(home)
	process.env.SECONDO_HOME = home
	try {
		const daemon = new Daemon()
		idleSession(daemon, 'default')
		const served = serve(daemon)
		const { request } = await import('./client.ts')
		// The test daemon answers the handshake, so the client never spawns one.
		await Bun.sleep(50)
		expect(await request({ op: 'status' })).toEqual({
			sessions: [{ name: 'default', idle_s: 0, control: 'agent' }],
		})
		expect(await request({ op: 'close', session: 'default' })).toEqual({
			closed: true,
		})
		expect(await request({ op: 'stop' }, { start: false })).toEqual({
			stopped: true,
		})
		await served
		expect(await request({ op: 'status' }, { start: false })).toBeUndefined()
	} finally {
		delete process.env.SECONDO_HOME
	}
})

test('client preserves daemon error codes on DaemonError', async () => {
	const home = await mkdtemp(join(tmpdir(), 'secondo-errcode-'))
	dirs.push(home)
	process.env.SECONDO_HOME = home
	const net = await import('node:net')
	const { readLine, writeLine, PROTOCOL } = await import('./wire.ts')
	const { DaemonError, request } = await import('./client.ts')
	const packageJson = (
		await import('../package.json', { with: { type: 'json' } })
	).default
	const server = net.createServer((socket) => {
		void (async () => {
			const req = (await readLine(socket)) as { op: string }
			if (req.op === 'hello') {
				writeLine(socket, {
					ok: true,
					result: { protocol: PROTOCOL, version: packageJson.version },
				})
			} else {
				writeLine(socket, {
					ok: false,
					error: { code: 'runtime-failed', message: 'boom' },
				})
			}
			socket.end()
		})()
	})
	await new Promise<void>((resolve) =>
		server.listen(join(home, 'secondod.sock'), resolve),
	)
	try {
		const caught = await request({
			op: 'close',
			session: 's',
		}).catch((e: unknown) => e)
		expect(caught).toBeInstanceOf(DaemonError)
		expect((caught as InstanceType<typeof DaemonError>).code).toBe(
			'RUNTIME_FAILED',
		)
	} finally {
		server.close()
		delete process.env.SECONDO_HOME
	}
})
