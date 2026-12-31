import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PointerMessage } from '../capture/format.ts'

import { IsolatedBrowser } from './browser.ts'
import { Hand, type Pace } from './hand.ts'
import { headlessChromium as executable } from './headless.ts'
import { Page } from './page.ts'

const html = `<!doctype html><title>Shop</title>
<style>body{margin:0;font:16px sans-serif} header{position:sticky;top:0;height:60px;background:#eee;z-index:2}
#list{height:200px;overflow:auto;border:1px solid} #list div{height:40px} .gap{height:1600px}</style>
<header><a href="#"><h2>Pricing</h2></a></header>
<h1>Pricing</h1>
<button id=save onclick="log.push('save '+event.isTrusted)">Save</button>
<button onclick="log.push('dbl')" ondblclick="log.push('dblclick')">Twice</button>
<label>Price <input id=price value=12 oninput="log.push('input '+this.value)" onkeydown="log.push(event.key)"></label>
<label>Plan <select id=plan onchange="log.push('plan '+this.value)"><option>Free<option>Team</select></label>
<button onclick="log.push(String(confirm('Sure?')))">Ask</button>
<div id=list>${Array.from({ length: 30 }, (_, i) => `<div><button onclick="log.push('row ${i}')">Row ${i}</button></div>`).join('')}</div>
<div class=gap></div>
<iframe id=frame width=400 height=150 srcdoc="<button onclick=&quot;parent.log.push('inner')&quot;>Inside</button>"></iframe>
<button onclick="log.push('deep')">Deep</button>
<div class=gap></div>
<div style="position:relative;width:200px;height:50px"><button style="width:200px;height:50px">Under</button><div class=veil style="position:absolute;inset:0"></div></div>
<canvas id=canvas width=200 height=100 onclick="log.push('canvas '+event.offsetX+','+event.offsetY)"></canvas>
<script>log=[]; addEventListener('mousemove',e=>{moves=(window.moves??0)+1})</script>`

describe.skipIf(!executable).concurrent('the web channel', () => {
	let browser: IsolatedBrowser
	let profiles: string
	const signal = new AbortController().signal

	beforeAll(async () => {
		profiles = await mkdtemp(join(tmpdir(), 'secondo-page-'))
		browser = await IsolatedBrowser.launch({
			executable: executable!,
			urls: ['about:blank'],
			size: { width: 1000, height: 700 },
			profiles,
		})
	})
	afterAll(async () => {
		await browser.close()
		await rm(profiles, { recursive: true, force: true })
	})

	async function open(pace: Pace = 'instant') {
		// A window each, so the tests run side by side.
		const { targetId } = await browser.cdp.send<{ targetId: string }>(
			'Target.createTarget',
			{ url: 'about:blank', newWindow: true, width: 1000, height: 700 },
		)
		const { windowId } = await browser.cdp.send<{ windowId: number }>(
			'Browser.getWindowForTarget',
			{ targetId },
		)
		const hand = new Hand(1, { width: 1000, height: 700 }, pace)
		const sent: PointerMessage[] = []
		hand.onInput(({ message }) => sent.push(message))
		const page = new Page(browser.cdp, hand, windowId, 400)
		await page.goto(
			`data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
			signal,
		)
		return { page, hand, sent, log: () => page.evaluate('log') }
	}

	test('names reach the control, not the heading of the same name', async () => {
		const { page, log } = await open()
		await page.click('Save', {}, signal)
		await page.click('Twice', { count: 2 }, signal)
		await page.click({ role: 'button', name: 'Row 3' }, {}, signal)
		expect(await log()).toEqual([
			'save true',
			'dbl',
			'dbl',
			'dblclick',
			'row 3',
		])
		const snapshot = await page.snapshot()
		expect(snapshot).toContain('- link "Pricing"')
		expect(snapshot).toContain('- textbox "Price" value="12"')
	})

	test('it scrolls to what is out of view, in lists and frames too', async () => {
		const { page, log, sent } = await open()
		await page.click('Row 25', {}, signal)
		await page.click('Deep', {}, signal)
		await page.click('Inside', {}, signal)
		await page.click('Save', {}, signal)
		expect(await log()).toEqual(['row 25', 'deep', 'inner', 'save true'])
		expect(
			sent.some(
				(m) => m.type === 'pointer_event' && m.events[0]!.action === 'wheel',
			),
		).toBe(true)
	})

	test('a human scrolls there with the wheel, back and forth', async () => {
		const { page, log, sent } = await open('human')
		await page.click('Deep', {}, signal)
		await page.click('Save', {}, signal)
		await page.scroll({ dy: 300 }, undefined, signal)
		await page.click('Deep', {}, signal)
		expect(await log()).toEqual(['deep', 'save true', 'deep'])
		const wheels = sent.filter(
			(m) => m.type === 'pointer_event' && m.events[0]!.action === 'wheel',
		)
		expect(wheels.length).toBeGreaterThan(20)
	}, 20_000)

	test('typing, filling and choosing change the field', async () => {
		const { page, log } = await open('human')
		await page.fill('Price', '64', signal)
		expect(await page.evaluate('price.value')).toBe('64')
		await page.type(' 元', { enter: true }, signal)
		expect(await page.evaluate('price.value')).toBe('64 元')
		expect(await log()).toContain('Enter')
		await page.select('Plan', 'Team', signal)
		expect(await log()).toContain('plan Team')
	}, 20_000)

	test('a place inside an element', async () => {
		const { page, log } = await open()
		await page.click(
			{ in: { css: '#canvas' }, at: { x: 0.25, y: 0.5 } },
			{},
			signal,
		)
		expect(await log()).toEqual(['canvas 50,50'])
	})

	test('the film gets names, not selectors, and a place as a point', async () => {
		const { page, sent } = await open('human')
		await page.click({ css: '#save' }, {}, signal)
		await page.click(
			{ in: { css: '#canvas' }, at: { x: 0.25, y: 0.5 } },
			{},
			signal,
		)
		const motions = sent.filter((m) => m.type === 'pointer_motion')
		// The hand goes again when the page shifts under it, so perhaps more than two.
		const [places, elements] = [0, 1].map((named) =>
			motions.filter((m) => Number('label' in m) === named),
		)
		expect(motions).toEqual([...elements!, ...places!])
		expect(elements).not.toBeEmpty()
		expect(places).not.toBeEmpty()
		for (const m of elements!)
			expect(m).toMatchObject({ label: 'Save', box: {} })
		for (const m of places!) expect(m).not.toContainKey('box')
		expect(
			sent.flatMap((m) =>
				m.type === 'pointer_event'
					? m.events.flatMap((e) => ('label' in e ? [e.label] : []))
					: [],
			),
		).toEqual(['Save'])
	}, 20_000)

	test('the film says where text went only if the field can be seen', async () => {
		const { page, sent } = await open()
		await page.fill('Price', '64', signal)
		await page.evaluate(`{
			const sink = document.createElement('textarea')
			sink.style = 'position:fixed;top:9px;left:9px;width:1px;height:1px;padding:0;border:0'
			document.body.append(sink)
			sink.focus()
		}`)
		await page.type('65', {}, signal)
		const typed = sent.flatMap((m) =>
			m.type === 'pointer_event'
				? m.events.filter((e) => 'count' in e && e.action === 'input')
				: [],
		)
		expect(typed.map((e) => 'box' in e)).toEqual([true, false])
	})

	test('an open dialog is said, and answered', async () => {
		const { page, log } = await open()
		await page.click('Ask', {}, signal)
		await expect(page.click('Save', {}, signal)).rejects.toThrow(
			'confirm("Sure?")',
		)
		await page.dialog({ accept: true })
		expect(await log()).toEqual(['true'])
	})

	test('what cannot be clicked says why', async () => {
		const { page } = await open()
		await expect(page.click('Under', {}, signal)).rejects.toThrow(
			'is under <div.veil>',
		)
		await expect(page.click('Nowhere', {}, signal)).rejects.toThrow(
			'Nothing matches "Nowhere"',
		)
		await expect(page.click('Row', {}, signal)).rejects.toThrow(
			'30 match "Row"',
		)
	}, 20_000)

	test('a human move is one motion that the page sees along the way', async () => {
		const { page, sent, hand } = await open('human')
		await page.hover('Save', signal)
		await page.click('Twice', {}, signal)
		expect(
			sent.map((m) =>
				m.type === 'pointer_event' ? m.events[0]!.action : m.type,
			),
		).toEqual([
			'pointer_motion',
			'pointer_motion_end',
			'pointer_motion',
			'pointer_motion_end',
			'down',
			'up',
		])
		expect(await page.evaluate('moves')).toBeGreaterThan(10)
		expect(hand.pointer!.x).toBeLessThan(1)
	}, 20_000)

	test('a cancelled move is reported where it stopped', async () => {
		const { page, sent } = await open('human')
		await page.hover('Save', signal)
		const abort = new AbortController()
		const going = page.hover({ role: 'button', name: 'Row 4' }, abort.signal)
		while (sent.length < 3) await Bun.sleep(5)
		await Bun.sleep(60)
		abort.abort(new Error('cancelled'))
		await expect(going).rejects.toThrow('cancelled')
		expect(sent.at(-1)).toMatchObject({
			type: 'pointer_motion_end',
			completed: false,
		})
	}, 20_000)
})
