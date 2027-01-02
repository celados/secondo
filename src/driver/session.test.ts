import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { headlessChromium as chromium } from './headless.ts'
import { hostMs } from './host-clock.ts'

const ENTRY = join(import.meta.dir, '../main.ts')

// The real CLI, daemon and session process, in a home of their own.
let home: string
let host: net.Server
/** What each connection films. */
const films = new WeakMap<
	net.Socket,
	{ path: string; since: number; ms: number }
>()
/** The connection that began a session last. */
let lease: net.Socket | undefined
let finishing = 0
const asked: string[] = []
/** What each session has told the menu bar, and the connection it did so on. */
const reports: Record<string, Record<string, unknown>[]> = {}
const leases: Record<string, net.Socket> = {}
const tell = (session: string, event: string, fields = {}) =>
	leases[session]!.write(`${JSON.stringify({ event, ...fields })}\n`)

const take = (session: string) =>
	tell(session, 'control.takeRequested', { before: hostMs() + 3_000 })

/** Secondo.app's socket, without its macOS side. */
function answer(socket: net.Socket, op: string, args: Record<string, unknown>) {
	const film = films.get(socket)
	asked.push(op)
	const now = hostMs()
	const surface = {
		windowId: 7,
		app: 'Chromium',
		bundleId: '',
		title: 'Shop',
		frame: [0, 38, 1000, 700],
		scale: 1,
		contentRect: [0, 0, 1000, 700],
	}
	switch (op) {
		case 'display.main':
			return { frame: [0, 0, 1920, 1080], scale: 1 }
		case 'windows':
			return {
				windows: [
					{
						windowId: 7,
						pid: args.pid,
						app: 'Chromium',
						title: 'Shop',
						layer: 0,
						frame: surface.frame,
						onScreen: true,
					},
				],
			}
		case 'capture.start':
			films.set(socket, { path: String(args.path), since: now, ms: 0 })
			return {
				hostMs: now,
				videoMs: 0,
				width: 1000,
				height: 700,
				fps: 60,
				surface,
			}
		case 'capture.pause':
			film!.ms += now - film!.since
			return { hostMs: now, videoMs: film!.ms }
		case 'capture.resume':
			film!.since = now
			return { hostMs: now, videoMs: film!.ms, surface }
		case 'control.restore':
			return { exact: socket !== leases.racing }
		case 'capture.stop': {
			const frames = Math.ceil(((film!.ms + now - film!.since) * 60) / 1000) + 1
			void writeFile(film!.path, 'video')
			return {
				frames,
				missed: 0,
				held: 0,
				file: { width: 1000, height: 700, fps: 60, frames, maxDriftMs: 0 },
			}
		}
	}
	return {}
}

beforeAll(async () => {
	home = await mkdtemp(join(tmpdir(), 'cua-driver-'))
	host = net.createServer((socket) => {
		let rest = ''
		socket.on('error', () => {})
		socket.setEncoding('utf8').on('data', (chunk) => {
			const lines = (rest + String(chunk)).split('\n')
			rest = lines.pop()!
			for (const line of lines) {
				const { id, op, ...args } = JSON.parse(line)
				if (op === 'session.begin') lease = socket
				if (op === 'session.report') {
					leases[args.name] = socket
					;(reports[args.name] ??= []).push(args)
				}
				const reply = `${JSON.stringify({ id, ok: true, result: answer(socket, op, args) })}\n`
				setTimeout(
					() => socket.write(reply),
					op === 'capture.stop'
						? finishing
						: op === 'capture.start' && socket === leases.racing
							? 2_500
							: 0,
				)
			}
		})
	})
	await new Promise<void>((resolve) =>
		host.listen(join(home, 'app.sock'), resolve),
	)
	if (chromium) {
		const folder = join(
			home,
			'chromium/1/Google Chrome for Testing.app/Contents/MacOS',
		)
		await mkdir(folder, { recursive: true })
		// It looks for its resources beside itself, so not a link.
		await writeFile(
			join(folder, 'Google Chrome for Testing'),
			`#!/bin/sh\nexec '${chromium}' "$@"\n`,
			{ mode: 0o755 },
		)
	}
	await writeFile(
		join(home, 'shop.html'),
		'<title>Shop</title><button onclick="document.title=\'Saved\'">Save</button>',
	)
	await writeFile(
		join(home, 'form.html'),
		'<label>Code <input id="code"></label>',
	)
})

afterAll(async () => {
	await secondo(['stop'])
	host.close()
	await rm(home, { recursive: true, force: true })
})

async function secondo(args: string[], stdin = '') {
	const child = Bun.spawn([process.execPath, ENTRY, ...args], {
		cwd: home,
		env: { ...process.env, SECONDO_HOME: home, OPENCODE_BROWSER_PORT: '1' },
		stdin: new Blob([stdin]),
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [out, err, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	return { out: out + err, code }
}
const exec = (session: string, code: string, ...flags: string[]) =>
	secondo(['exec', '--session', session, ...flags, '--code', '-'], code)

describe.concurrent('exec', () => {
	test('keeps bindings, and says what went wrong', async () => {
		await exec('repl', 'const a = await Promise.resolve(2)')
		expect((await exec('repl', 'console.log("a is"); a')).out).toBe('a is\n2\n')
		const bad = await exec('repl', 'console.log("before"); nope()')
		expect(bad.code).not.toBe(0)
		expect(bad.out).toContain('before')
		expect(bad.out).toContain('ReferenceError: nope is not defined')
		expect(
			(await exec('repl', 'await secondo.open({ urls: [] })')).out,
		).toContain('INVALID_INPUT')
		expect((await exec('repl', 'capture.start()')).out).toContain('NO_WINDOW')
	})

	test('a script that never yields loses its session, not the daemon', async () => {
		await exec('stuck', 'const a = 1')
		const stuck = await exec('stuck', 'while (true) {}', '--timeout_ms', '100')
		expect(stuck.out).toContain('SESSION_LOST')
		expect((await exec('stuck', 'typeof a')).out).toBe('undefined\n')
	}, 15_000)

	test('a cancelled script does not come back in the next call', async () => {
		// Started beforehand: a call cancelled before its script begins runs nothing.
		await exec('ghost', '1')
		const late = await exec(
			'ghost',
			'let ran = "no"; try { await sleep(900) } catch {}; await new Promise((r) => setTimeout(r, 300)); capture.status(); ran = "yes"; try { capture.stop() } catch (e) { ran = e.code }',
			'--timeout_ms',
			'400',
		)
		expect(late.out).toContain('TIMED_OUT')
		// Its next step finds its own call over, not this one.
		expect((await exec('ghost', 'await sleep(600); ran')).out).toBe(
			'TIMED_OUT\n',
		)
		await exec(
			'ghost',
			`let opened; try { await sleep(900) } catch {}
			try { await secondo.open({ browser: { urls: ['about:blank'] }, size: { width: 9000, height: 9000 } }) } catch (e) { opened = e.code }`,
			'--timeout_ms',
			'400',
		)
		expect((await exec('ghost', 'await sleep(200); opened')).out).toBe(
			'TIMED_OUT\n',
		)
	})

	test('a call whose shell is killed is cancelled', async () => {
		await exec('hung', '1')
		const child = Bun.spawn(
			[process.execPath, ENTRY, 'exec', '--session', 'hung', '--code', '-'],
			{
				cwd: home,
				env: { ...process.env, SECONDO_HOME: home },
				stdin: new Blob(['await sleep(60_000)']),
				stdout: 'ignore',
				stderr: 'ignore',
			},
		)
		await Bun.sleep(1_500)
		child.kill()
		const started = Date.now()
		expect((await exec('hung', '"next"')).out).toBe('next\n')
		expect(Date.now() - started).toBeLessThan(10_000)
	}, 20_000)

	test('a session that is not there cannot be filmed', async () => {
		expect(
			(await secondo(['capture.start', '--session', 'other'])).out,
		).toContain('CAPTURE_UNSUPPORTED')
	})
})

test.skipIf(!chromium).concurrent(
	'films a take across calls, through a failure, into a checked bundle',
	async () => {
		const opened = await exec(
			'film',
			`const app = await secondo.open({ browser: { urls: ['./shop.html'] }, size: { width: 1000, height: 700 } })
			const { id } = await capture.start({ label: 'take' }); id`,
		)
		const id = opened.out.trim()
		expect(id).toStartWith('cap_')
		// Covered, its window would otherwise stop drawing.
		expect(asked).toContain('window.awake')
		await exec('film', `await app.click('Save'); capture.mark('saved')`)
		const failed = await exec('film', `await app.click({ ref: 99999 })`)
		expect(failed.out).toContain(`The recording ${id} is paused`)
		expect((await secondo(['status'])).out).toContain('paused: exec_aborted')
		await secondo(['capture.resume', '--session', 'film'])
		await secondo(['capture.stop', '--session', 'film'])
		const { out } = await secondo(['capture.wait', '--session', 'film'])
		expect(out).toContain('surface: window')
		expect(out).toContain(join(home, 'captures', id))
		const kinds = (
			await readFile(join(home, 'captures', id, 'events.jsonl'), 'utf8')
		)
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
			.map(
				(event) =>
					event.message?.events?.[0].action ??
					event.message?.type ??
					event.type ??
					event.kind,
			)
		expect(kinds).toEqual([
			'keyframe',
			'pointer_motion',
			'pointer_motion_end',
			'down',
			'up',
			'mark',
			'keyframe',
			'pause_gap',
		])
		// Closed with a take running: it is finished, and can be read without the session.
		const second = (await exec('film', '(await capture.start()).id')).out.trim()
		expect((await secondo(['close', '--session', 'film'])).out).toContain(
			'closed: true',
		)
		expect((await secondo(['capture.wait', '--id', second])).out).toContain(
			'status: ready',
		)
	},
	30_000,
)

test.skipIf(!chromium)(
	'waits by id for a take another session is still writing; starts anew after Secondo.app went away',
	async () => {
		const open = `const app = await secondo.open({ browser: { urls: ['./shop.html'] }, size: { width: 1000, height: 700 } })`
		await exec('gone', open)
		const id = (await exec('gone', '(await capture.start()).id')).out.trim()
		finishing = 700
		// One that answers nothing, and knows nothing of it.
		await exec('blocked', '1')
		const blocked = exec('blocked', 'while (true) {}', '--timeout_ms', '1500')
		await secondo(['capture.stop', '--session', 'gone'])
		expect((await secondo(['capture.wait', '--id', id])).out).toContain(
			'status: ready',
		)
		finishing = 0
		expect((await blocked).out).toContain('SESSION_LOST')

		// A script that was cancelled closes nothing afterwards.
		await exec(
			'gone',
			'try { await sleep(500) } catch {} finally { app.close() }',
			'--timeout_ms',
			'100',
		)
		expect((await exec('gone', 'await app.snapshot()')).out).toContain('Save')

		// A closed window is not the one to film.
		await exec('gone', 'await app.close()')
		expect((await exec('gone', 'await capture.start()')).out).toContain(
			'NO_WINDOW',
		)

		// It has no window left: the app may restart, and the session goes on.
		expect(asked).toContain('session.end')
		lease!.destroy()
		await Bun.sleep(100)
		expect((await exec('gone', 'typeof app')).out).toBe('object\n')

		await exec('gone', open.replace('app', 'next'))
		lease!.destroy()
		await Bun.sleep(100)
		const lost = await secondo(['capture.start', '--session', 'gone'])
		expect(lost.out).toContain('Secondo.app went away')
		expect((await exec('gone', 'typeof app')).out).toBe('undefined\n')
	},
	30_000,
)

async function until(what: () => unknown) {
	for (let i = 0; i < 400; i++) {
		if (await what()) return
		await Bun.sleep(25)
	}
	throw new Error(`Never came true: ${String(what)}`)
}
/** Its script has begun; between two, a session reports nothing being done. */
const begun = (session: string) => until(() => reports[session]!.at(-1)!.doing)
/** Until it has ended, whoever calls gets the same answer; then a new one starts. */
const anew = (session: string) =>
	until(async () => (await exec(session, 'typeof app')).out === 'undefined\n')

const window = (name: string, page = 'shop.html') =>
	`const ${name} = await secondo.open({ browser: { urls: ['./${page}'] }, size: { width: 1000, height: 700 }, pace: 'instant' })`

test.skipIf(!chromium).concurrent(
	'tells the menu bar what it does, never what it types',
	async () => {
		await exec('told', window('app', 'form.html'))
		await exec(
			'told',
			`app.pace = 'human'; await app.click({ css: '#code' }); await app.fill('Code', 'hunter2'); await app.type('hunter2'); await app.press('Meta+a')`,
		)
		const told = reports.told!
		const { doing: _, ...who } = told.at(-1)!
		expect(who).toMatchObject({ name: 'told', windowId: 7 })
		const doings = told.map(({ doing }) => doing)
		expect(doings).toContainEqual({ verb: 'fill', name: 'Code' })
		expect(doings).toContainEqual({ verb: 'click', name: 'Code' })
		expect(doings).toContainEqual({ verb: 'press' })
		// Nothing is being done between two calls.
		expect(doings.at(-1)).toBeUndefined()
		expect(JSON.stringify(told)).not.toMatch(/hunter2|Meta/)
	},
	30_000,
)

test.skipIf(!chromium).concurrent(
	'a session the person ends says so once, wherever it was',
	async () => {
		await exec('ended', window('app'))
		tell('ended', 'session.stopRequested')
		await until(() => asked.includes('session.stopping'))
		const next = await exec('ended', 'typeof app')
		expect(next.code).not.toBe(0)
		expect(next.out).toContain('STOPPED_BY_USER')
		await anew('ended')

		await exec('ended', window('app'))
		const running = exec('ended', 'await sleep(20_000)')
		await begun('ended')
		tell('ended', 'session.stopRequested')
		expect((await running).out).toContain('STOPPED_BY_USER')
		await anew('ended')
	},
	30_000,
)

test.skipIf(!chromium).concurrent(
	'a window the person closes is gone with its film whole, and the session goes on',
	async () => {
		await exec('closed', window('app'))
		const take = (await exec('closed', '(await capture.start()).id')).out.trim()
		tell('closed', 'window.closed', { windowId: 7 })
		await Bun.sleep(500)
		expect((await exec('closed', 'capture.start()')).out).toContain('NO_WINDOW')
		expect((await exec('closed', 'typeof app')).out).toBe('object\n')
		const { out } = await secondo(['capture.wait', '--id', take])
		expect(out).toContain('status: ready')
		expect(out).toContain('STOPPED_BY_USER')

		// Closed by the script, it is no less whole.
		const own = await exec(
			'closed',
			`${window('next')}; const { id } = await capture.start(); await next.close(); (await capture.wait(id)).status`,
		)
		expect(own.out).toContain('ready')
	},
	30_000,
)

test.concurrent('a session that does not listen is ended by signal, and only its own caller told', async () => {
	const name = `deaf-${process.pid}`
	await exec(name, '1')
	const running = exec(name, 'while (true) {}')
	await Bun.sleep(500)
	// Asked of every session, this one too.
	const film = secondo(['capture.wait', '--id', 'cap_unknown'])
	await Bun.sleep(500)
	Bun.spawnSync(['pkill', '-USR2', '-f', `@session ${name}$`])
	expect((await running).out).toContain('STOPPED_BY_USER')
	expect((await film).out).not.toContain('STOPPED_BY_USER')
	expect((await exec(name, '2')).out).toBe('2\n')
}, 15_000)

test.skipIf(!chromium).concurrent(
	'the person takes a window over, and hands it back',
	async () => {
		await exec(
			'shared',
			`${window('app')}; const { id } = await capture.start()`,
		)
		const running = exec('shared', 'console.log("half"); await sleep(20_000)')
		await begun('shared')
		await Bun.sleep(100)
		const began = Date.now()
		take('shared')
		const broken = await running
		// Nothing is waited for, least of all the script.
		expect(Date.now() - began).toBeLessThan(2_000)
		expect(broken.out).toContain('USER_HAS_CONTROL')
		expect(broken.out).toContain('half')
		expect(asked).toContain('control.show')
		// The same answer for whoever comes next, by script or by command.
		expect((await exec('shared', 'typeof app')).out).toContain(
			'USER_HAS_CONTROL',
		)
		expect(
			(await secondo(['capture.resume', '--session', 'shared'])).out,
		).toContain('USER_HAS_CONTROL')
		expect((await secondo(['status'])).out).toContain('paused: user')
		expect(reports.shared!.at(-1)).toMatchObject({ control: 'user' })
		expect(
			(await secondo(['wait', '--session', 'shared', '--timeout_ms', '100']))
				.out,
		).toContain('control: user')

		const waiting = secondo(['wait', '--session', 'shared'])
		await Bun.sleep(400)
		tell('shared', 'control.returnRequested')
		expect((await waiting).out).toContain('control: agent')
		expect(asked).toContain('control.restore')
		expect(reports.shared!.at(-1)).not.toHaveProperty('control')
		// The film goes on when the agent says so.
		expect(
			(
				await exec(
					'shared',
					'await capture.resume(); capture.stop(); (await capture.wait(id)).status',
				)
			).out,
		).toContain('ready')
	},
	30_000,
)

test.skipIf(!chromium).concurrent(
	'a window the person closes while they have it is not waited for',
	async () => {
		await exec('theirs', window('app'))
		take('theirs')
		const waiting = secondo(['wait', '--session', 'theirs'])
		await Bun.sleep(500)
		tell('theirs', 'window.closed', { windowId: 7 })
		expect((await waiting).out).toContain('windows: 0')
		expect((await exec('theirs', 'typeof app')).out).toBe('object\n')
	},
	30_000,
)

test.skipIf(!chromium).concurrent(
	'a film that is just starting is paused before the person gets the window',
	async () => {
		await exec('racing', window('app'))
		const starting = secondo(['capture.start', '--session', 'racing'])
		await until(() => films.has(leases.racing!))
		// Refused, and the first one is still waited for.
		expect((await exec('racing', 'capture.start()')).out).toContain(
			'CAPTURE_BUSY',
		)
		take('racing')
		expect((await starting).code).toBe(0)
		await until(() => reports.racing!.at(-1)!.control === 'user')
		// Only a pause adds to what is filmed.
		expect(films.get(leases.racing!)!.ms).toBeGreaterThan(0)

		// Handed back before anyone waited, and not to the point where it was.
		tell('racing', 'control.returnRequested')
		await until(() => !reports.racing!.at(-1)!.control)
		expect((await secondo(['wait', '--session', 'racing'])).out).toContain(
			'this recording cannot go on',
		)
	},
	30_000,
)

test.skipIf(!chromium).concurrent(
	'whoever waits for the person hears that the session is over',
	async () => {
		await exec('dropped', window('app'))
		take('dropped')
		await until(() => reports.dropped!.at(-1)!.control === 'user')
		const waiting = secondo(['wait', '--session', 'dropped'])
		await Bun.sleep(500)
		leases.dropped!.destroy()
		expect((await waiting).out).toContain('SESSION_LOST')

		await exec('waited', window('app'))
		take('waited')
		await until(() => reports.waited!.at(-1)!.control === 'user')
		const told = secondo(['wait', '--session', 'waited'])
		await Bun.sleep(500)
		tell('waited', 'session.stopRequested')
		expect((await told).out).toContain('STOPPED_BY_USER')
		await anew('waited')
	},
	30_000,
)
