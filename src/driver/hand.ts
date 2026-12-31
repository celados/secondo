import type { PointerMessage } from '../capture/format.ts'

import { hostMs, until } from './host-clock.ts'
import {
	type ActionKind,
	type Box,
	type Curve,
	type Point,
	FRAME_MS,
	along,
	buttonHoldMs,
	pauseMs,
	planMove,
} from './plan.ts'

type Size = { width: number; height: number }
export type Pace = 'human' | 'instant'
type Input = { at: number; message: PointerMessage }
type PointerInput = Extract<
	PointerMessage,
	{ type: 'pointer_event' }
>['events'][number]
/** One input without its place: the hand knows where the pointer is. */
type Act<T = PointerInput> = T extends unknown
	? Omit<T, 'at' | 'x' | 'y'>
	: never

/**
 * The one pointer of a session. Web content and native controls get their input
 * through different channels, but it is the same hand that crosses between
 * them, and every input is reported here with the time it was sent.
 *
 * Points are in window points; what is reported is a fraction of the window.
 */
export class Hand {
	#at: Point | undefined
	#motions = 0
	#listeners = new Set<(input: Input) => void>()
	#lastKey: unknown

	constructor(
		private readonly windowId: number,
		public size: Size,
		public pace: Pace,
	) {}

	get position() {
		return this.#at
	}

	get pointer() {
		return this.#at && this.#fraction(this.#at)
	}

	onInput(listener: (input: Input) => void) {
		this.#listeners.add(listener)
		return () => void this.#listeners.delete(listener)
	}

	#fraction({ x, y }: Point): Point {
		return { x: x / this.size.width, y: y / this.size.height }
	}

	/** A box in window points, as the recording has it. */
	shareOf(box: Box): Box {
		const { x, y } = this.#fraction(box)
		return {
			x,
			y,
			width: box.width / this.size.width,
			height: box.height / this.size.height,
		}
	}

	#emit(at: number, message: PointerMessage) {
		for (const listener of this.#listeners) listener({ at, message })
	}

	/** Reports an input made where the pointer is. */
	did(at: number, act: Act) {
		const { x, y } = this.pointer ?? { x: 0.5, y: 0.5 }
		this.#emit(at, {
			type: 'pointer_event',
			windowId: String(this.windowId),
			events: [{ ...act, at, x, y } as PointerInput],
		})
	}

	/** A pause before acting, so that whoever watches can follow. */
	async react(kind: ActionKind, signal: AbortSignal, target?: unknown) {
		const sameTarget = target !== undefined && target === this.#lastKey
		this.#lastKey = target
		if (this.pace === 'instant') return
		await until(hostMs() + pauseMs(kind, sameTarget), signal)
	}

	/**
	 * Goes to `to` along a planned path; `step` sends each sample to whatever is
	 * under it. An interrupted move is reported where it really stopped.
	 */
	async move(
		to: Point,
		target: Box | undefined,
		info: { kind: ActionKind; label?: string },
		signal: AbortSignal,
		step: (point: Point) => void,
	) {
		const from = this.#at
		if (this.pace === 'instant') {
			signal.throwIfAborted()
			this.#at = to
			const at = hostMs()
			step(to)
			this.did(at, { action: 'move' })
			return buttonHoldMs()
		}
		const curve = planMove(from, to, target, this.size)
		const id = `m${++this.#motions}`
		const pointAt = along(curve)
		const started = hostMs()
		const { durationMs } = curve
		this.#emit(started, {
			type: 'pointer_motion',
			windowId: String(this.windowId),
			id,
			at: started,
			action: motionAction(info.kind),
			curve: this.#curve(curve),
			...(target ? { box: this.shareOf(target) } : {}),
			...(info.label ? { label: info.label.slice(0, 80) } : {}),
		})
		let completed = false
		try {
			for (let elapsed = 0; elapsed < durationMs;) {
				elapsed = Math.min(hostMs() - started, durationMs)
				this.#at = pointAt(elapsed)
				step(this.#at)
				await until(started + Math.min(elapsed + FRAME_MS, durationMs), signal)
			}
			this.#at = to
			step(to)
			completed = true
		} finally {
			const at = hostMs()
			this.#emit(at, {
				type: 'pointer_motion_end',
				windowId: String(this.windowId),
				id,
				at,
				...this.#fraction(this.#at!),
				completed,
			})
		}
		return buttonHoldMs()
	}

	#curve(curve: Curve): Curve {
		return {
			...curve,
			from: this.#fraction(curve.from),
			c1: this.#fraction(curve.c1),
			c2: this.#fraction(curve.c2),
			to: this.#fraction(curve.to),
		}
	}
}

const motionAction = (kind: ActionKind) =>
	kind === 'fill' || kind === 'press' ? 'input' : kind
