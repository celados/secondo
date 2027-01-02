// Scripts call these: `app.click(…)`.
// fallow-ignore-file unused-class-member

import type { CaptureSource } from '../capture/recording.ts'
import type { AppLease } from './app.ts'
import type { Call } from './session.ts'

import { type Verb, doing } from './doing.ts'
import { DriverError } from './errors.ts'
import { Hand, type Pace } from './hand.ts'
import { type DriverClient, Native, type NativeTarget } from './native.ts'
import { Page, type PageTarget } from './page.ts'
import { type Opened, currentWindow } from './window.ts'

type Target = PageTarget | NativeTarget
type Button = 'left' | 'right' | 'middle'

/** What a page or cua-driver takes at most to finish one step. */
const SETTLE_MS = 2_000

const NATIVE = ['tab', 'tabGroup', 'control', 'x'] as const
const isNative = (target: Target): target is NativeTarget =>
	typeof target === 'object' && NATIVE.some((key) => key in target)

/**
 * What a script holds as `app`: one window, and one hand in it. A target says
 * which channel its input takes; the script does not choose.
 */
export class DrivenApp implements CaptureSource {
	readonly windowId: number
	readonly #hand: Hand
	readonly #page: Page | undefined
	readonly #native: Native
	#queue: Promise<unknown> = Promise.resolve()
	#working: Promise<void> = Promise.resolve()
	#gone = false
	#verb: Verb | undefined

	constructor(
		private readonly opened: Opened,
		private readonly lease: AppLease,
		driver: () => Promise<DriverClient>,
		private readonly call: Call,
		pace: Pace,
		filming: () => boolean,
	) {
		const { window, web } = opened
		this.windowId = window.windowId
		const [, , width, height] = window.frame
		this.#hand = new Hand(window.windowId, { width, height }, pace)
		this.#page = web && new Page(web.cdp, this.#hand, web.windowId)
		this.#native = new Native(
			driver,
			this.#hand,
			window,
			Boolean(web),
			filming,
			{ keystrokesOnly: opened.keystrokesOnly },
		)
		void opened.gone.then(() => (this.#gone = true))
		// A target given by ref or by css has its name only once it is found.
		this.#hand.onInput(({ message }) => {
			if (message.type === 'pointer_motion' && message.label && this.#verb)
				call.doing(this, doing(this.#verb, message.label))
		})
	}

	// For a recording.

	get pointer() {
		return this.#hand.pointer
	}

	onInput(listener: Parameters<CaptureSource['onInput']>[0]) {
		return this.#hand.onInput(listener)
	}

	// For scripts.

	/** Window size in points (the coordinate space used by `{ x, y }` targets). */
	get size() {
		return { width: this.#hand.size.width, height: this.#hand.size.height }
	}

	/** `human` moves, types and scrolls as a person does; `instant` is for setting up. */
	get pace() {
		return this.#hand.pace
	}

	set pace(pace: Pace) {
		if (pace !== 'human' && pace !== 'instant')
			throw new DriverError('INVALID_INPUT', '`pace` is "human" or "instant".')
		this.#hand.pace = pace
	}

	/**
	 * Whether the target's name can be told before it is found. A native field
	 * without a label is found by what it holds.
	 */
	#named(target?: Target) {
		if (typeof target !== 'object') return Boolean(this.#page)
		return !('control' in target)
	}

	/**
	 * One action at a time, also when the script forgot an `await`, and none
	 * outside a call.
	 */
	#act<T>(
		verb: Verb | undefined,
		target: Target | undefined,
		action: (signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		const signal = this.call.signal()
		let lingering: Promise<void> | undefined
		const next = this.#queue.then(async () => {
			signal.throwIfAborted()
			const now = this.#gone
				? undefined
				: await currentWindow(this.lease, this.opened.window)
			if (!now)
				throw new DriverError(
					'WINDOW_CLOSED',
					'This window is gone; open another with secondo.open().',
				)
			const [, , width, height] = now.frame
			this.#hand.size = { width, height }
			signal.throwIfAborted()
			this.#verb = verb
			if (verb)
				this.call.doing(
					this,
					doing(verb, this.#named(target) ? target : undefined),
				)
			// An app that stopped answering must not hold a cancelled call.
			const aborted = Promise.withResolvers<never>()
			const abort = () => aborted.reject(signal.reason)
			signal.addEventListener('abort', abort, { once: true })
			const work = action(signal)
			this.#working = work.then(
				() => {},
				() => {},
			)
			try {
				return await Promise.race([work, aborted.promise])
			} catch (error) {
				// The next one waits for what a cancelled one is still letting go of.
				if (signal.aborted) lingering = this.settled()
				throw error
			} finally {
				signal.removeEventListener('abort', abort)
			}
		})
		this.#queue = next.then(
			() => {},
			() => lingering,
		)
		return this.call.track(next)
	}

	/** Runs `work` between two actions, as filming must begin. */
	between<T>(work: () => Promise<T>) {
		const next = this.#queue.then(work)
		this.#queue = next.catch(() => {})
		return next
	}

	/** Until the input under way has landed; an app that hangs is not waited for. */
	async settled() {
		await Promise.race([this.#working, Bun.sleep(SETTLE_MS)])
	}

	#web(what: string) {
		if (this.#page) return this.#page
		throw new DriverError(
			'NOT_A_BROWSER',
			`${what} is for web pages; this is a native app.`,
		)
	}

	click(
		target: Target,
		options: { count?: number; button?: Button } = {},
	): Promise<void> {
		return this.#act('click', target, (signal) => {
			if (isNative(target)) return this.#native.click(target, options, signal)
			if (this.#page) return this.#page.click(target, options, signal)
			if (typeof target === 'string')
				return this.#native.click({ control: target }, options, signal)
			throw new DriverError(
				'INVALID_TARGET',
				'In a native app a target is a name, { control, role } or { x, y }.',
			)
		})
	}

	hover(target: PageTarget) {
		return this.#act('hover', target, (signal) =>
			this.#web('hover').hover(target, signal),
		)
	}

	drag(from: PageTarget, to: PageTarget) {
		return this.#act('drag', from, (signal) =>
			this.#web('drag').drag(from, to, signal),
		)
	}

	/** Types where the caret is. */
	type(text: string, options: { enter?: boolean } = {}) {
		return this.#act('type', undefined, (signal) =>
			(this.#page ?? this.#native).type(text, options, signal),
		)
	}

	press(key: string) {
		return this.#act('press', undefined, (signal) =>
			(this.#page ?? this.#native).press(key, signal),
		)
	}

	/** Replaces what a field holds. */
	fill(target: PageTarget, text: string) {
		return this.#act('fill', target, (signal) =>
			this.#web('fill').fill(target, text, signal),
		)
	}

	select(target: PageTarget, option: string) {
		return this.#act('select', target, (signal) =>
			this.#web('select').select(target, option, signal),
		)
	}

	scroll(by: { dx?: number; dy?: number }, target?: PageTarget) {
		return this.#act('scroll', target, (signal) => {
			if (this.#page) return this.#page.scroll(by, target, signal)
			if (target) this.#web('scroll with a target')
			return this.#native.scroll(by, signal)
		})
	}

	waitFor(target: Target, options: { timeout?: number } = {}): Promise<void> {
		const { timeout = 30_000 } = options
		// What it waits for may be what it has typed.
		return this.#act('wait', undefined, (signal) => {
			if (isNative(target)) return this.#native.waitFor(target, signal, timeout)
			if (!this.#page && typeof target === 'string')
				return this.#native.waitFor({ control: target }, signal, timeout)
			return this.#web('waitFor').waitFor(target, signal, timeout)
		})
	}

	/** For the session: the window looks in use from its first picture on. */
	activate() {
		return this.#act(undefined, undefined, (signal) =>
			this.#native.activate(signal),
		)
	}

	evaluate(script: string | ((arg: unknown) => unknown), arg?: unknown) {
		return this.#act('look', undefined, (signal) =>
			this.#web('evaluate').evaluate(script, arg, signal),
		)
	}

	goto(url: string) {
		return this.#act('open', undefined, (signal) =>
			this.#web('goto').goto(this.call.url(url), signal),
		)
	}

	dialog(answer: { accept: boolean; text?: string }) {
		return this.#act('answer', undefined, () =>
			this.#web('dialog').dialog(answer),
		)
	}

	/** What can be acted on now, as text: the page, or the window's own controls. */
	snapshot(options: { of?: 'page' | 'window' } = {}) {
		return this.#act('look', undefined, () =>
			this.#page && options.of !== 'window'
				? this.#page.snapshot()
				: this.#native.snapshot(),
		)
	}

	/** A picture of the whole window; its path is printed for the agent to read. */
	screenshot() {
		return this.#act('look', undefined, async () => {
			const path = await this.call.shot()
			// Not cua-driver's: a covered window's picture there may be an old one.
			await this.lease.request('window.picture', {
				windowId: this.windowId,
				path,
				maxSide: 1_600,
			})
			this.call.print(`image: ${path}`)
			return path
		})
	}

	close() {
		this.call.signal().throwIfAborted()
		return this.end()
	}

	/** For the session, which closes its windows outside any call. */
	end() {
		return this.opened.close()
	}

	/** For the session: a person has closed the window. */
	lost() {
		this.#gone = true
		this.opened.lost()
	}

	/** What `console.log(app)` shows. */
	[Symbol.for('nodejs.util.inspect.custom')]() {
		const { app, windowId } = this.opened.window
		return `App { ${app}, window ${windowId}, pace: '${this.pace}' }`
	}
}
