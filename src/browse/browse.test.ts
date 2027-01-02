import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { TabId } from './browse.ts'

import * as browse from './browse.ts'
import { RelayError } from './relay.ts'

// A stub of the browse relay's HTTP API, answering like relay 0.3.1 does.
type Call = {
	name: string
	arguments: Record<string, unknown>
	headers: Headers
}
const calls: Call[] = []
let reply: (call: Call) => unknown = () => ({})
const browseVersion = {
	version: '0.3.1',
	buildId: 'b',
	instanceId: 'i',
	startedAt: 's',
	shutdownProtocol: 2,
}
let version: Record<string, unknown> = browseVersion
let opened = 100
let closeOverride: (() => unknown) | undefined
const groups = new Map<number, string>()
const open = new Set<number>()

const home = await mkdtemp(join(tmpdir(), 'secondo-browse-'))
const server = Bun.serve({
	port: 0,
	async fetch(request) {
		const url = new URL(request.url)
		if (url.pathname === '/version') return Response.json(version)
		if (request.headers.get('authorization') !== 'Bearer t0ken')
			return Response.json(
				{ error: 'unauthorized', code: 'unauthorized' },
				{ status: 401 },
			)
		const body = (await request.json()) as Omit<Call, 'headers'>
		const call = { ...body, headers: request.headers }
		calls.push(call)
		if (call.name === 'tabs' && call.arguments.action === 'new') {
			const tab = ++opened
			groups.set(tab, String(call.arguments.group))
			return Response.json({ content: [], structuredContent: { tab } })
		}
		if (
			call.name === 'tabs' &&
			call.arguments.action === 'close' &&
			closeOverride &&
			call.arguments.tabs
		)
			return Response.json(text(JSON.stringify(closeOverride()), true))
		if (call.name === 'tabs' && call.arguments.action === 'close') {
			const ids = call.arguments.group
				? [...groups]
						.filter(([, g]) => g === call.arguments.group)
						.map(([t]) => t)
				: (call.arguments.tabs as number[]).filter((t) => open.has(t))
			for (const id of ids) {
				groups.delete(id)
				open.delete(id)
			}
			return Response.json({
				content: [{ type: 'text', text: JSON.stringify({ closed: ids }) }],
			})
		}
		return Response.json(await reply(call))
	},
})

beforeAll(async () => {
	process.env.SECONDO_HOME = home
	process.env.OPENCODE_BROWSER_HOME = home
	process.env.OPENCODE_BROWSER_PORT = String(server.port)
	await writeFile(join(home, 'relay-token'), 't0ken\n')
})

afterAll(async () => {
	await server.stop(true)
	await rm(home, { recursive: true, force: true })
})

const text = (value: string, isError = false) => ({
	content: [{ type: 'text', text: value }],
	...(isError ? { isError } : {}),
})

const executes = () => calls.filter((call) => call.name === 'execute')
const echo = (call: Call) => text(`tab: ${String(call.arguments.tab)}\n\n"ok"`)

test('the first call opens a tab in the session group; later calls continue there; --tab overrides', async () => {
	reply = echo
	await browse.exec('s1', { code: 'await page.goto("https://a.test")' })
	const first = calls.at(-2)!
	expect(first).toMatchObject({
		name: 'tabs',
		arguments: { action: 'new', group: 'secondo-s1' },
	})
	const tab = executes().at(-1)!.arguments.tab
	expect(executes().at(-1)?.headers.get('opencode-browser-client')).toBe(
		'secondo',
	)

	await browse.exec('s1', { code: 'return 1' })
	expect(executes().at(-1)?.arguments.tab).toBe(tab)

	await browse.exec('s1', {
		code: 'return 2',
		tab: 'work-mail',
		timeout_ms: 500,
	})
	expect(executes().at(-1)?.arguments).toMatchObject({
		tab: 'work-mail',
		timeoutMs: 500,
	})
	await browse.exec('s1', { code: 'return 3' })
	expect(executes().at(-1)?.arguments.tab).toBe('work-mail')

	// Sessions do not share tabs.
	await browse.exec('s2', { code: 'return 4' })
	expect(executes().at(-1)?.arguments.tab).not.toBe(tab)
})

test('--browser opens the session tab in that browser and keeps it until another is named', async () => {
	reply = echo
	const opens = () =>
		calls.filter((c) => c.name === 'tabs' && c.arguments.action === 'new')
	await browse.exec('b1', { code: '1' })
	expect(opens().at(-1)?.arguments.browser).toBeUndefined()
	const first = executes().at(-1)!.arguments.tab

	await browse.exec('b1', { code: '1', browser: 'work' })
	expect(opens().at(-1)?.arguments).toMatchObject({
		group: 'secondo-b1',
		browser: 'work',
	})
	const work = executes().at(-1)!.arguments.tab
	expect(work).not.toBe(first)

	const count = opens().length
	await browse.exec('b1', { code: '1', browser: 'work' })
	await browse.exec('b1', { code: '1' })
	expect(opens().length).toBe(count)
	expect(executes().at(-1)?.arguments.tab).toBe(work)

	await browse.close('b1')
})

test('a gone tab is forgotten so the next call opens a fresh one', async () => {
	reply = () =>
		text(
			'tab: 101\n\nError: Tab 101 is gone (the tab was closed in the browser).',
			true,
		)
	const output = await browse.exec('s3', { code: 'return 1', tab: '101' })
	expect(output.isError).toBe(true)
	expect(executes().at(-1)?.arguments.tab).toBe(101)

	reply = echo
	await browse.exec('s3', { code: 'return 1' })
	expect(calls.at(-2)).toMatchObject({
		name: 'tabs',
		arguments: { action: 'new' },
	})
})

test('images are saved and printed as paths', async () => {
	reply = () => ({
		content: [
			{ type: 'text', text: 'tab: 5\n\n{"format":"png"}' },
			{
				type: 'image',
				data: Buffer.from('png').toString('base64'),
				mimeType: 'image/png',
			},
		],
	})
	const output = await browse.exec('shots', {
		code: 'return await page.screenshot()',
	})
	const path = /image: (\S+)/.exec(output.text)?.[1]
	expect(path).toContain(join(home, 'shots', 'shots'))
	expect(await Bun.file(path ?? '').text()).toBe('png')
})

test('close closes the session group and gives back other tabs it ended in', async () => {
	reply = echo
	await browse.exec('s4', { code: '1' })
	open.add(8)
	await browse.exec('s4', { code: '1', tab: 8 })
	await browse.exec('s4', { code: '1', tab: 9 }) // already closed by the user
	expect(await browse.close('s4')).toEqual({ tabs_closed: 2 })
	expect(calls.at(-2)).toMatchObject({
		name: 'tabs',
		arguments: { action: 'close', group: 'secondo-s4' },
	})
	expect(calls.at(-1)).toMatchObject({
		name: 'tabs',
		arguments: { action: 'close', tabs: [8, 9] },
	})
	// Forgotten: closing again calls nothing.
	const before = calls.length
	expect(await browse.close('s4')).toEqual({ tabs_closed: 0 })
	expect(calls.length).toBe(before)
})

test('an aborted call leaves its tab to close', async () => {
	let release = () => {}
	reply = () =>
		new Promise((resolve) => (release = () => resolve(text('tab: 1\n\n1'))))
	const controller = new AbortController()
	const running = browse.exec(
		's5',
		{ code: 'await page.waitForTimeout(1e6)' },
		controller.signal,
	)
	while (executes().at(-1)?.arguments.code !== 'await page.waitForTimeout(1e6)')
		await Bun.sleep(5)
	controller.abort()
	await expect(running).rejects.toThrow()
	release()
	expect(await browse.close('s5')).toEqual({ tabs_closed: 1 })
})

test('a tab unknown after a relay restart is forgotten; page text never is', async () => {
	reply = () =>
		text("Error: Tab 77 isn't a browse tab: browse didn't open it", true)
	await browse.exec('s6', { code: '1', tab: 77 })
	reply = echo
	await browse.exec('s6', { code: '1' })
	expect(calls.at(-2)).toMatchObject({
		name: 'tabs',
		arguments: { action: 'new' },
	})

	reply = () => text('tab: 88\n\n"Tab 88 is gone (a quote from the page)"')
	await browse.exec('s7', { code: '1', tab: 88 })
	reply = echo
	await browse.exec('s7', { code: '1' })
	expect(executes().at(-1)?.arguments.tab).toBe(88)
})

test('parallel calls of one session both keep their tabs', async () => {
	reply = echo
	await Promise.all([
		browse.exec('s8', { code: '1', tab: 301 }),
		browse.exec('s8', { code: '1', tab: 302 }),
		browse.exec('s8', { code: '1', tab: 303 }),
	])
	const { sessions } = (await browse.status()) as {
		sessions: { name: string; tabs: TabId[] }[]
	}
	expect(sessions.find((x) => x.name === 's8')?.tabs.toSorted()).toEqual([
		301, 302, 303,
	])
})

test('close keeps tabs the browser failed to close and reports lent ones given back', async () => {
	reply = echo
	await browse.exec('s9', { code: '1', tab: 401 })
	await browse.exec('s9', { code: '1', tab: 402 })
	const plain = reply
	// The next close: 401 was lent (released), 402 timed out.
	closeOverride = () => ({
		closed: [],
		released: [401],
		failed: [{ tab: 402, error: "the browser didn't close it within 10 s" }],
	})
	expect(await browse.close('s9')).toEqual({
		tabs_closed: 0,
		tabs_released: 1,
		tabs_failed: [
			{ tab: 402, error: "the browser didn't close it within 10 s" },
		],
	})
	closeOverride = undefined
	reply = plain
	expect(await browse.close('s9')).toMatchObject({ tabs_closed: 0 })
	expect(calls.at(-1)).toMatchObject({
		arguments: { action: 'close', tabs: [402] },
	})
})

test('status does not take another program on the port for the relay', async () => {
	version = { version: '0.12.0', pid: 1, activeExecutes: 0 }
	try {
		expect(await browse.status()).toEqual({ running: false })
	} finally {
		version = browseVersion
	}
})

// argc renders a domain error only with an UPPER_SNAKE code, whatever the relay sent.
test('a relay error carries its code as UPPER_SNAKE', async () => {
	await writeFile(join(home, 'relay-token'), 'wrong\n')
	try {
		const error = await browse.tabs().catch((caught: unknown) => caught)
		expect(error).toBeInstanceOf(RelayError)
		expect((error as RelayError).code).toBe('UNAUTHORIZED')
		expect(new RelayError('relay-restarting', 'x').code).toBe(
			'RELAY_RESTARTING',
		)
		for (const bad of ['', '401', '_', 'a'])
			expect(new RelayError(bad, 'x').code).toBe('RELAY_ERROR')
		expect(new RelayError('-err', 'x').code).toBe('ERR')
	} finally {
		await writeFile(join(home, 'relay-token'), 't0ken\n')
	}
})

test('--tab clears remembered browser so later --browser does not run in the wrong browser; id and name match', async () => {
	const browsers = [
		{ id: 'br-a', name: 'Profile A', connected: true, tabs: 1 },
		{ id: 'br-b', name: 'Profile B', connected: true, tabs: 1 },
	]
	reply = (call) => {
		if (call.name === 'status')
			return {
				content: [],
				structuredContent: { connected: true, extension: { browsers } },
			}
		return echo(call)
	}
	const opens = () =>
		calls.filter((c) => c.name === 'tabs' && c.arguments.action === 'new')

	await browse.exec('br-mix', { code: '1', browser: 'br-a' })
	const tabA = executes().at(-1)!.arguments.tab
	const opensBeforeName = opens().length
	// Naming the same browser by its display name reuses the tab.
	await browse.exec('br-mix', { code: '2', browser: 'Profile A' })
	expect(opens().length).toBe(opensBeforeName)
	expect(executes().at(-1)!.arguments.tab).toBe(tabA)

	// Explicit --tab switches to a tab from another browser; later --browser br-a must not reuse it.
	await browse.exec('br-mix', { code: '3', tab: 999 })
	expect(executes().at(-1)!.arguments.tab).toBe(999)

	await browse.exec('br-mix', { code: '4', browser: 'br-a' })
	expect(executes().at(-1)!.arguments.tab).not.toBe(999)
	expect(opens().at(-1)?.arguments).toMatchObject({
		group: 'secondo-br-mix',
		browser: 'br-a',
	})

	await browse.close('br-mix')
})

test('stale remembered tab recovers automatically only when script never ran; mid-script death does not retry; status hides dead tabs', async () => {
	const live = new Set<number>()
	reply = (call) => {
		if (call.name === 'tabs' && call.arguments.action === 'list') {
			return {
				content: [],
				structuredContent: {
					tabs: [...live].map((t) => ({ tab: t, url: 'https://a.test' })),
				},
			}
		}
		if (call.name === 'status') {
			return {
				content: [],
				structuredContent: {
					connected: true,
					extension: {
						browsers: [
							{ id: 'b1', name: 'B1', connected: true, tabs: live.size },
						],
					},
				},
			}
		}
		if (call.name === 'execute') {
			const t = Number(call.arguments.tab)
			if (call.arguments.code === 'close-self') {
				live.delete(t)
				return text('"closed"\n\nPage: the page closed')
			}
			if (call.arguments.code === 'die-mid-script') {
				live.delete(t)
				return text(
					`tab: ${t}\n\nError: Tab ${t} is gone (the user dismissed the browser's debugging bar).\n    at <anonymous> (execute.js:2:5)`,
					true,
				)
			}
			live.add(t)
			return echo(call)
		}
		return echo(call)
	}

	// 1. Open tab, then simulate user closing it before next exec (no --tab): recovers in a fresh tab with 1 execute.
	await browse.exec('stale-auto', { code: 'init' })
	const oldTab = Number(executes().at(-1)!.arguments.tab)
	live.delete(oldTab)

	const execCountBefore = executes().length
	const recovered = await browse.exec('stale-auto', { code: 'after-close' })
	expect(recovered.isError).toBe(false)
	expect(executes().length).toBe(execCountBefore + 1)
	const newTab = Number(executes().at(-1)!.arguments.tab)
	expect(newTab).not.toBe(oldTab)

	// 2. status filters out dead tabs and dead sessions.
	live.delete(newTab)
	const st = (await browse.status()) as {
		sessions: { name: string; tabs: TabId[] }[]
	}
	expect(st.sessions.find((s) => s.name === 'stale-auto')).toBeUndefined()

	// 3. Script dies mid-execution (has execute.js frame): forgets tab, does NOT retry.
	await browse.exec('mid-die', { code: 'init' })
	const midTab = Number(executes().at(-1)!.arguments.tab)
	live.add(midTab)
	const midBefore = executes().length
	const midRes = await browse.exec('mid-die', { code: 'die-mid-script' })
	expect(midRes.isError).toBe(true)
	expect(executes().length).toBe(midBefore + 1)

	// 4. Clean page.close() immediately forgets the tab so status shows nothing and next call opens fresh.
	await browse.exec('self-close', { code: 'close-self' })
	const stAfterClose = (await browse.status()) as {
		sessions: { name: string; tabs: TabId[] }[]
	}
	expect(
		stAfterClose.sessions.find((s) => s.name === 'self-close'),
	).toBeUndefined()
})

test('browse.exec prunes screenshots older than 24h when saving a new image', async () => {
	const { mkdir, utimes } = await import('node:fs/promises')
	const oldDir = join(home, 'shots', 'ancient-session')
	await mkdir(oldDir, { recursive: true })
	await writeFile(join(oldDir, 'old.png'), 'old')
	const ancient = new Date(Date.now() - 48 * 60 * 60_000)
	await utimes(oldDir, ancient, ancient)

	reply = () => ({
		content: [
			{ type: 'text', text: 'tab: 55\n\n{"format":"png"}' },
			{
				type: 'image',
				data: Buffer.from('png').toString('base64'),
				mimeType: 'image/png',
			},
		],
	})
	await browse.exec('shots-prune', { code: 'shot', tab: 55 })
	expect(await Bun.file(join(oldDir, 'old.png')).exists()).toBe(false)
})

test('newTab failure throws RelayError with structured code', async () => {
	const origServer = Bun.serve({
		port: 0,
		fetch(req) {
			const url = new URL(req.url)
			if (url.pathname === '/version') return Response.json(browseVersion)
			return Response.json(
				text("The paired browser isn't connected right now.", true),
			)
		},
	})
	const prevPort = process.env.OPENCODE_BROWSER_PORT
	process.env.OPENCODE_BROWSER_PORT = String(origServer.port)
	try {
		const err = await browse
			.exec('disconnected', { code: '1' })
			.catch((e: unknown) => e)
		expect(err).toBeInstanceOf(RelayError)
		expect((err as RelayError).code).toBe('BROWSER_NOT_CONNECTED')
	} finally {
		process.env.OPENCODE_BROWSER_PORT = prevPort
		await origServer.stop(true)
	}
})

test('unwritable browse dir fails immediately instead of hanging in the lock loop', async () => {
	const { chmod, mkdir } = await import('node:fs/promises')
	const roHome = await mkdtemp(join(tmpdir(), 'secondo-ro-'))
	const prevHome = process.env.SECONDO_HOME
	await mkdir(join(roHome, 'browse'), { recursive: true })
	await chmod(join(roHome, 'browse'), 0o500)
	process.env.SECONDO_HOME = roHome
	reply = echo
	try {
		const err = await Promise.race([
			browse.exec('ro-sess', { code: '1' }).then(
				() => 'resolved',
				(e: unknown) => e,
			),
			Bun.sleep(1_000).then(() => 'timed-out'),
		])
		expect(err).not.toBe('timed-out')
		expect(err).toBeInstanceOf(Error)
	} finally {
		process.env.SECONDO_HOME = prevHome
		await chmod(join(roHome, 'browse'), 0o700)
		await rm(roHome, { recursive: true, force: true })
	}
})

test('secondo#3: browse.exec rewrites misleading addInitScript() hint to explain isolated-world limitation', async () => {
	reply = () =>
		text(
			'tab: 55\n\nError: page.addInitScript() is not supported: pages could see it; run page.evaluate() after navigating instead',
			true,
		)
	const output = await browse.exec('init-script', {
		code: 'await page.addInitScript(() => {})',
		tab: 55,
	})
	expect(output.isError).toBe(true)
	expect(output.text).not.toContain('run page.evaluate() after navigating')
	expect(output.text).toMatch(/isolated world/i)
	expect(output.text).toMatch(/main[- ]world/i)
	expect(output.text).toContain('secondo exec')
})

test('secondo#2 & #3: browseGuide documents addInitScript / isolated-world boundary', async () => {
	const { browseGuide } = await import('../guides.ts')
	const guideServer = Bun.serve({
		port: 0,
		fetch(req) {
			const url = new URL(req.url)
			if (url.pathname === '/version') return Response.json(browseVersion)
			if (url.pathname === '/instructions')
				return Response.json({ instructions: 'relay instructions' })
			if (url.pathname === '/tools')
				return Response.json([
					{ name: 'execute', description: 'Close tabs (`page.close()`).' },
				])
			return new Response('not found', { status: 404 })
		},
	})
	const prevPort = process.env.OPENCODE_BROWSER_PORT
	process.env.OPENCODE_BROWSER_PORT = String(guideServer.port)
	try {
		const doc = await browseGuide()
		expect(doc).toContain('addInitScript')
		expect(doc).toMatch(/isolated world/i)
	} finally {
		process.env.OPENCODE_BROWSER_PORT = prevPort
		await guideServer.stop(true)
	}
})
