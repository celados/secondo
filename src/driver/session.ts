import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as v from 'valibot'

import type { Caller } from '../caller.ts'
import type { Doing } from './doing.ts'
import type { CaptureAction, SessionReply, SessionRequest } from './sessions.ts'

import { resolveCaller } from '../caller.ts'
import { Recording } from '../capture/recording.ts'
import { capturesDir, home, profilesDir, shotsDir } from '../wire.ts'
import { AppLease, appPath } from './app.ts'
import { chromium } from './chromium.ts'
import { DrivenApp } from './driven.ts'
import { DriverError } from './errors.ts'
import { hostMs, until } from './host-clock.ts'
import { DriverClient } from './native.ts'
import { Repl, errorText } from './repl.ts'
import { LOST, stopped } from './sessions.ts'
import { type Opened, openApp, openBrowser, placeOn } from './window.ts'

/** What an action needs to know about the call it runs in. */
export type Call = {
	/** Aborts when the call is cancelled, and stays aborted once it is over. */
	signal(): AbortSignal
	/** The call does not end before `task` does. */
	track<T>(task: Promise<T>): Promise<T>
	url(input: string): string
	shot(): Promise<string>
	print(text: string): void
	/** The person sees it in the menu bar. */
	doing(app: DrivenApp, what: Doing): void
}

const Size = v.strictObject({
	width: v.pipe(v.number(), v.integer(), v.minValue(300)),
	height: v.pipe(v.number(), v.integer(), v.minValue(200)),
})
const Common = {
	size: v.optional(Size),
	display: v.optional(v.picklist(['main', 'virtual']), 'main'),
	pace: v.optional(v.picklist(['human', 'instant']), 'human'),
}
const Open = v.union([
	v.strictObject({
		browser: v.strictObject({
			urls: v.pipe(v.array(v.string()), v.minLength(1)),
			extensions: v.optional(v.array(v.string()), []),
		}),
		...Common,
	}),
	v.strictObject({ app: v.string(), file: v.optional(v.string()), ...Common }),
])
const OPEN_SHAPE =
	'secondo.open({ browser: { urls, extensions? } } or { app, file? }, size?, display?: "main" | "virtual", pace?: "human" | "instant")'
const DEFAULT_SIZE = { width: 1600, height: 900 }
/** How long after a call its windows are still kept drawing. */
const REST_MS = 10_000
/** How often the pointer's place is told. */
const POINT_MS = 66

/**
 * A session's own process: its JavaScript, its windows, its connection
 * to Secondo.app and its recording. Ending the process ends them all, because each
 * hangs on a pipe or a socket this process holds.
 */
class DriverSession implements Call {
	#lease: Promise<AppLease> | undefined
	#driver: Promise<DriverClient> | undefined
	#apps: DrivenApp[] = []
	/** Windows on their way. */
	#opening = 0
	#caller: Caller = { cwd: home() }
	/** The window worked in last, and what is being done; nothing between scripts. */
	#current: DrivenApp | undefined
	#doing: Partial<Doing> | undefined
	/**
	 * Who has the windows. The session alone decides: Secondo.app passes on what the
	 * person asks, shows them the window, and shows what is reported here.
	 */
	#control: 'agent' | 'taking' | 'user' = 'agent'
	#returning = false
	/** Settles when the agent has them again, or this session is over. */
	#back = Promise.withResolvers<void>()
	/** The window they have, or had last. */
	#theirs: DrivenApp | undefined
	/** A film that cannot go on: its window could not be put back to the point. */
	#stuck: Recording | undefined
	#starting = false
	/** A film that is starting or going on: a person who takes over comes after it. */
	#rolling: Promise<unknown> = Promise.resolve()
	#pointed: { x: number; y: number } | undefined
	#recording: Recording | undefined
	#filmed: DrivenApp | undefined
	/** The call a piece of script belongs to, also after a wait that outlived it. */
	readonly #calls = new AsyncLocalStorage<{
		signal: AbortSignal
		/** What the script started and may not have awaited. */
		running: Set<Promise<void>>
	}>()
	#over = new AbortController()
	#shots = 0
	#resting: ReturnType<typeof setTimeout> | undefined
	/** Why this session can go no further. */
	#dead: DriverError | undefined
	readonly #repl: Repl

	constructor(private readonly name: string) {
		this.#repl = new Repl({
			sleep: (ms: number) => until(hostMs() + ms, this.signal()),
			secondo: { open: (options: unknown) => this.track(this.#open(options)) },
			capture: {
				start: (options?: object) =>
					this.track(this.#asked().start(options, this.signal())),
				mark: (name: string, note?: string) =>
					this.#asked().recording.mark(name, note),
				pause: () => this.track(this.#asked().recording.pause()),
				resume: () => this.track(this.#asked().resume(this.signal())),
				stop: () => this.#asked().stop(),
				wait: (id?: string) => this.track(this.wait(id)),
				status: () => this.status().capture,
			},
		})
	}

	// MARK: Call

	signal() {
		return this.#calls.getStore()?.signal ?? AbortSignal.abort(NOT_RUNNING)
	}

	/** Refuses a script whose call is over. */
	#asked() {
		this.signal().throwIfAborted()
		return this
	}

	track<T>(task: Promise<T>) {
		const running = this.#calls.getStore()?.running
		const settled = task.then(
			() => {},
			() => {},
		)
		running?.add(settled)
		void settled.then(() => running?.delete(settled))
		return task
	}

	url(input: string) {
		// A URL, or a file as the caller's shell would name it.
		return URL.canParse(input) ? input : pathToFileURL(this.#file(input)).href
	}

	#file(path: string) {
		const full = resolve(this.#caller.cwd, path)
		if (!existsSync(full))
			throw new DriverError('FILE_NOT_FOUND', `${full} does not exist.`)
		return full
	}

	async shot() {
		const dir = join(shotsDir(), this.name)
		await mkdir(dir, { recursive: true })
		return join(dir, `${process.pid}-${++this.#shots}.png`)
	}

	print(text: string) {
		this.#repl.print(text)
	}

	doing(app: DrivenApp, what: Doing) {
		this.#current = app
		this.#doing = what
		this.#report()
	}

	#agent() {
		const { harness, t3 } = this.#caller
		return {
			...(harness && { agent: harness.id }),
			...(t3?.title && { thread: t3.title }),
		}
	}

	/** Everything the menu bar shows of this session; it guesses nothing itself. */
	#report() {
		const app = this.#current
		if (!app || !this.#apps.includes(app)) return
		void this.#lease
			?.then((lease) =>
				lease.request('session.report', {
					name: this.name,
					windowId: app.windowId,
					...this.#agent(),
					...(this.#doing && { doing: this.#doing }),
					...(this.#control !== 'agent' && { control: this.#control }),
				}),
			)
			.catch(() => {})
	}

	/** The person takes over: whatever runs is broken off, the film pauses. */
	async #take() {
		const app = this.#current
		if (!app || this.#dead || this.#control !== 'agent') return
		this.#control = 'taking'
		this.#theirs = app
		this.#back = Promise.withResolvers()
		process.send!({ held: true })
		this.#over.abort(this.#taken())
		this.#report()
		try {
			// A press under way still lands, with its release; nothing else is waited for.
			await app.settled()
			await this.#rolling
			if (this.#recording?.state === 'recording')
				await this.#recording.pause('user')
			const lease = await this.#connect()
			await lease.request('control.show', { windowId: app.windowId })
		} catch {
			// Secondo.app has told the person; it stays the agent's.
			return this.#handBack()
		}
		if (this.#control !== 'taking') return
		this.#control = 'user'
		this.#report()
	}

	/** The person gives it back, and the window goes where it was. */
	async #return() {
		if (this.#control !== 'user' || this.#returning) return
		this.#returning = true
		const lease = await this.#lease
		const put = await lease
			?.request<{ exact: boolean }>('control.restore')
			.catch(() => undefined)
		// Theirs no longer, wherever it is: to hold on to it would help nobody.
		if (!put?.exact && this.#theirs === this.#filmed)
			this.#stuck = this.#recording
		this.#returning = false
		this.#handBack()
	}

	#handBack() {
		if (this.#control === 'agent') return
		this.#control = 'agent'
		process.send!({ held: false })
		this.#report()
		this.#back.resolve()
	}

	#taken() {
		return new DriverError(
			'USER_HAS_CONTROL',
			`The user has taken over this window${this.#recording?.active ? '; the recording is paused' : ''}. Run \`secondo wait --session ${this.name}\`: it returns when they hand it back. Then look again before going on, and resume the recording yourself.`,
		)
	}

	async waitForControl() {
		const had = this.#control !== 'agent'
		if (had) await this.#back.promise
		this.alive()
		return {
			control: 'agent',
			windows: this.#apps.length,
			note: this.#handedBack(had),
		}
	}

	#handedBack(had: boolean) {
		if (had && !this.#apps.length)
			return 'The user closed the window. Ask them before opening another.'
		// Also for one who asks after the fact.
		const moved =
			this.#recording?.active && this.#stuck === this.#recording
				? ' The window could not be put back exactly where it was, so this recording cannot go on: capture.stop() keeps what there is.'
				: ''
		return had
			? `The user handed it back. The page may have changed: take a new snapshot before going on.${moved}`
			: `The user does not have it; go on.${moved}`
	}

	/** Nothing goes on after this; whoever waits for the person hears why. */
	#end(why: DriverError) {
		this.#dead = why
		this.#over.abort(why)
	}

	/** For the small picture of the window; the real pointer is the person's. */
	#point() {
		const pointer = this.#current?.pointer
		if (!pointer || pointer === this.#pointed) return
		const { x, y } = pointer
		if (x === this.#pointed?.x && y === this.#pointed.y) return
		this.#pointed = pointer
		void this.#lease
			?.then((lease) => lease.request('session.pointer', { x, y }))
			.catch(() => {})
	}

	/** Ends the session for the person: what was filmed is finished first. */
	async #stop() {
		if (this.#dead) return
		this.#end(stopped())
		if (this.#recording?.active) this.#recording.stop('user')
		process.send!({ stopped: true })
		this.#back.resolve()
		await this.close()
		process.exit(0)
	}

	// MARK: Secondo.app

	#connect() {
		this.#lease ??= (async () => {
			const lease = await AppLease.open(this.signal())
			void lease.closed.then(() => {
				// It held nothing of ours; the next window connects anew.
				if (!this.#apps.length && !this.#opening && !this.#recording?.active) {
					void this.#driver?.then((driver) => driver.close()).catch(() => {})
					this.#lease = this.#driver = undefined
					return
				}
				this.#end(
					new DriverError(
						LOST,
						'Secondo.app went away, and with it this session’s windows and any recording it was making. The next call starts a new session.',
					),
				)
				for (const app of this.#apps.splice(0)) void app.end()
				// There is nothing left for them to have; kept as theirs, it would never be idle.
				this.#handBack()
			})
			lease.on('capture.stopRequested', () => {
				if (this.#recording?.active) this.#recording.stop('user')
			})
			lease.on('control.takeRequested', ({ before }) => {
				// A script that kept this process busy: they have been told, and gone on.
				if (hostMs() < Number(before)) void this.#take()
			})
			lease.on('control.returnRequested', () => void this.#return())
			lease.on('session.stopRequested', () => {
				// Without this answer Secondo.app ends the process.
				void lease.request('session.stopping').catch(() => {})
				void this.#stop()
			})
			lease.on('window.closed', ({ windowId }) => {
				const app = this.#apps.find((app) => app.windowId === windowId)
				if (!app) return
				if (app === this.#filmed && this.#recording?.active)
					this.#recording.stop('user')
				this.#forget(app)
				app.lost()
			})
			lease.on('driver.exited', () => {
				// The next input starts it again; whether the last one arrived is unknown.
				void this.#driver?.then((driver) => driver.close()).catch(() => {})
				this.#driver = undefined
				if (this.#recording?.state === 'recording')
					void this.#recording.pause('exec_aborted').catch(() => {})
			})
			return lease
		})()
		this.#lease.catch(() => (this.#lease = undefined))
		return this.#lease
	}

	#driverClient = () => {
		this.#driver ??= (async () => {
			const lease = await this.#connect()
			return DriverClient.connect(
				lease,
				join(appPath()!, 'Contents/Helpers/cua-driver'),
			)
		})()
		this.#driver.catch(() => (this.#driver = undefined))
		return this.#driver
	}

	async #open(input: unknown) {
		this.#opening++
		try {
			return await this.#openWindow(input)
		} finally {
			this.#opening--
			this.#unused()
		}
	}

	/** Without a window, Secondo.app may restart: for an update, or a new permission. */
	#unused() {
		if (this.#apps.length || this.#opening) return
		// Until its film is finished, it is still at it.
		if (this.#recording?.active || this.#recording?.state === 'finalizing')
			return void this.#recording.finished.then(() => this.#unused())
		void this.#lease
			?.then((lease) => lease.request('session.end'))
			.catch(() => {})
	}

	async #openWindow(input: unknown) {
		const parsed = v.safeParse(Open, input)
		if (!parsed.success)
			throw new DriverError(
				'INVALID_INPUT',
				`${parsed.issues.map((issue) => `${v.getDotPath(issue) ?? 'options'}: ${issue.message}`).join('; ')}. It is ${OPEN_SHAPE}.`,
			)
		const options = parsed.output
		const signal = this.signal()
		signal.throwIfAborted()
		const size =
			options.size ?? ('browser' in options ? DEFAULT_SIZE : undefined)
		// Checked before the screen flashes for a display.
		const web =
			'browser' in options
				? {
						urls: options.browser.urls.map((url) => this.url(url)),
						extensions: options.browser.extensions.map((path) =>
							this.#file(path),
						),
					}
				: undefined
		const file =
			'file' in options && options.file ? this.#file(options.file) : undefined
		const lease = await this.#connect()
		await lease.request('session.begin')
		signal.throwIfAborted()
		// Before the display, which would stand there empty for as long as it takes.
		const executable =
			web && (await chromium(signal, (text) => this.print(text)))
		const position = await placeOn(
			lease,
			options.display,
			size ?? { width: 0, height: 0 },
		)
		signal.throwIfAborted()
		const opened = web
			? await openBrowser(
					lease,
					{
						...web,
						size: size!,
						position,
						profiles: profilesDir(),
						executable: executable!,
					},
					signal,
				)
			: await openApp(
					lease,
					await this.#driverClient(),
					{ app: (options as { app: string }).app, file, size, position },
					signal,
				)
		if (signal.aborted) {
			await opened.close()
			throw signal.reason
		}
		const app: DrivenApp = new DrivenApp(
			this.#listed(opened, () => app),
			lease,
			this.#driverClient,
			this,
			options.pace,
			() => this.#recording?.state === 'recording',
		)
		this.#apps.push(app)
		this.#current = app
		this.#report()
		await this.#wake(app).catch(async (error: unknown) => {
			// Only a missing permission: a window half off its display works without.
			if ((error as { code?: string }).code !== 'PERMISSION_MISSING') return
			await app.end()
			throw error
		})
		// Looks only: a window that stays grey can still be worked in.
		await app.activate().catch(() => signal.throwIfAborted())
		return app
	}

	/** Covered, the window would stand still; Secondo.app keeps it drawing during calls. */
	async #wake({ windowId }: DrivenApp) {
		await (await this.#lease)?.request('window.awake', { windowId })
	}

	async #rest({ windowId }: DrivenApp) {
		await (await this.#lease)?.request('window.rest', { windowId })
	}

	/** A window that is closed is no longer the one to film. */
	#listed(opened: Opened, app: () => DrivenApp): Opened {
		void opened.gone.then(() => this.#forget(app()))
		return {
			...opened,
			close: async () => {
				this.#forget(app())
				if (this.#filmed === app()) await this.#recording?.finished
				await opened.close()
			},
		}
	}

	#forget(app: DrivenApp) {
		if (!this.#apps.includes(app)) return
		this.#apps = this.#apps.filter((other) => other !== app)
		// What its app shows from now on is not for this film.
		if (this.#filmed === app && this.#recording?.active) this.#recording.stop()
		void this.#rest(app).catch(() => {})
		// The one they had is closed, by them: there is nothing to hand back.
		if (this.#current === app) {
			this.#current = this.#apps.at(-1)
			this.#handBack()
		}
		this.#report()
		this.#unused()
	}

	// MARK: capture

	get recording() {
		if (!this.#recording)
			throw new DriverError(
				'NO_CAPTURE',
				'Nothing is being filmed; start with capture.start().',
			)
		return this.#recording
	}

	async start(
		options: { label?: string; fps?: number; app?: DrivenApp } = {},
		signal?: AbortSignal,
	) {
		if (this.#recording?.active || this.#starting)
			throw new DriverError(
				'CAPTURE_BUSY',
				`This session is already filming ${this.#recording?.active ? this.#recording.id : 'another window'}.`,
			)
		const { label, fps, app = this.#apps.at(-1) } = options
		if (!app)
			throw new DriverError(
				'NO_WINDOW',
				'There is no window to film; open one with secondo.open() first.',
			)
		if (fps !== undefined && fps !== 30 && fps !== 60)
			throw new DriverError('INVALID_INPUT', '`fps` is 30 or 60.')
		this.#starting = true
		try {
			return await this.#film(app, label, fps, signal)
		} finally {
			this.#starting = false
		}
	}

	async #film(
		app: DrivenApp,
		label: string | undefined,
		fps: 30 | 60 | undefined,
		signal: AbortSignal | undefined,
	) {
		// One that is still being written has the files, and the Mac, to itself.
		await this.#recording?.finished
		const lease = await this.#connect()
		return this.#roll(app, async () => {
			signal?.throwIfAborted()
			// An app that was open before keeps its window; it is not ours any more.
			if (!this.#apps.includes(app))
				throw new DriverError(
					'NO_WINDOW',
					'That window is closed; open one with secondo.open() first.',
				)
			const recording = await Recording.start(lease, app, {
				root: capturesDir(),
				origin: { session: this.name, ...this.#agent() },
				label,
				fps,
			})
			this.#recording = recording
			this.#filmed = app
			// Nobody was told of it, so nobody would end it; or its window went meanwhile.
			if (signal?.aborted || !this.#apps.includes(app)) recording.stop()
			return { id: recording.id, dir: recording.dir }
		})
	}

	/** Between two actions, and never while the person has the window. */
	#roll<T>(app: DrivenApp, work: () => Promise<T>) {
		return app.between(() => {
			this.free()
			const rolling = work()
			this.#rolling = rolling.catch(() => {})
			return rolling
		})
	}

	resume(signal?: AbortSignal) {
		const { recording } = this
		return this.#roll(this.#filmed!, async () => {
			signal?.throwIfAborted()
			await recording.resume()
		})
	}

	stop() {
		this.recording.stop()
		return { id: this.recording.id, state: this.recording.state }
	}

	async wait(id?: string) {
		if (id !== undefined && id !== this.recording.id)
			throw new DriverError(
				'NO_CAPTURE',
				`This session filmed ${this.recording.id}, not ${id}; ask with \`secondo capture.wait --id ${id}\`.`,
			)
		if (this.recording.active)
			throw new DriverError(
				'CAPTURE_STATE',
				'It is still filming; call capture.stop() first.',
			)
		const { manifest, dir, warnings, error } = await this.recording.finished
		if (!manifest) throw new DriverError('CAPTURE_FAILED', error ?? 'unknown')
		return { ...manifest, dir, warnings }
	}

	status() {
		return {
			windows: this.#apps.length,
			...(this.#control !== 'agent' && { control: 'user' }),
			capture: this.#recording?.status() ?? null,
		}
	}

	// MARK: requests

	/** Throws once this session can go no further. */
	alive() {
		if (this.#dead) throw this.#dead
	}

	/** Throws while the person has the windows. */
	free() {
		this.alive()
		if (this.#control !== 'agent') throw this.#taken()
	}

	async exec(code: string, caller: Caller, cancel: AbortSignal) {
		// The thread may have a new title by now.
		this.#caller = resolveCaller(caller)
		this.#doing = {}
		this.#report()
		const over = new AbortController()
		this.#over = over
		cancel.addEventListener('abort', () => over.abort(cancel.reason), {
			once: true,
		})
		const running = new Set<Promise<void>>()
		let failure: unknown
		clearTimeout(this.#resting)
		const pointing = setInterval(() => this.#point(), POINT_MS)
		try {
			const cancelled = Promise.withResolvers<never>()
			over.signal.addEventListener('abort', () =>
				cancelled.reject(over.signal.reason),
			)
			cancelled.promise.catch(() => {})
			await Promise.race([
				(async () => {
					await Promise.allSettled(this.#apps.map((app) => this.#wake(app)))
					over.signal.throwIfAborted()
					await this.#calls.run({ signal: over.signal, running }, () =>
						this.#repl.run(code),
					)
					if (!running.size) return
					this.print(
						`Note: ${running.size} actions had no \`await\`; the call waited for them.`,
					)
					while (running.size) await Promise.all(running)
				})(),
				cancelled.promise,
			])
		} catch (error) {
			failure = error ?? new Error('The script threw nothing.')
		} finally {
			over.abort(NOT_RUNNING)
			clearInterval(pointing)
			this.#point()
			this.#doing = undefined
			this.#report()
			// Not at once: the next call is often seconds away.
			this.#resting = setTimeout(() => {
				for (const app of this.#apps) void this.#rest(app).catch(() => {})
			}, REST_MS)
		}
		const recording = this.#recording
		const paused = () =>
			`The recording ${recording!.id} is paused: go on with capture.resume(), or end it with capture.stop().`
		if (failure === undefined) {
			// Not by a script, which would know: cua-driver went away between calls.
			const { state, paused: why } = recording?.status() ?? {}
			if (state === 'paused' && why === 'exec_aborted') this.print(paused())
			return { isError: false, text: this.#repl.take() }
		}
		// The script that would have gone on is gone; the film must not wait for it.
		if (recording?.active && this.#control === 'agent') {
			// A press under way still belongs in the film, with its release.
			await this.#filmed?.settled()
			await recording.pause('exec_aborted').catch(() => {})
		}
		const note = recording?.state === 'paused' ? `\n${paused()}` : ''
		// The one answer after which there is no next.
		if (this.#dead) throw this.#dead
		const printed = this.#repl.take()
		if (this.#control !== 'agent') {
			const taken = this.#taken()
			throw printed
				? new DriverError(
						taken.code,
						`${taken.message}\n\nPrinted until then:\n${printed}`,
					)
				: taken
		}
		return {
			isError: true,
			text: `${printed && `${printed}\n`}${errorText(failure)}${note}`,
		}
	}

	async close() {
		this.#over.abort(NOT_RUNNING)
		if (this.#recording?.active) this.#recording.stop()
		// Filmed material is worth a moment; the daemon ends a process that takes too long.
		if (this.#recording) await this.#recording.finished
		await Promise.all(this.#apps.splice(0).map((app) => app.end()))
		await (await this.#driver?.catch(() => undefined))?.close()
		;(await this.#lease?.catch(() => undefined))?.close()
	}
}

const NOT_RUNNING = new DriverError(
	'NOT_RUNNING',
	'Input only goes out while the call that started it runs.',
)

/** `secondo @session <name>`: serves the daemon that started it, and ends with it. */
export function serveSession(name: string) {
	const session = new DriverSession(name)
	const running = new Map<number, AbortController>()
	// A script's stray promise must not take the session down.
	process.on('unhandledRejection', (error) =>
		session.print(`Not awaited: ${errorText(error)}`),
	)
	const reply = (message: SessionReply) => process.send!(message)

	async function capture(work: CaptureAction) {
		switch (work.action) {
			case 'start':
				return session.start(work.options)
			case 'mark':
				return session.recording.mark(work.name, work.note)
			case 'pause':
				await session.recording.pause()
				return session.recording.status()
			case 'resume':
				await session.resume()
				return session.recording.status()
			case 'stop':
				return session.stop()
			case 'wait':
				return session.wait(work.capture)
		}
	}

	async function handle(request: SessionRequest, signal: AbortSignal) {
		switch (request.op) {
			case 'exec':
				session.free()
				return session.exec(request.code, request.caller, signal)
			case 'capture':
				// One asked for by id may be another session's: that is not news of this one.
				if (request.action === 'start' || request.action === 'resume')
					session.free()
				else if (request.action !== 'wait' || !request.capture) session.alive()
				return capture(request)
			case 'wait':
				session.alive()
				return session.waitForControl()
			case 'status':
				return session.status()
			case 'close':
				await session.close()
				return {}
		}
	}

	async function serve(request: SessionRequest) {
		const abort = new AbortController()
		running.set(request.id, abort)
		try {
			const result = await handle(request, abort.signal)
			reply({ id: request.id, ok: true, result })
		} catch (error) {
			const { code, message } = error as { code?: string; message: string }
			reply({
				id: request.id,
				ok: false,
				error: { code: code ?? 'FAILED', message },
			})
		} finally {
			running.delete(request.id)
		}
		if (request.op === 'close') process.exit(0)
	}

	type Cancel = { cancel: number; timedOut: boolean }
	process.on('message', (message: SessionRequest | Cancel) => {
		if ('cancel' in message)
			running
				.get(message.cancel)
				?.abort(
					message.timedOut
						? new DriverError(
								'TIMED_OUT',
								'The script took longer than its `--timeout_ms` and was stopped.',
							)
						: new DriverError('CANCELLED', 'The call was cancelled.'),
				)
		else void serve(message)
	})
	// The daemon is gone: everything here goes too.
	process.on('disconnect', () => process.exit(0))
	return new Promise<never>(() => {})
}
