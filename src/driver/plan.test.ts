import { expect, test } from 'bun:test'

import { along, FRAME_MS, planMove, planScroll, planTyping } from './plan.ts'

const size = { width: 800, height: 600 }
const inside = ({ x, y }: { x: number; y: number }) =>
	x >= 0 && x <= size.width && y >= 0 && y <= size.height

test('a move starts and ends in place, stays in the window and never jumps', () => {
	for (const [from, to] of [
		[
			{ x: 0, y: 0 },
			{ x: 800, y: 600 },
		],
		[
			{ x: 790, y: 5 },
			{ x: 5, y: 5 },
		],
		[undefined, { x: 400, y: 599 }],
	] as const) {
		const curve = planMove(from, to, undefined, size)
		const at = along(curve)
		expect(at(0)).toEqual(curve.from)
		expect(at(curve.durationMs)).toEqual(to)
		const length = Math.hypot(to.x - curve.from.x, to.y - curve.from.y)
		let last = curve.from
		for (let ms = 0; ms < curve.durationMs; ms += FRAME_MS) {
			const next = at(ms)
			expect(inside(next)).toBe(true)
			expect(Math.hypot(next.x - last.x, next.y - last.y)).toBeLessThan(
				length / 5,
			)
			last = next
		}
	}
})

test('half the time is half the way along the path', () => {
	const curve = {
		from: { x: 0, y: 0 },
		c1: { x: 0, y: 0 },
		c2: { x: 0, y: 0 },
		to: { x: 100, y: 0 },
		durationMs: 100,
		skew: 0,
	} as const
	expect(along(curve)(50).x).toBeCloseTo(50, 1)
})

test('a move does not jump back just before its end', () => {
	const curve = {
		from: { x: 0, y: 0 },
		c1: { x: 30, y: 40 },
		c2: { x: 60, y: 90 },
		to: { x: 100, y: 0 },
		durationMs: 1000,
		skew: 0,
	} as const
	for (const before of [1, 0.1, 0.01, 1e-3, 1e-4, 1e-5, 1e-9]) {
		const { x, y } = along(curve)(1000 - before)
		expect(Math.hypot(x - 100, y)).toBeLessThan(0.1)
	}
})

test('going nowhere takes no time', () => {
	const here = { x: 9, y: 9 }
	const curve = planMove(here, here, undefined, size)
	expect(curve.durationMs).toBe(0)
	expect(along(curve)(0)).toEqual(here)
})

test('a small target takes longer than a large one', () => {
	const time = (side: number) =>
		planMove(
			{ x: 0, y: 0 },
			{ x: 700, y: 0 },
			{ x: 700, y: 0, width: side, height: side },
			size,
		).durationMs
	expect(time(8)).toBeGreaterThan(time(300))
})

test('scroll steps add up to the whole way', () => {
	const steps = planScroll({ dx: -30, dy: 1234 })
	expect(steps.reduce((sum, step) => sum + step.dy, 0)).toBeCloseTo(1234, 6)
	expect(steps.reduce((sum, step) => sum + step.dx, 0)).toBeCloseTo(-30, 6)
})

test('typing keeps every character, emoji whole', () => {
	const typed = planTyping('a 👍b').map((step) => step.char)
	expect(typed).toEqual(['a', ' ', '👍', 'b'])
})
