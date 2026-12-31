/**
 * How an agent's hand moves, types and scrolls: paced so that a person beside it,
 * or watching the film, can follow. It is for being watched, not for passing as a
 * person; `pace: 'instant'` skips it.
 */
export type Point = { x: number; y: number }
export type Box = Point & { width: number; height: number }
type Size = { width: number; height: number }

export type ActionKind =
	| 'click'
	| 'dblclick'
	| 'hover'
	| 'fill'
	| 'press'
	| 'drag'
	| 'wheel'

/** A cubic Bézier the pointer runs along: at rest at both ends, fastest halfway. */
export type Curve = {
	from: Point
	c1: Point
	c2: Point
	to: Point
	durationMs: number
	skew: 0
}

/** One sample per frame at 60 Hz. */
export const FRAME_MS = 1000 / 60

/** Anywhere within `share` of `ms`, so that nothing ticks like a metronome. */
const about = (ms: number, share = 0.25) =>
	ms * (1 + share * (2 * Math.random() - 1))

/** Before an action: time to see what is about to be used. */
export function pauseMs(kind: ActionKind, sameTarget: boolean) {
	if (sameTarget) return about(200)
	return about(kind === 'wheel' ? 250 : 550)
}

export const buttonHoldMs = () => about(90)
export const keyHoldMs = () => about(60)

/** Longer for a far or a small target, as a hand takes (Fitts's law). */
export function planMove(
	from: Point | undefined,
	to: Point,
	target: Box | undefined,
	size: Size,
): Curve {
	const start = from ?? { x: size.width / 2, y: size.height / 2 }
	const dx = to.x - start.x
	const dy = to.y - start.y
	const distance = Math.hypot(dx, dy)
	const width = Math.max(1, Math.min(target?.width ?? 20, target?.height ?? 20))
	// A slight bow to one side; the control points stay in the window, so the path does.
	const bow = (Math.random() < 0.5 ? -1 : 1) * about(0.08, 0.5)
	const control = (share: number) => ({
		x: Math.min(Math.max(start.x + dx * share - dy * bow, 0), size.width),
		y: Math.min(Math.max(start.y + dy * share + dx * bow, 0), size.height),
	})
	return {
		from: start,
		c1: control(1 / 3),
		c2: control(2 / 3),
		to,
		durationMs:
			distance < 1
				? 0
				: Math.min(
						about(200 + 110 * Math.log2(distance / width + 1), 0.1),
						1200,
					),
		skew: 0,
	}
}

/** From 0 to 1 with neither speed nor acceleration at the ends (minimum jerk). */
const ease = (t: number) => t ** 3 * (10 + t * (6 * t - 15))

const ARCS = 64

/**
 * Where the pointer is `elapsed` ms into a move. The eased share is of the
 * path's length, not of the Bézier's parameter: whoever draws the film from the
 * recorded curve does the same sum (docs/recording-format.md).
 */
export function along({ from, c1, c2, to, durationMs }: Curve) {
	const at = (u: number): Point => {
		const w = 1 - u
		const [a, b, c, d] = [w ** 3, 3 * w * w * u, 3 * w * u * u, u ** 3]
		return {
			x: a * from.x + b * c1.x + c * c2.x + d * to.x,
			y: a * from.y + b * c1.y + c * c2.y + d * to.y,
		}
	}
	const lengths = [0]
	for (let i = 1, last = from; i <= ARCS; i++) {
		const next = at(i / ARCS)
		lengths.push(lengths[i - 1]! + Math.hypot(next.x - last.x, next.y - last.y))
		last = next
	}
	return (elapsed: number): Point => {
		if (elapsed >= durationMs) return to
		if (elapsed <= 0) return from
		const share = ease(elapsed / durationMs)
		// So near the end that rounding has it there, or past it.
		if (share >= 1) return to
		const length = share * lengths[ARCS]!
		const arc = Math.max(
			1,
			lengths.findIndex((l) => l >= length),
		)
		const [low, high] = [lengths[arc - 1]!, lengths[arc]!]
		const part = high > low ? (length - low) / (high - low) : 0
		return at((arc - 1 + part) / ARCS)
	}
}

/** One key per character, a little slower where a word starts. */
export function planTyping(text: string) {
	let last = ''
	return [...text].map((char) => {
		const beforeMs = about(last === ' ' ? 110 : 65, 0.45)
		last = char
		return { char, beforeMs, holdMs: keyHoldMs() }
	})
}

/** A scroll in one breath: a step per frame that together are exactly `by`. */
export function planScroll({ dx, dy }: { dx: number; dy: number }) {
	const durationMs = Math.min(1200, 200 + 12 * Math.sqrt(Math.hypot(dx, dy)))
	const frames = Math.round(durationMs / FRAME_MS)
	return Array.from({ length: frames }, (_, i) => {
		const share = ease((i + 1) / frames) - ease(i / frames)
		return { dx: dx * share, dy: dy * share, beforeMs: FRAME_MS }
	})
}
