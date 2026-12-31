import { createHash } from 'node:crypto'
import { open, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as v from 'valibot'

import { type Event, EventLog, Manifest, type Surface } from './format.ts'

export const VIDEO = 'viewport.mp4'
const EVENTS = 'events.jsonl'
const MANIFEST = 'manifest.json'

type Shared = 'seq' | 'epoch' | 't'
type Line<T> = T extends unknown ? Omit<T, Shared> : never

/** One line before it has a place in the log: `at` is host time. */
export type Fact = { at: number; line: Line<Event> }

/** A stretch of filming without a pause, and where it starts on both clocks. */
export type Segment = { hostMs: number; videoMs: number; endHostMs?: number }

/** What the finished video file really holds, read back from the file. */
export type VideoFacts = {
	width: number
	height: number
	fps: 30 | 60
	frames: number
	/** The furthest any frame is from its place on the constant-rate grid. */
	maxDriftMs: number
}

class BundleError extends Error {
	readonly code = 'CAPTURE_INVALID'
}

/**
 * The host-to-video correspondence. Paused time does not exist in the video;
 * what happened then has no place in it.
 */
export function mediaTime(segments: readonly Segment[], hostMs: number) {
	for (let epoch = segments.length - 1; epoch >= 0; epoch--) {
		const segment = segments[epoch]!
		if (hostMs < segment.hostMs) continue
		if (segment.endHostMs !== undefined && hostMs > segment.endHostMs)
			return undefined
		return { epoch, t: segment.videoMs + (hostMs - segment.hostMs) }
	}
	return undefined
}

/** Puts every fact on the video's timeline, in order. Paused facts have no place there. */
export function layOut(
	facts: readonly Fact[],
	segments: readonly Segment[],
	durationMs: number,
) {
	const placed = facts.flatMap((fact, order) => {
		const media = mediaTime(segments, fact.at)
		if (!media) return []
		// A stretch's last slot is written up to half a frame before its end, and
		// the next stretch starts right after that slot.
		const end = segments[media.epoch + 1]?.videoMs ?? durationMs
		return [
			{ ...media, t: Math.min(media.t, end), end, order, line: fact.line },
		]
	})
	placed.sort((a, b) => a.epoch - b.epoch || a.t - b.t || a.order - b.order)
	return placed.map(({ epoch, t, end, line }, seq) => ({
		seq,
		epoch,
		t,
		...line,
		...(line.kind === 'live' && line.message.type === 'pointer_event'
			? {
					itemTimes: line.message.events.map((event, _, [first]) =>
						Math.min(end, t + (event.at - first!.at)),
					),
				}
			: {}),
	})) as Event[]
}

async function digest(path: string) {
	const bytes = await readFile(path)
	return {
		bytes: bytes.byteLength,
		sha256: createHash('sha256').update(bytes).digest('hex'),
	}
}

const reasons = (issues: readonly v.BaseIssue<unknown>[]) =>
	issues
		.slice(0, 3)
		.map((issue) => `${v.getDotPath(issue) ?? 'whole'}: ${issue.message}`)
		.join('; ')

/**
 * Checks what the schemas cannot see, then writes the log and, last, the
 * manifest: a directory without one is not a recording.
 */
export async function publish(
	dir: string,
	input: {
		id: string
		label?: string
		startedAt: Date
		finishedAt: Date
		/** What the recorder counted while writing. */
		framesWritten: number
		video: VideoFacts
		events: Event[]
	},
): Promise<Manifest> {
	const { video, events } = input
	const frameMs = 1000 / video.fps
	const durationMs = video.frames * frameMs
	const refuse = (message: string) => {
		throw new BundleError(message)
	}
	if (video.frames !== input.framesWritten)
		refuse(
			`the video file holds ${video.frames} frames, ${input.framesWritten} were written`,
		)
	if (video.maxDriftMs > 1)
		refuse(
			`the video is not constant rate: a frame is ${video.maxDriftMs.toFixed(1)} ms off`,
		)
	const log = v.safeParse(EventLog, events)
	if (!log.success) refuse(`events: ${reasons(log.issues)}`)
	for (const event of events) {
		if (event.t > durationMs + 0.001)
			refuse(`an event at ${event.t} ms is past the video's ${durationMs} ms`)
		if (event.kind === 'keyframe' || event.kind === 'geometry')
			checkRect(event.surface, video, refuse)
	}

	const eventsPath = join(dir, EVENTS)
	await writeFile(
		eventsPath,
		events.map((event) => `${JSON.stringify(event)}\n`).join(''),
	)
	const manifest = v.safeParse(Manifest, {
		schemaVersion: 2,
		id: input.id,
		...(input.label ? { label: input.label } : {}),
		surface: 'window',
		backend: 'screencapturekit',
		status: 'ready',
		startedAt: input.startedAt.toISOString(),
		finishedAt: input.finishedAt.toISOString(),
		video: {
			...(await digest(join(dir, VIDEO))),
			width: video.width,
			height: video.height,
			fps: video.fps,
			frames: video.frames,
			durationMs,
		},
		events: { ...(await digest(eventsPath)), count: events.length },
		redactionsBurned: 0,
	})
	if (!manifest.success)
		throw new BundleError(`manifest: ${reasons(manifest.issues)}`)
	await writeWhole(
		join(dir, MANIFEST),
		`${JSON.stringify(manifest.output, null, '\t')}\n`,
	)
	return manifest.output
}

function checkRect(
	{ contentRect: rect }: Surface,
	video: VideoFacts,
	refuse: (message: string) => void,
) {
	// A window dragged off its place is still described; only the opening
	// geometry must fill the picture, and it does by construction.
	if (
		rect.x >= video.width ||
		rect.y >= video.height ||
		rect.x + rect.width <= 0 ||
		rect.y + rect.height <= 0
	)
		refuse('the window left the picture entirely')
}

/** Renamed into place after reaching the disk, so a reader never sees half of it. */
async function writeWhole(path: string, text: string) {
	const file = await open(`${path}.part`, 'w')
	try {
		await file.writeFile(text)
		await file.sync()
	} finally {
		await file.close()
	}
	await rename(`${path}.part`, path)
}

export async function readManifest(dir: string) {
	const text = await readFile(join(dir, MANIFEST), 'utf8').catch(
		() => undefined,
	)
	return text === undefined ? undefined : v.parse(Manifest, JSON.parse(text))
}
