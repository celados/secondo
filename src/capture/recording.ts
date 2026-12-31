import { randomBytes } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Manifest, PointerMessage, Surface as Filmed } from './format.ts'

import { hostMs } from '../driver/host-clock.ts'
import {
	type Fact,
	type Segment,
	type VideoFacts,
	VIDEO,
	layOut,
	publish,
} from './bundle.ts'

/** `exec_aborted`: the script that was running failed or was cancelled. */
type PauseReason = 'user' | 'exec_aborted'

/** What a provider must offer to be filmed: it reports the input it really sent. */
export interface CaptureSource {
	/** The window it works in; the picture is this window. */
	readonly windowId: number
	/** Where the pointer rests, as a fraction of the window; undefined before its first move. */
	readonly pointer: { x: number; y: number } | undefined
	/** `at` is the host time the input was sent. Returns the function that stops listening. */
	onInput(
		listener: (input: { at: number; message: PointerMessage }) => void,
	): () => void
}

/** The part of Secondo.app's lease that films. */
interface Recorder {
	request<T>(op: string, params?: Record<string, unknown>): Promise<T>
	on(
		event: string,
		listener: (params: Record<string, unknown>) => void,
	): () => void
	readonly closed: Promise<void>
}

type Rect = [x: number, y: number, width: number, height: number]
type Surface = {
	windowId: number
	app: string
	bundleId: string
	title: string
	frame: Rect
	scale: number
	/** In points; the bundle wants video pixels. */
	contentRect: Rect
}
type Started = {
	hostMs: number
	videoMs: number
	width: number
	height: number
	fps: 30 | 60
	surface: Surface
}
type Stopped = {
	frames: number
	missed: number
	fresh: number
	held: number
	file: VideoFacts
}

type Warning = { code: string; at?: number; message: string }
export type Finished = {
	id: string
	state: 'ready' | 'failed'
	dir: string
	warnings: Warning[]
	manifest?: Manifest
	error?: string
	/** Why it broke off, for Secondo.app to say in the person's words. */
	code?: string
}
/** Whose it is, for the person who looks through their recordings. */
type Origin = { session: string; agent?: string; thread?: string }
type State = 'recording' | 'paused' | 'finalizing' | 'ready' | 'failed'

export class CaptureError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message)
	}
}

const inPicture = ({ x, y }: { x: number; y: number }) =>
	x >= 0 && x <= 1 && y >= 0 && y <= 1

/** What the bundle's schema would refuse only once the film is over. */
function named(what: string, text: string, max: number) {
	if (typeof text === 'string' && text && text.length <= max) return
	throw new CaptureError(
		'INVALID_INPUT',
		`${what} is a text of 1 to ${max} characters.`,
	)
}

const surface = (from: Surface): Filmed => {
	const [, , width, height] = from.frame
	const [x, y, w, h] = from.contentRect.map((n) => n * from.scale) as Rect
	return {
		kind: 'window',
		windowId: String(from.windowId),
		app: from.app || 'Unknown',
		...(from.bundleId ? { bundleId: from.bundleId } : {}),
		title: from.title,
		width,
		height,
		scaleFactor: from.scale,
		contentRect: { x, y, width: w, height: h },
	}
}

/**
 * One take of one window: Secondo.app films, the source reports input, and this
 * puts both on one timeline. The provider's own work is none of its business.
 */
export class Recording {
	#state: State = 'recording'
	#pausedFor: PauseReason | undefined
	#pausedAt = 0
	#byUser = false
	readonly #facts: Fact[] = []
	readonly #segments: Segment[]
	readonly #warnings: Warning[] = []
	readonly #startedAt = new Date()
	readonly #unhook: (() => void)[]
	#surface: Surface
	/** The video file is whole; what is left to do needs no Secondo.app. */
	#filmed = false
	/** Moves that end outside the window, whose ends are left out with them. */
	readonly #offPicture = new Set<string>()
	/** Pauses and resumes run one after the other. */
	#turn: Promise<unknown> = Promise.resolve()
	readonly #done = Promise.withResolvers<Finished>()

	private constructor(
		readonly id: string,
		readonly dir: string,
		private readonly label: string | undefined,
		private readonly recorder: Recorder,
		private readonly source: CaptureSource,
		private readonly started: Started,
	) {
		this.#surface = started.surface
		this.#segments = [{ hostMs: started.hostMs, videoMs: 0 }]
		this.#keyframe(started.hostMs)
		this.#unhook = [
			source.onInput(({ at, message }) => this.#input(at, message)),
			recorder.on('capture.geometry', (event) => this.#moved(event)),
			recorder.on('capture.warning', (event) =>
				this.#warn(
					String(event.code),
					Number(event.hostMs),
					WARNINGS[String(event.code)]?.(event) ?? '',
				),
			),
			recorder.on('capture.failed', (event) =>
				this.#fail(
					`${String(event.message)} (${String(event.code)})`,
					String(event.code),
				),
			),
		]
		void recorder.closed.then(() => {
			if (!this.#filmed) this.#fail('Secondo.app went away.', 'APP_GONE')
		})
	}

	static async start(
		recorder: Recorder,
		source: CaptureSource,
		options: {
			root: string
			origin: Origin
			label?: string
			fps?: 30 | 60
		},
	) {
		if (options.label !== undefined) named('`label`', options.label, 200)
		const id = `cap_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
		const dir = join(options.root, id)
		await mkdir(dir, { recursive: true, mode: 0o700 })
		const started = await recorder
			.request<Started>('capture.start', {
				windowId: source.windowId,
				path: join(dir, VIDEO),
				fps: options.fps ?? 60,
			})
			.catch(async (error) => {
				// Nothing was filmed; the person need not see it among their recordings.
				await rm(dir, { recursive: true, force: true })
				throw error
			})
		// At once: a session that dies while filming leaves its film without a word.
		await writeFile(
			join(dir, ORIGIN),
			JSON.stringify({ ...options.origin, label: options.label }, null, '\t'),
		).catch(() => {})
		return new Recording(id, dir, options.label, recorder, source, started)
	}

	get state() {
		return this.#state
	}

	/** Filming or paused: its Mac cannot start another. */
	get active() {
		return this.#state === 'recording' || this.#state === 'paused'
	}

	get finished(): Promise<Finished> {
		return this.#done.promise
	}

	status() {
		return {
			id: this.id,
			state: this.#state,
			...(this.#pausedFor ? { paused: this.#pausedFor } : {}),
			mediaMs: Math.round(this.#mediaNow()),
			dir: this.dir,
			warnings: this.#warnings,
		}
	}

	#mediaNow() {
		const last = this.#segments.at(-1)!
		return last.videoMs + (last.endHostMs ?? hostMs()) - last.hostMs
	}

	#keyframe(at: number) {
		const { width, height } = this.started
		const pointer = this.source.pointer
		this.#facts.push({
			at,
			line: {
				kind: 'keyframe',
				videoGeometry: { width, height },
				surface: surface(this.#surface),
				control: {
					generation: 0,
					owner: 'agent',
					since: this.#startedAt.toISOString(),
					by: { kind: 'agent' },
				},
				approvalWaiting: false,
				...(pointer && inPicture(pointer) ? { pointerSnapshot: pointer } : {}),
				redacts: [],
			},
		})
	}

	#input(at: number, message: PointerMessage) {
		// A pause ends at the host time Secondo.app gives it, so input is kept until the
		// whole timeline is known; what falls in the pause has no place in it.
		if (!this.active) return
		const points =
			message.type === 'pointer_event'
				? message.events
				: message.type === 'pointer_motion'
					? [message.curve.to]
					: [message]
		if (
			!points.every(inPicture) ||
			(message.type === 'pointer_motion_end' &&
				this.#offPicture.has(message.id))
		) {
			if (message.type === 'pointer_motion') this.#offPicture.add(message.id)
			// The picture is the window; what is outside cannot be drawn on it.
			this.#warn(
				'INPUT_OFF_PICTURE',
				at,
				'Input landed outside the filmed window and is not in the recording.',
			)
			return
		}
		this.#facts.push({ at, line: { kind: 'live', message } })
	}

	#moved(event: Record<string, unknown>) {
		this.#surface = event.surface as Surface
		if (this.#state !== 'recording') return
		const at = Number(event.hostMs)
		this.#facts.push({
			at,
			line: { kind: 'geometry', surface: surface(this.#surface) },
		})
		this.#warn(
			'WINDOW_MOVED',
			at,
			'The filmed window moved or changed size; the picture did not follow it.',
		)
	}

	#warn(code: string, at: number, message: string) {
		// What happens during a pause is not in the film.
		if (this.#state !== 'recording') return
		// One line per kind and second: a dragged window reports every frame.
		const last = this.#warnings.findLast((warning) => warning.code === code)
		const t = Math.round(
			this.#segments.at(-1)!.videoMs + at - this.#segments.at(-1)!.hostMs,
		)
		if (last?.at !== undefined && t - last.at < 1000) return
		this.#warnings.push({ code, at: t, message })
	}

	#expect(...states: State[]) {
		if (states.includes(this.#state)) return
		throw new CaptureError(
			'CAPTURE_STATE',
			this.#byUser
				? `The user stopped capture ${this.id}; ask before filming again.`
				: `Capture ${this.id} is ${this.#state}, not ${states.join(' or ')}.`,
		)
	}

	mark(name: string, note?: string) {
		this.#expect('recording')
		named('A mark’s name', name, 200)
		if (note !== undefined) named('A mark’s note', note, 2_000)
		const at = hostMs()
		this.#facts.push({
			at,
			line: { kind: 'director', type: 'mark', name, ...(note ? { note } : {}) },
		})
		return { name, t: Math.round(this.#mediaNow()) }
	}

	#next<T>(work: () => Promise<T>): Promise<T> {
		const next = this.#turn.then(work)
		this.#turn = next.catch(() => {})
		return next
	}

	pause(reason: PauseReason = 'user') {
		return this.#next(async () => {
			this.#expect('recording')
			// Until Secondo.app has answered it is still filming, and input still counts.
			const paused = await this.recorder.request<{ hostMs: number }>(
				'capture.pause',
			)
			this.#pausedAt = paused.hostMs
			this.#pausedFor = reason
			this.#segments.at(-1)!.endHostMs = paused.hostMs
			if (this.#state === 'recording') this.#state = 'paused'
		})
	}

	resume() {
		return this.#next(async () => {
			this.#expect('paused')
			const resumed = await this.recorder.request<{
				hostMs: number
				videoMs: number
				surface: Surface
			}>('capture.resume')
			this.#surface = resumed.surface
			this.#segments.push({ hostMs: resumed.hostMs, videoMs: resumed.videoMs })
			this.#keyframe(resumed.hostMs)
			this.#facts.push({
				at: resumed.hostMs,
				line: {
					kind: 'director',
					type: 'pause_gap',
					pausedDurationMs: resumed.hostMs - this.#pausedAt,
					reason: this.#pausedFor,
				},
			})
			this.#pausedFor = undefined
			if (this.#state === 'paused') this.#state = 'recording'
		})
	}

	/** Ends the take; `finished` settles once the bundle is written and checked. */
	stop(by: 'agent' | 'user' = 'agent') {
		this.#expect('recording', 'paused')
		this.#byUser = by === 'user'
		if (this.#byUser)
			this.#warnings.push({
				code: 'STOPPED_BY_USER',
				at: Math.round(this.#mediaNow()),
				message:
					'The user stopped the recording here, or closed the window. Ask before filming again.',
			})
		this.#state = 'finalizing'
		const at = hostMs()
		// After a pause or resume that is still on its way.
		this.#next(() => this.#finalize(at)).catch((error) =>
			this.#fail(
				error instanceof Error ? error.message : String(error),
				(error as { code?: string }).code,
			),
		)
	}

	async #finalize(at: number) {
		// It broke off meanwhile; Secondo.app may be filming the next one by now.
		if (this.#state !== 'finalizing') return
		const last = this.#segments.at(-1)!
		last.endHostMs ??= Math.max(at, last.hostMs)
		const stopped = await this.recorder.request<Stopped>('capture.stop')
		if (this.#state !== 'finalizing') return
		this.#filmed = true
		if (stopped.missed)
			throw new CaptureError(
				'FRAMES_LOST',
				`The encoder fell behind and lost ${stopped.missed} frames. Film again, with less running or at 30 fps.`,
			)
		if (stopped.held)
			this.#warnings.push({
				code: 'PICTURE_HELD',
				message: `The picture stood still for ${stopped.held} frames while another app’s new window was kept out of it.`,
			})
		const { file } = stopped
		const events = layOut(
			this.#facts,
			this.#segments,
			(file.frames * 1000) / file.fps,
		)
		const manifest = await publish(this.dir, {
			id: this.id,
			label: this.label,
			startedAt: this.#startedAt,
			finishedAt: new Date(),
			framesWritten: stopped.frames,
			video: file,
			events,
		})
		this.#settle({ state: 'ready', manifest })
	}

	#fail(error: string, code?: string) {
		if (this.#state === 'ready' || this.#state === 'failed') return
		this.#settle({ state: 'failed', error, code })
	}

	#settle(end: Pick<Finished, 'state' | 'manifest' | 'error' | 'code'>) {
		this.#state = end.state
		for (const unhook of this.#unhook) unhook()
		const finished = {
			id: this.id,
			dir: this.dir,
			warnings: this.#warnings,
			...end,
		}
		// Beside the bundle, for whoever asks after this process is gone. The
		// clock correspondence has no place in the bundle itself.
		// Whole at once: Secondo.app reads it as soon as it is there.
		const file = join(this.dir, RESULT)
		void writeFile(
			`${file}.part`,
			JSON.stringify({ ...finished, segments: this.#segments }, null, '\t'),
		)
			.then(() => rename(`${file}.part`, file))
			.catch(() => {})
			.then(() => this.#done.resolve(finished))
	}
}

export const RESULT = 'secondo.json'
export const ORIGIN = 'origin.json'

const WARNINGS: Record<string, (event: Record<string, unknown>) => string> = {
	FOREIGN_WINDOW: ({ app }) =>
		`A window of ${String(app)} that macOS cannot leave out is over the filmed one.`,
	FRONT_CHANGED: ({ app }) => `${String(app)} came to the front while filming.`,
}
