/**
 * Secondo as a person at this Mac meets it: an agent at work behind their windows,
 * the floating picture, taking over, recordings and settings. Clicks are real ones,
 * on this Mac's only pointer, so nobody else may be using it. Run by `run.sh`.
 */
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { AppLease } from '../../src/driver/app.ts'
import { DriverClient } from '../../src/driver/native.ts'

type Window = {
	id: number
	pid: number
	app: string
	layer: number
	x: number
	y: number
	w: number
	h: number
}
type Element = {
	label?: string
	value?: string
	role?: string
	frame?: { x: number; y: number; w: number; h: number }
}

const root = process.argv[2]!
const out = join(root, 'out')
const films = join(homedir(), 'Movies/Secondo')
const shop = join(import.meta.dir, 'shop.html')
const started = Date.now()
const mine = new Set<string>()
let failed = 0

const lease = await AppLease.open(AbortSignal.timeout(15_000))
const driver = await DriverClient.connect(
	lease,
	'/Applications/Secondo.app/Contents/Helpers/cua-driver',
)

// MARK: what a person sees and does

const eyes = (...args: string[]) =>
	Bun.spawnSync([join(root, 'eyes'), ...args])
		.stdout.toString()
		.trim()
const windows = (app: string) =>
	(JSON.parse(eyes('windows')) as Window[]).filter((w) => w.app === app)
/** Its panels and windows; not a tooltip, nor the mark over a filmed window. */
const own = () => windows('Secondo').filter((w) => w.h > 40 && w.w < 1500)
const card = () => own().find((w) => w.w === 300 && w.layer > 0)
const ordinary = () => own().find((w) => w.layer === 0)
const agents = () =>
	windows('Google Chrome for Testing').find((w) => w.layer === 0 && w.w > 600)

async function elements({ pid, id }: Window) {
	const state = await driver.call<{ elements?: Element[] }>(
		'get_window_state',
		{
			pid,
			window_id: id,
			include_screenshot: false,
			tree_format: 'elements',
			session: 'live',
		},
	)
	return state.elements ?? []
}
const words = async (window: Window) =>
	(await elements(window))
		.flatMap(({ label, value }) => [label, value])
		.filter(Boolean)
		.join(' | ')

/** The driver counts the desktop in pixels, windows are in points. */
const { scale_factor: scale } = await driver.call<{ scale_factor: number }>(
	'get_desktop_state',
	{ metadata_only: 'display', session: 'live' },
)
const point = (x: number, y: number) =>
	driver.call('click', {
		target: { kind: 'desktop', display_id: 'primary' },
		x: x * scale,
		y: y * scale,
		delivery_mode: 'foreground',
		session: 'live',
	})
/** Clicks the control with one of these names, in either language. */
async function tap(...names: string[]) {
	for (const window of own()) {
		const found = (await elements(window)).find(({ label, value }) =>
			names.some((name) => label?.startsWith(name) || value?.startsWith(name)),
		)
		if (!found?.frame) continue
		const { x, y, w, h } = found.frame
		return point(x + w / 2, y + h / 2)
	}
	throw new Error(`nothing is called ${names.join(' or ')}`)
}
const key = (window: Window, name: string, ...modifiers: string[]) =>
	driver.call('press_key', {
		target: { kind: 'window', pid: window.pid, window_id: window.id },
		key: name,
		modifiers,
		delivery_mode: 'background',
		session: 'live',
	})
async function openPanel() {
	// Pressing the icon again would close it.
	for (const window of own())
		if (/Quit Secondo|退出 Secondo/.test(await words(window))) return
	const { icon } = await lease.request<{ icon?: number[] }>('hello')
	if (!icon?.length) throw new Error('this Secondo.app is older than 0.17.1')
	await point(icon[0]! + icon[2]! / 2, icon[1]! + icon[3]! / 2)
	await Bun.sleep(700)
}
const picture = (window: Window | undefined, name: string) =>
	window &&
	lease.request('window.picture', {
		windowId: window.id,
		path: join(out, `${name}.png`),
		maxSide: 2400,
	})

// MARK: what an agent does

async function run(...args: string[]) {
	const child = Bun.spawn(['secondo', ...args], {
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [text, error] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	])
	const said = `${text}${error}`
	for (const [id] of said.matchAll(/cap_\w+/g)) mine.add(id)
	return said
}
const script = (session: string, code: string) =>
	run('exec', '--session', session, '--code', code)
const open = (session: string) =>
	script(
		session,
		`globalThis.app = await secondo.open({ browser: { urls: [${JSON.stringify(shop)}] }, size: { width: 1200, height: 760 } }); 0`,
	)

// MARK: telling

function expect(what: string, holds: boolean, seen?: unknown) {
	if (!holds) failed++
	const at = ((Date.now() - started) / 1000).toFixed(0).padStart(3)
	console.log(
		`${at}s ${holds ? '✓' : '✗'} ${what}`,
		holds || seen === undefined ? '' : `— ${JSON.stringify(seen)}`,
	)
}
async function within<T>(seconds: number, look: () => T | Promise<T>) {
	const end = Date.now() + seconds * 1000
	for (;;) {
		const seen = await look()
		if (seen || Date.now() > end) return seen
		await Bun.sleep(150)
	}
}
async function part(name: string, work: () => Promise<void>) {
	console.log(`\n${name}`)
	await work().catch((error: Error) => expect(error.message, false))
}

// MARK: the checks

const FILM = `const { id } = await capture.start({ label: 'Autumn prices' })`
if (process.env.FILM)
	await driver.call('start_recording', {
		output_dir: join(out, 'screen'),
		record_video: true,
		include_accessibility_tree: false,
		session: 'live',
	})

await part('An agent works behind the person’s windows', async () => {
	await open('prices')
	const place = agents()!
	const desk = Bun.spawn([
		join(root, 'eyes'),
		'desk',
		...[place.x - 20, place.y - 10, place.w + 40, place.h + 40].map(String),
	])
	await Bun.sleep(600)
	const watch = Bun.spawn([join(root, 'eyes'), 'watch'], { stdout: 'pipe' })
	await Bun.sleep(500)
	const at = await script(
		'prices',
		`globalThis.film = (${FILM.replace('const { id } = ', '')}).id`,
	)
	expect('a recording starts', at.includes('cap_'), at)
	const working = script(
		'prices',
		`for (let price = 60; ; price++) { await app.fill('Price', String(price)); await app.click('Save') }`,
	)
	const glance = await within(8, () => own().find((w) => w.w === 320))
	expect('the floating picture shows', !!glance, own())
	await Bun.sleep(1200)
	await picture(glance, 'glance')
	watch.kill()
	const changes = (await new Response(watch.stdout).text())
		.trim()
		.split('\n')
		.slice(1)
	expect('the front app and the pointer stay', changes.length === 0, changes)

	await tap('Take over', '接手')
	const said = await working
	expect('the agent is told', said.includes('USER_HAS_CONTROL'), said)
	await Bun.sleep(2500)
	expect(
		'and refused after that',
		(await script('prices', '1')).includes('USER_HAS_CONTROL'),
	)
	const theirs = agents()!
	expect(
		'the window is in front',
		eyes('front') === 'Google Chrome for Testing',
		eyes('front'),
	)
	await picture(own()[0], 'bar')
	await driver.call('set_window_frame', {
		pid: theirs.pid,
		window_id: theirs.id,
		x: 60,
		y: 80,
		width: 900,
		height: 600,
		session: 'live',
	})
	const waiting = run('wait', '--session', 'prices')
	await Bun.sleep(400)
	await tap('Hand back', '交还给')
	expect('`secondo wait` returns', (await waiting).includes('agent'))
	const back = agents()!
	expect(
		'the window is where it was',
		(['x', 'y', 'w', 'h'] as const).every((k) => back[k] === place[k]),
		[place, back],
	)
	desk.kill()
	const done = await script(
		'prices',
		`await capture.resume(); await app.fill('Price', '64'); await app.click('Save'); await capture.mark('saved'); await sleep(300); capture.stop(); const m = await capture.wait(film); JSON.stringify([m.warnings.map((w) => w.code), m.video.durationMs])`,
	)
	expect('the film is whole, without a warning', done.includes('[[],'), done)
})

await part('The recordings', async () => {
	const shown = await within(3, card)
	expect('a card says it is recorded', !!shown, own())
	await Bun.sleep(400)
	await picture(shown, 'card')
	await point(shown!.x + 150, shown!.y + shown!.h / 2)
	const window = await within(3, ordinary)
	expect('which opens the window', !!window)
	await Bun.sleep(800)
	expect('in front', eyes('front') === 'Secondo', eyes('front'))

	const line = async () =>
		(await elements(window!)).find(({ label }) =>
			['Time line', '时间轴'].includes(label ?? ''),
		)!
	const { x, y, w, h } = (await line()).frame!
	await driver.call('drag', {
		target: { kind: 'desktop', display_id: 'primary' },
		from_x: (x + 4) * scale,
		from_y: (y + h / 2) * scale,
		to_x: (x + w * 0.6) * scale,
		to_y: (y + h / 2) * scale,
		delivery_mode: 'foreground',
		session: 'live',
	})
	await Bun.sleep(500)
	const time = /\b\d+:\d\d\b/.exec(await words(window!))?.[0]
	expect('dragging the time line moves in it', !!time && time !== '0:00', time)
	await picture(window, 'recordings')
	const plays = async () => /Pause|暂停/.test(await words(window!))
	await key(window!, 'space')
	expect('the space bar plays', await within(1, plays))
	expect('up to its end', !!(await within(30, async () => !(await plays()))))

	await script(
		'prices',
		`globalThis.next = (await capture.start({ label: 'Second take' })).id; await app.click('Save')`,
	)
	expect(
		'one being filmed is not listed',
		!(await words(window!)).includes('Second take'),
	)
	await script('prices', `capture.stop(); (await capture.wait(next)).id`)
	expect(
		'and is once it ends',
		!!(await within(3, async () =>
			(await words(window!)).includes('Second take'),
		)),
	)
	await key(window!, 'w', 'cmd')
	expect('⌘W closes the window', !!(await within(2, () => !ordinary())))
})

await part('An agent that hangs, or dies', async () => {
	await within(8, () => !card())
	const stuck = script(
		'prices',
		`const hung = await capture.start({ label: 'Hung' }); console.log(hung.id); await sleep(800); const until = Date.now() + 11_000; while (Date.now() < until); 0`,
	)
	await Bun.sleep(3000)
	await openPanel()
	await picture(own()[0], 'panel')
	await tap('Stop recording', '停止录制')
	expect('its film ends all the same', !!(await within(8, card)), own())
	await stuck
	await script('prices', '0')
	await within(8, () => !card())

	await script(
		'prices',
		`const cut = await capture.start({ label: 'Cut' }); console.log(cut.id); await sleep(800); 0`,
	)
	const pid = Number(
		Bun.spawnSync(['pgrep', '-f', '@session prices$']).stdout.toString().trim(),
	)
	if (!pid) throw new Error('its process is not to be found')
	process.kill(pid, 'SIGKILL')
	const broken = await within(6, card)
	expect('a card says the film broke off', !!broken, own())
	await picture(broken, 'card-broken')
})

await part('The settings', async () => {
	await openPanel()
	await tap('Settings', '设置')
	const window = await within(3, ordinary)
	expect('open from the menu bar', !!window)
	await Bun.sleep(1200)
	expect('in front', eyes('front') === 'Secondo', eyes('front'))
	await picture(window, 'settings')
	await key(window!, 'w', 'cmd')
	expect('⌘W closes them', !!(await within(2, () => !ordinary())))
})

if (process.env.FILM) await driver.call('stop_recording', { session: 'live' })
await run('close', '--session', 'prices')
for (const id of mine)
	await rm(join(films, id), { recursive: true, force: true })
console.log(failed ? `\n${failed} failed` : '\nAll of it holds')
process.exit(failed ? 1 : 0)
