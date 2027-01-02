import { expect, test } from 'bun:test'

import { Hand } from './hand.ts'
import { type DriverClient, Native, withoutEchoes } from './native.ts'

test('a tab group is the chip a person clicks, not the stretch it covers', () => {
	const group = { role: 'AXTabGroup', label: 'group Trips - 1 Tab' }
	const whole = { ...group, depth: 3, frame: { x: 0, y: 0, w: 76, h: 41 } }
	const chip = { ...group, depth: 4, frame: { x: 16, y: 10, w: 44, h: 20 } }
	const tab = { role: 'AXRadioButton', label: 'Pricing', depth: 3 }
	expect(withoutEchoes([whole, chip, tab])).toEqual([chip, tab])
	// Side by side they are two controls.
	expect(withoutEchoes([tab, tab])).toEqual([tab, tab])
})

test('a tab group is waited for until its title changes', async () => {
	const group = {
		element_token: 't',
		role: 'AXTabGroup',
		depth: 1,
		frame: { x: 10, y: 5, w: 40, h: 20 },
	}
	const titles = ['group Trips - 1 Tab', 'group Trips · Needs help - 1 Tab']
	const driver = {
		call: async () => ({
			window_bounds: { x: 0, y: 0, width: 800, height: 600 },
			elements: [
				{ ...group, label: titles.length > 1 ? titles.shift() : titles[0] },
			],
		}),
	} as unknown as DriverClient
	const native = new Native(
		async () => driver,
		new Hand(1, { width: 800, height: 600 }, 'instant'),
		{ pid: 1, windowId: 1 },
		true,
		() => false,
	)
	const { signal } = new AbortController()
	const wait = (tabGroup: string, ms: number) =>
		native.waitFor({ tabGroup }, signal, ms)
	await expect(wait('Needs help', 0)).rejects.toThrow('There is:')
	await wait('Needs help', 1_000)
	await expect(native.waitFor({ x: 1, y: 1 }, signal, 0)).rejects.toThrow(
		'A point is always there',
	)
})

test('nothing is sent once the person has taken over', async () => {
	const over = new AbortController()
	const sent: string[] = []
	const driver = {
		call: async (tool: string) => {
			sent.push(tool)
			// While the picture is on its way.
			over.abort(new Error('theirs'))
			return { screenshot_width: 800, effect: 'done' }
		},
	} as unknown as DriverClient
	const native = new Native(
		async () => driver,
		new Hand(1, { width: 800, height: 600 }, 'instant'),
		{ pid: 1, windowId: 1 },
		true,
		() => false,
	)
	await expect(native.scroll({ dy: 9 }, over.signal)).rejects.toThrow('theirs')
	await expect(native.type('x', {}, over.signal)).rejects.toThrow('theirs')
	await expect(native.press('Enter', over.signal)).rejects.toThrow('theirs')
	expect(sent).toEqual(['get_window_state'])
	await expect(native.activate(over.signal)).rejects.toThrow('theirs')
	expect(sent).not.toContain('click')
})

test('secondo#3: app.press validates keys at one boundary with canonical names and Shift+ hints', async () => {
	const called: unknown[] = []
	const driver = {
		call: async (tool: string, args: Record<string, unknown>) => {
			called.push({ tool, args })
			return { effect: 'done' }
		},
	} as unknown as DriverClient
	const native = new Native(
		async () => driver,
		new Hand(1, { width: 800, height: 600 }, 'instant'),
		{ pid: 1, windowId: 1 },
		true,
		() => false,
	)
	const { signal } = new AbortController()

	// Lower-layer aliases rejected with canonical guidance and full key list
	for (const bad of ['return', 'delete', 'forwarddelete', 'esc', 'BadKey']) {
		const err = await native.press(bad, signal).catch((e: unknown) => e)
		expect(err).toBeInstanceOf(Error)
		const msg = (err as Error).message
		expect(msg).toContain('Enter')
		expect(msg).toContain('Backspace')
		expect(msg).toContain('Delete')
		expect(msg).not.toMatch(/,\s*$/)
	}

	// Shifted printable symbols rejected before hitting cua-driver, with Shift+ and app.type() hints
	const colonErr = await native.press(':', signal).catch((e: unknown) => e)
	expect((colonErr as Error).message).toContain('Shift+;')
	expect((colonErr as Error).message).toContain('app.type')
	expect((colonErr as Error).message).toContain('Enter')

	const underErr = await native.press('_', signal).catch((e: unknown) => e)
	expect((underErr as Error).message).toContain('Shift+-')
	expect((underErr as Error).message).toContain('app.type')

	// Never leaked to driver.call for invalid keys / shifted symbols
	expect(called).toEqual([])

	// Defensive check: if driver still refuses press_key with lower-layer key names, normalize the error
	const refusingDriver = {
		call: async () => ({
			effect: 'refused',
			summary: 'Unknown key: return, delete, forwarddelete,',
			error: { code: 'invalid_key', hint: 'Try return, delete,' },
		}),
	} as unknown as DriverClient
	const refusingNative = new Native(
		async () => refusingDriver,
		new Hand(1, { width: 800, height: 600 }, 'instant'),
		{ pid: 1, windowId: 1 },
		true,
		() => false,
	)
	const driverErr = await refusingNative
		.press('a', signal)
		.catch((e: unknown) => e)
	const driverMsg = (driverErr as Error).message
	expect(driverMsg).toContain('Enter')
	expect(driverMsg).toContain('Backspace')
	expect(driverMsg).toContain('Delete')
	expect(driverMsg).not.toContain('forwarddelete')
	expect(driverMsg).not.toMatch(/,\s*$/)
})
