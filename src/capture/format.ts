/**
 * The recording as files: `manifest.json` and one line of `events.jsonl`.
 * docs/recording-format.md says it for people; change both together. Whoever
 * reads recordings reads this shape, so a change that breaks them needs a new
 * `schemaVersion`.
 */
import * as v from 'valibot'

const Count = v.pipe(v.number(), v.integer(), v.minValue(0))
const Finite = v.pipe(v.number(), v.finite())
const Nonnegative = v.pipe(Finite, v.minValue(0))
const Positive = v.pipe(Finite, v.gtValue(0))
const Even = v.pipe(Count, v.minValue(2), v.multipleOf(2))
/** A share of the window's width or height, from its top left. */
const Fraction = v.pipe(Finite, v.minValue(0), v.maxValue(1))
const Name = v.pipe(v.string(), v.nonEmpty())
const Label = v.pipe(v.string(), v.maxLength(80))
const Timestamp = v.pipe(v.string(), v.isoTimestamp())

const Point = v.strictObject({ x: Finite, y: Finite })
const Box = v.strictObject({
	x: Finite,
	y: Finite,
	width: Nonnegative,
	height: Nonnegative,
})

/** The filmed window; `contentRect` is where it is in the picture, in video pixels. */
const Surface = v.strictObject({
	kind: v.literal('window'),
	windowId: Name,
	app: Name,
	bundleId: v.optional(Name),
	title: v.string(),
	width: Positive,
	height: Positive,
	scaleFactor: Positive,
	contentRect: v.strictObject({
		x: Finite,
		y: Finite,
		width: Positive,
		height: Positive,
	}),
})
export type Surface = v.InferOutput<typeof Surface>

/** The most characters an input tells of; `count` is left out above it. */
export const MAX_COUNT = 100_000

export const POINTER_KEYS = [
	'Enter',
	'Tab',
	'Escape',
	'Backspace',
	'Delete',
	'Space',
	'ArrowUp',
	'ArrowDown',
	'ArrowLeft',
	'ArrowRight',
	'Home',
	'End',
	'PageUp',
	'PageDown',
] as const

/** `at` is the host clock in ms: good for differences only, the line's `t` is the video's. */
const Place = { at: Nonnegative, x: Fraction, y: Fraction }

const PointerInput = v.variant('action', [
	v.strictObject({ action: v.literal('move'), ...Place }),
	v.strictObject({
		action: v.picklist(['down', 'up']),
		...Place,
		clickCount: Count,
		label: v.optional(Label),
	}),
	v.strictObject({
		action: v.literal('wheel'),
		...Place,
		dx: Finite,
		dy: Finite,
	}),
	v.strictObject({
		action: v.literal('input'),
		...Place,
		inputKind: v.picklist(['text', 'press', 'select', 'files']),
		box: v.optional(Box),
		count: v.optional(v.pipe(Count, v.maxValue(MAX_COUNT))),
		key: v.optional(v.picklist(POINTER_KEYS)),
	}),
])

const PointerMessage = v.variant('type', [
	v.strictObject({
		type: v.literal('pointer_event'),
		windowId: Name,
		events: v.pipe(v.array(PointerInput), v.minLength(1)),
	}),
	/** A whole move, said as it starts. */
	v.strictObject({
		type: v.literal('pointer_motion'),
		windowId: Name,
		id: Name,
		at: Nonnegative,
		curve: v.strictObject({
			from: Point,
			c1: Point,
			c2: Point,
			to: Point,
			durationMs: v.pipe(Nonnegative, v.maxValue(2400)),
			/** How far the speed's peak is from the middle of the move. */
			skew: v.literal(0),
		}),
		action: v.optional(
			v.picklist(['click', 'dblclick', 'hover', 'drag', 'wheel', 'input']),
		),
		box: v.optional(Box),
		label: v.optional(Label),
	}),
	v.strictObject({
		type: v.literal('pointer_motion_end'),
		windowId: Name,
		id: Name,
		...Place,
		completed: v.boolean(),
	}),
])
export type PointerMessage = v.InferOutput<typeof PointerMessage>

/** `t`: ms into the video. `epoch`: which stretch between two pauses. */
const Envelope = { seq: Count, epoch: Count, t: Nonnegative }

const Event = v.variant('kind', [
	/** Everything a reader needs to start here; one opens every epoch. */
	v.strictObject({
		...Envelope,
		kind: v.literal('keyframe'),
		videoGeometry: v.strictObject({ width: Even, height: Even }),
		surface: Surface,
		/** Always the agent: while a person has the window nothing is filmed. */
		control: v.strictObject({
			generation: v.literal(0),
			owner: v.literal('agent'),
			since: Timestamp,
			by: v.strictObject({ kind: v.literal('agent') }),
		}),
		approvalWaiting: v.literal(false),
		pointerSnapshot: v.optional(v.strictObject({ x: Fraction, y: Fraction })),
		redacts: v.tuple([]),
	}),
	v.pipe(
		v.strictObject({
			...Envelope,
			kind: v.literal('live'),
			message: PointerMessage,
			/** Each input's own `t`, for `pointer_event` only. */
			itemTimes: v.optional(v.array(Nonnegative)),
		}),
		v.check(({ message, itemTimes, t }) => {
			if (message.type !== 'pointer_event') return !itemTimes
			return (
				itemTimes?.length === message.events.length &&
				itemTimes[0] === t &&
				itemTimes.every((at, i) => i === 0 || at >= itemTimes[i - 1]!)
			)
		}, 'itemTimes: one time per input of a pointer_event, from t on'),
	),
	v.strictObject({
		...Envelope,
		kind: v.literal('geometry'),
		surface: Surface,
	}),
	v.strictObject({
		...Envelope,
		kind: v.literal('director'),
		type: v.literal('mark'),
		name: v.pipe(Name, v.maxLength(200)),
		note: v.optional(v.pipe(v.string(), v.maxLength(2000))),
	}),
	v.strictObject({
		...Envelope,
		kind: v.literal('director'),
		type: v.literal('pause_gap'),
		pausedDurationMs: Nonnegative,
		reason: v.optional(v.pipe(v.string(), v.maxLength(2000))),
	}),
])
export type Event = v.InferOutput<typeof Event>

export const EventLog = v.pipe(
	v.array(Event),
	v.check((lines) => {
		const [first] = lines
		if (first?.kind !== 'keyframe' || first.t !== 0 || first.epoch !== 0)
			return false
		/** The latest input so far; a new epoch may not start before it. */
		let latest = 0
		return lines.every((line, i) => {
			const last = lines[i - 1]
			if (!last) return true
			const opens = line.epoch === last.epoch + 1 && line.kind === 'keyframe'
			if (!opens && line.epoch !== last.epoch) return false
			if (opens && line.t < latest) return false
			if (line.kind === 'live')
				latest = Math.max(latest, line.itemTimes?.at(-1) ?? 0)
			return line.seq > last.seq && line.t >= last.t
		})
	}, 'a log opens with a keyframe at 0, goes forward, and opens each stretch with a keyframe'),
)

const Written = {
	bytes: Count,
	sha256: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
}

/** Written last: a folder without one is not a recording. */
export const Manifest = v.pipe(
	v.strictObject({
		schemaVersion: v.literal(2),
		id: v.pipe(v.string(), v.regex(/^cap_[a-z0-9]+$/)),
		label: v.optional(v.pipe(v.string(), v.maxLength(200))),
		surface: v.literal('window'),
		backend: v.literal('screencapturekit'),
		status: v.literal('ready'),
		startedAt: Timestamp,
		finishedAt: Timestamp,
		video: v.strictObject({
			...Written,
			width: Even,
			height: Even,
			fps: v.picklist([30, 60]),
			frames: Count,
			durationMs: Nonnegative,
		}),
		events: v.strictObject({ ...Written, count: Count }),
		redactionsBurned: v.literal(0),
	}),
	v.check(
		({ video }) =>
			Math.abs(video.durationMs - (video.frames * 1000) / video.fps) <= 1,
		'video.durationMs must be frames / fps',
	),
)
export type Manifest = v.InferOutput<typeof Manifest>
