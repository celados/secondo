import { afterEach, expect, test } from 'bun:test'
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PointerMessage } from './format.ts'

import { hostMs } from '../driver/host-clock.ts'
import {
	type Fact,
	type VideoFacts,
	layOut,
	mediaTime,
	readManifest,
} from './bundle.ts'
import { finishedCapture } from './finished.ts'
import {
	type CaptureSource,
	CaptureError,
	ORIGIN,
	RESULT,
	Recording,
} from './recording.ts'

const roots: string[] = []
afterEach(async () => {
	for (const root of roots.splice(0))
		await rm(root, { recursive: true, force: true })
})

const surface = {
	windowId: 7,
	app: 'Chromium',
	bundleId: 'org.chromium.Chromium',
	title: 'Pricing',
	frame: [0, 30, 1600, 900],
	scale: 2,
	contentRect: [0, 0, 1600, 900],
}

/** Secondo.app's side, with the frame count that its own clock would give. */
class FakeApp {
	#listeners = new Map<string, (params: Record<string, unknown>) => void>()
	#gone = Promise.withResolvers<void>()
	readonly closed = this.#gone.promise
	filmedMs = 0
	#since = 0
	path = ''
	file: Partial<VideoFacts> = {}
	missed = 0

	on(event: string, listener: (params: Record<string, unknown>) => void) {
		this.#listeners.set(event, listener)
		return () => void this.#listeners.delete(event)
	}
	emit(event: string, params: Record<string, unknown>) {
		this.#listeners.get(event)?.(params)
	}
	die() {
		this.#gone.resolve()
	}

	async request<T>(op: string, params: Record<string, unknown> = {}) {
		return (await this.#answer(op, params)) as T
	}
	async #answer(op: string, params: Record<string, unknown>) {
		const now = hostMs()
		switch (op) {
			case 'capture.start':
				this.path = String(params.path)
				this.#since = now
				return {
					hostMs: now,
					videoMs: 0,
					width: 3200,
					height: 1800,
					fps: 60,
					surface,
				}
			case 'capture.pause':
				this.filmedMs += now - this.#since
				return { hostMs: now, videoMs: this.filmedMs }
			case 'capture.resume':
				this.#since = now
				return { hostMs: now, videoMs: this.filmedMs, surface }
			case 'capture.stop': {
				this.filmedMs += now - this.#since
				const frames = Math.ceil((this.filmedMs * 60) / 1000) + 1
				await writeFile(this.path, 'video')
				return {
					frames,
					missed: this.missed,
					fresh: frames,
					held: 0,
					file: {
						width: 3200,
						height: 1800,
						fps: 60,
						frames,
						maxDriftMs: 0,
						...this.file,
					},
				}
			}
		}
		throw new Error(op)
	}
}

class FakeSource implements CaptureSource {
	readonly windowId = 7
	pointer: { x: number; y: number } | undefined
	#listener: Parameters<CaptureSource['onInput']>[0] = () => {}
	onInput(listener: Parameters<CaptureSource['onInput']>[0]) {
		this.#listener = listener
		return () => {}
	}
	send(message: PointerMessage, at = hostMs()) {
		this.#listener({ at, message })
	}
	press(x: number, at = hostMs()) {
		this.send(
			{
				type: 'pointer_event',
				windowId: '7',
				events: [{ action: 'down', at, x, y: 0.5, clickCount: 1 }],
			},
			at,
		)
	}
}

async function film() {
	const root = await mkdtemp(join(tmpdir(), 'secondo-capture-'))
	roots.push(root)
	const app = new FakeApp()
	const source = new FakeSource()
	const origin = { session: 'prices', agent: 'codex' }
	const recording = await Recording.start(app, source, {
		root,
		origin,
		label: 'try',
	})
	// There from the first frame, whatever becomes of the session.
	expect(
		JSON.parse(await readFile(join(recording.dir, ORIGIN), 'utf8')),
	).toEqual({ ...origin, label: 'try' })
	return { app, source, recording }
}

const lines = async (dir: string) =>
	(await readFile(join(dir, 'events.jsonl'), 'utf8'))
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))

test('a pause takes its time out of the timeline and starts a new epoch', async () => {
	const { source, recording } = await film()
	const before = hostMs()
	source.press(0.2, before)
	await Bun.sleep(40)
	recording.mark('before')
	await recording.pause()
	source.press(0.3)
	await Bun.sleep(120)
	await recording.resume()
	const after = hostMs()
	source.press(0.4, after)
	await Bun.sleep(20)
	recording.stop()
	const { state, dir, manifest, error } = await recording.finished
	expect({ state, error }).toEqual({ state: 'ready', error: undefined })
	const events = await lines(dir)
	expect(
		events.map((e) => [e.epoch, e.kind, e.type ?? e.message?.type]),
	).toEqual([
		[0, 'keyframe', undefined],
		[0, 'live', 'pointer_event'],
		[0, 'director', 'mark'],
		[1, 'keyframe', undefined],
		[1, 'director', 'pause_gap'],
		[1, 'live', 'pointer_event'],
	])
	expect(events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5])
	expect(events[4].pausedDurationMs).toBeGreaterThan(100)
	// The video is shorter than the clock by exactly the pause.
	expect(after - before - (events[5].t - events[1].t)).toBeCloseTo(
		events[4].pausedDurationMs,
		3,
	)
	expect(events[5].itemTimes).toEqual([events[5].t])
	expect(manifest?.surface).toBe('window')
	expect(await readManifest(dir)).toEqual(manifest!)
})

test('input reported late takes the place of the time it was sent', async () => {
	const { source, recording } = await film()
	const sent = hostMs()
	await Bun.sleep(5)
	recording.mark('later')
	source.press(0.2, sent)
	recording.stop()
	const { dir, state } = await recording.finished
	expect(state).toBe('ready')
	expect((await lines(dir)).map((e) => e.kind)).toEqual([
		'keyframe',
		'live',
		'director',
	])
})

test('input outside the window is left out with a warning', async () => {
	const { source, recording } = await film()
	source.press(1.2)
	recording.stop()
	const { dir, warnings } = await recording.finished
	expect(warnings.map((w) => w.code)).toEqual(['INPUT_OFF_PICTURE'])
	expect(await lines(dir)).toHaveLength(1)
})

test.each([
	['frames the encoder never wrote', { frames: 3 }, 0],
	['frames off the grid', { maxDriftMs: 16.7 }, 0],
	['holes the encoder admits', {}, 2],
])('%s make the take fail, without a manifest', async (_, file, missed) => {
	const { app, recording } = await film()
	Object.assign(app, { file, missed })
	recording.stop()
	const { dir, state } = await recording.finished
	expect(state).toBe('failed')
	expect(await readdir(dir)).not.toContain('manifest.json')
	const result = JSON.parse(await readFile(join(dir, RESULT), 'utf8'))
	expect(result.state).toBe('failed')
	// What Secondo.app tells the person.
	expect(result.code).toBe(missed ? 'FRAMES_LOST' : 'CAPTURE_INVALID')
})

test('a film the person stopped is not told as a failure', async () => {
	const root = await mkdtemp(join(tmpdir(), 'secondo-capture-'))
	roots.push(root)
	const before = process.env.SECONDO_HOME
	process.env.SECONDO_HOME = root
	try {
		const dir = join(root, 'captures', 'cap_stopped')
		await mkdir(dir, { recursive: true })
		// As Host.swift writes it.
		await writeFile(
			join(dir, RESULT),
			'{"state":"failed","code":"STOPPED_BY_USER"}',
		)
		const error = await finishedCapture('cap_stopped').catch((e) => e)
		expect(error.code).toBe('STOPPED_BY_USER')
		expect(error.message).toContain('Ask before filming again')
	} finally {
		if (before === undefined) delete process.env.SECONDO_HOME
		else process.env.SECONDO_HOME = before
	}
})

test('a take that never began leaves nothing behind', async () => {
	const root = await mkdtemp(join(tmpdir(), 'secondo-capture-'))
	roots.push(root)
	const app = new FakeApp()
	app.request = async (_, params = {}) => {
		await writeFile(String(params.path), 'half')
		throw new CaptureError('CAPTURE_BUSY', 'busy')
	}
	await expect(
		Recording.start(app, new FakeSource(), {
			root,
			origin: { session: 'prices' },
		}),
	).rejects.toThrow('busy')
	expect(await readdir(root)).toEqual([])
})

test('Secondo.app going away fails the take', async () => {
	const { app, recording } = await film()
	app.die()
	expect((await recording.finished).error).toContain('Secondo.app')
	expect(() => recording.mark('x')).toThrow('failed')
})

test('a host time in a pause has no media time', () => {
	const segments = [
		{ hostMs: 1000, videoMs: 0, endHostMs: 1500 },
		{ hostMs: 9000, videoMs: 500 },
	]
	expect(mediaTime(segments, 900)).toBeUndefined()
	expect(mediaTime(segments, 1500)).toEqual({ epoch: 0, t: 500 })
	expect(mediaTime(segments, 5000)).toBeUndefined()
	expect(mediaTime(segments, 9100)).toEqual({ epoch: 1, t: 600 })
})

test('what falls in the half frame before a pause stays in its own stretch', () => {
	const mark = { kind: 'director', type: 'mark', name: 'm' } as const
	const segments = [
		{ hostMs: 1000, videoMs: 0, endHostMs: 1107 },
		{ hostMs: 5000, videoMs: 100 },
	]
	const events = layOut(
		[
			{ at: 1105, line: mark },
			{ at: 5000, line: mark },
		],
		segments,
		200,
	)
	expect(events.map(({ epoch, t }) => [epoch, t])).toEqual([
		[0, 100],
		[1, 100],
	])
})

test('the first item of an input is at the very time of its line', () => {
	// Host times this large lose the last digits when added to a small one.
	const segments = [
		{ hostMs: 114437333.833333, videoMs: 0, endHostMs: 114444451.968375 },
		{ hostMs: 114446700.123457, videoMs: 7116.666666666667 },
	]
	const facts = Array.from({ length: 200 }, (_, i): Fact => {
		const at = 114446700.123457 + i * 3.7
		return {
			at,
			line: {
				kind: 'live',
				message: {
					type: 'pointer_event',
					windowId: '7',
					events: [{ action: 'wheel', dx: 0, dy: 40, at, x: 0.5, y: 0.5 }],
				},
			},
		}
	})
	for (const event of layOut(facts, segments, 9_000))
		expect('itemTimes' in event && event.itemTimes).toEqual([event.t])
})

test('pause, resume and stop asked for at once happen in order', async () => {
	const { recording } = await film()
	const turns = [recording.pause(), recording.resume(), recording.resume()]
	expect(recording.state).toBe('recording')
	const [paused, resumed, again] = await Promise.allSettled(turns)
	expect([paused!.status, resumed!.status, again!.status]).toEqual([
		'fulfilled',
		'fulfilled',
		'rejected',
	])
	void recording.pause()
	recording.stop()
	const { state, error, dir } = await recording.finished
	expect({ state, error }).toEqual({ state: 'ready', error: undefined })
	const events = await lines(dir)
	expect(events.map((e) => [e.epoch, e.kind])).toEqual([
		[0, 'keyframe'],
		[1, 'keyframe'],
		[1, 'director'],
	])
	expect(events[2].pausedDurationMs).toBeLessThan(1000)
})

test('a pause Secondo.app refuses leaves the take filming', async () => {
	const { app, recording } = await film()
	const { request } = app
	app.request = () => Promise.reject(new Error('no'))
	await expect(recording.pause()).rejects.toThrow('no')
	await Bun.sleep(0)
	app.request = request
	expect(recording.state).toBe('recording')
	await recording.pause()
	recording.stop()
	expect((await recording.finished).state).toBe('ready')
})

test('a pointer outside the window is not in the opening, nor a move that ends there', async () => {
	const { source, recording } = await film()
	source.pointer = { x: 1.15, y: 0.5 }
	const curve = {
		from: { x: 0.5, y: 0.5 },
		c1: { x: 0.7, y: 0.5 },
		c2: { x: 0.9, y: 0.5 },
		to: { x: 1.15, y: 0.5 },
		durationMs: 10,
		skew: 0,
	} as const
	const at = hostMs()
	source.send({ type: 'pointer_motion', windowId: '7', id: 'm1', at, curve })
	source.send({
		type: 'pointer_motion_end',
		windowId: '7',
		id: 'm1',
		at,
		x: 0.6,
		y: 0.5,
		completed: false,
	})
	await recording.pause()
	await recording.resume()
	recording.stop()
	const { state, error, dir, warnings } = await recording.finished
	expect({ state, error }).toEqual({ state: 'ready', error: undefined })
	expect((await lines(dir)).map((e) => e.kind)).toEqual([
		'keyframe',
		'keyframe',
		'director',
	])
	expect(warnings.map((w) => w.code)).toEqual(['INPUT_OFF_PICTURE'])
})

test('a warning during a pause does not hide one in the film', async () => {
	const { app, recording } = await film()
	const front = () =>
		app.emit('capture.warning', {
			code: 'FRONT_CHANGED',
			hostMs: hostMs(),
			app: 'Finder',
		})
	await recording.pause()
	front()
	expect(recording.status().warnings).toHaveLength(0)
	await recording.resume()
	front()
	recording.stop()
	expect((await recording.finished).warnings).toHaveLength(1)
})

test('a name the bundle would refuse is refused at once', async () => {
	const { recording } = await film()
	expect(() => recording.mark('')).toThrow('1 to 200')
	expect(() => recording.mark('x'.repeat(201))).toThrow('1 to 200')
	recording.stop()
	await recording.finished
})

test('a take that broke off does not end the next one', async () => {
	const { app, recording } = await film()
	const asked: string[] = []
	const { request } = app
	app.request = async (op, params) => {
		asked.push(op)
		await Bun.sleep(20)
		return request.call(app, op, params) as never
	}
	void recording.pause()
	await Bun.sleep(5)
	recording.stop()
	app.emit('capture.failed', { code: 'WINDOW_CLOSED', message: 'closed' })
	expect(await recording.finished).toMatchObject({
		state: 'failed',
		code: 'WINDOW_CLOSED',
	})
	await Bun.sleep(60)
	expect(asked).toEqual(['capture.pause'])
	expect(recording.state).toBe('failed')
})
