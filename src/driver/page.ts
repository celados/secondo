import type { Cdp } from './cdp.ts'
import type { Hand } from './hand.ts'

import { MAX_COUNT } from '../capture/format.ts'
import { type PageNode, describeNode, nameOf, readPage } from './ax.ts'
import { DriverError, notOne, pick } from './errors.ts'
import { hostMs, until } from './host-clock.ts'
import { charKey, parseChord } from './keys.ts'
import {
	type Box,
	type Point,
	keyHoldMs,
	planScroll,
	planTyping,
} from './plan.ts'
import { FIND_MS, eventually } from './wait.ts'

export type PageTarget =
	| string
	| { ref: number }
	| { role: string; name?: string }
	| { css: string }
	/** A place inside an element, by fractions of its box: for a canvas or a remote picture. */
	| { in: PageTarget; at: Point }

type Tab = { targetId: string; title: string; url: string }
type Button = 'left' | 'right' | 'middle'
type Found = {
	id: number
	/** How an error calls it. */
	label: string
	/** Its accessible name, what a film may show; empty when it has none. */
	name: string
	at?: Point
}

const INTERACTIVE = new Set([
	'button',
	'link',
	'textbox',
	'searchbox',
	'combobox',
	'checkbox',
	'radio',
	'switch',
	'tab',
	'option',
	'slider',
	'spinbutton',
	'treeitem',
	'menuitem',
	'menuitemcheckbox',
	'menuitemradio',
	'DisclosureTriangle',
])

/**
 * What the hand aims at, in the window. A place inside an element is a point:
 * the element around it, a whole remote screen, says nothing of where to look.
 */
const filmed = (found: Found, box: Box, view: { top: number }) =>
	found.at ? undefined : { ...box, y: box.y + view.top }

/**
 * The web content of an isolated browser's window, over the DevTools protocol:
 * it scrolls, hovers and clicks at full rate while the window is covered and
 * another app is in front, which system input cannot.
 */
export class Page {
	#sessions = new Map<string, Promise<string>>()
	#attached = new Set<string>()
	/** Set while the page waits on `alert`, `confirm` or `prompt`. */
	#dialog: { sessionId: string; message: string; type: string } | undefined
	#dialogOpened = Promise.withResolvers<void>()

	constructor(
		private readonly cdp: Cdp,
		private readonly hand: Hand,
		/** The page's window in DevTools terms: tabs of others are not in the picture. */
		private readonly windowId: number,
		/** How long a target may take to show up. */
		private readonly findMs = FIND_MS,
	) {
		cdp.on('Page.javascriptDialogOpening', (params, sessionId) => {
			if (!sessionId || !this.#attached.has(sessionId)) return
			this.#dialog = {
				sessionId,
				message: String(params.message),
				type: String(params.type),
			}
			this.#dialogOpened.resolve()
		})
		cdp.on('Page.javascriptDialogClosed', (_, sessionId) => {
			if (sessionId !== this.#dialog?.sessionId) return
			this.#dialog = undefined
			this.#dialogOpened = Promise.withResolvers()
		})
		cdp.on('Target.detachedFromTarget', ({ targetId }) => {
			this.#sessions.delete(String(targetId))
		})
	}

	// MARK: tabs

	/** The window's tabs. */
	async tabs(): Promise<Tab[]> {
		const { targetInfos } = await this.cdp.send<{
			targetInfos: (Tab & { type: string })[]
		}>('Target.getTargets')
		const own = await Promise.all(
			targetInfos
				.filter(({ type }) => type === 'page')
				.map(async (tab) => {
					const window = await this.cdp
						.send<{ windowId: number }>('Browser.getWindowForTarget', {
							targetId: tab.targetId,
						})
						.catch(() => undefined)
					return window?.windowId === this.windowId ? tab : undefined
				}),
		)
		return own.filter((tab) => tab !== undefined)
	}

	#session(targetId: string) {
		const known = this.#sessions.get(targetId)
		if (known) return known
		const attached = (async () => {
			const { sessionId } = await this.cdp.send<{ sessionId: string }>(
				'Target.attachToTarget',
				{ targetId, flatten: true },
			)
			this.#attached.add(sessionId)
			await this.cdp.send('Page.enable', {}, sessionId)
			return sessionId
		})()
		this.#sessions.set(targetId, attached)
		attached.catch(() => this.#sessions.delete(targetId))
		return attached
	}

	/** The tab in view. Asked each time: tabs are switched from the tab strip too. */
	async #active() {
		if (this.#dialog)
			throw new DriverError(
				'DIALOG_OPEN',
				`The page waits on ${this.#dialog.type}(${JSON.stringify(this.#dialog.message)}). Answer it with app.dialog({ accept: true }).`,
			)
		const deadline = hostMs() + SWITCH_MS
		for (;;) {
			for (const tab of await this.tabs()) {
				const sessionId = await this.#session(tab.targetId)
				const seen = await this.#evaluate<boolean>(
					sessionId,
					'document.visibilityState === "visible"',
				).catch(() => false)
				if (seen) return { ...tab, sessionId }
			}
			// Between two tabs, the old one is already hidden and the new one not yet shown.
			if (hostMs() > deadline)
				throw new DriverError('NO_PAGE', 'No tab of this window is in view.')
			await Bun.sleep(20)
		}
	}

	async #evaluate<T>(sessionId: string, expression: string): Promise<T> {
		const { result, exceptionDetails } = await this.#unlessDialog(
			this.cdp.send<{
				result: { value: T }
				exceptionDetails?: {
					text: string
					exception?: { description?: string }
				}
			}>(
				'Runtime.evaluate',
				{
					expression,
					returnByValue: true,
					awaitPromise: true,
					userGesture: true,
				},
				sessionId,
			),
		)
		if (exceptionDetails)
			throw new DriverError(
				'PAGE_ERROR',
				exceptionDetails.exception?.description ?? exceptionDetails.text,
			)
		return result.value
	}

	/** A page that opened a dialog answers nothing until it is dealt with. */
	async #unlessDialog<T>(call: Promise<T>): Promise<T> {
		call.catch(() => {})
		const opened = await Promise.race([
			call.then(() => false),
			this.#dialogOpened.promise.then(() => true),
		])
		// The input itself went through; the next call reports the dialog.
		return opened ? ({ result: {} } as T) : call
	}

	async evaluate(
		script: string | ((arg: unknown) => unknown),
		arg?: unknown,
		signal?: AbortSignal,
	) {
		const { sessionId } = await this.#active()
		signal?.throwIfAborted()
		return this.#evaluate(
			sessionId,
			typeof script === 'function'
				? `(${String(script)})(${JSON.stringify(arg) ?? 'undefined'})`
				: script,
		)
	}

	async goto(url: string, signal: AbortSignal) {
		const { sessionId } = await this.#active()
		signal.throwIfAborted()
		const loaded = Promise.withResolvers<void>()
		const off = this.cdp.on('Page.loadEventFired', (_, from) => {
			if (from === sessionId) loaded.resolve()
		})
		try {
			const { errorText } = await this.cdp.send<{ errorText?: string }>(
				'Page.navigate',
				{ url },
				sessionId,
			)
			if (errorText)
				throw new DriverError('NAVIGATION_FAILED', `${url}: ${errorText}`)
			await Promise.race([
				loaded.promise,
				until(hostMs() + 30_000, signal).then(() => {
					throw new DriverError(
						'TIMEOUT',
						`${url} did not finish loading in 30 s.`,
					)
				}),
			])
		} finally {
			off()
		}
	}

	async dialog({ accept, text }: { accept: boolean; text?: string }) {
		if (!this.#dialog)
			throw new DriverError('NO_DIALOG', 'The page shows no dialog.')
		await this.cdp.send(
			'Page.handleJavaScriptDialog',
			{ accept, promptText: text },
			this.#dialog.sessionId,
		)
	}

	// MARK: finding

	async snapshot() {
		const { sessionId, title, url } = await this.#active()
		const nodes = await readPage(this.cdp, sessionId)
		return [
			`page ${JSON.stringify(title)} ${url}`,
			...nodes.map(
				(node) => `${'  '.repeat(node.depth)}- ${describeNode(node)}`,
			),
		].join('\n')
	}

	async #find(sessionId: string, target: PageTarget): Promise<Found> {
		if (typeof target === 'object' && 'in' in target) {
			const { x, y } = target.at
			if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1))
				throw new DriverError(
					'INVALID_TARGET',
					`\`at\` is a fraction of the element's box, from 0 to 1; got ${JSON.stringify(target.at)}.`,
				)
			return { ...(await this.#find(sessionId, target.in)), at: target.at }
		}
		if (typeof target === 'object' && 'css' in target)
			return this.#findCss(sessionId, target.css)
		const nodes = await readPage(this.cdp, sessionId)
		if (typeof target === 'object' && 'ref' in target) {
			const node = nodes.find(({ id }) => id === target.ref)
			if (!node)
				throw new DriverError(
					'TARGET_NOT_FOUND',
					`ref ${target.ref} is gone; take a new app.snapshot().`,
				)
			return { id: node.id, label: node.name || node.role, name: node.name }
		}
		const name = typeof target === 'string' ? target : target.name
		const role = typeof target === 'string' ? undefined : target.role
		const among = role ? nodes.filter((node) => node.role === role) : nodes
		const wanted = role
			? `${role}${name === undefined ? '' : ` ${JSON.stringify(name)}`}`
			: JSON.stringify(name)
		if (name === undefined) {
			if (among.length !== 1)
				throw notOne(wanted, among.map(describeNode), nodes.map(describeNode))
			const { id, name } = among[0]!
			return { id, label: name || role!, name }
		}
		const node = pick(among, name, {
			label: ({ name }) => name,
			describe: describeNode,
			prefer: ({ role }: PageNode) => INTERACTIVE.has(role),
			wanted,
		})
		return { id: node.id, label: node.name, name: node.name }
	}

	async #findCss(sessionId: string, css: string): Promise<Found> {
		const { result, exceptionDetails } = await this.cdp.send<{
			result: { objectId: string }
			exceptionDetails?: { exception?: { description?: string } }
		}>(
			'Runtime.evaluate',
			{ expression: `[...document.querySelectorAll(${JSON.stringify(css)})]` },
			sessionId,
		)
		if (exceptionDetails)
			throw new DriverError(
				'INVALID_TARGET',
				exceptionDetails.exception?.description ?? `bad selector ${css}`,
			)
		const { result: entries } = await this.cdp.send<{
			result: { name: string; value?: { objectId?: string } }[]
		}>(
			'Runtime.getProperties',
			{ objectId: result.objectId, ownProperties: true },
			sessionId,
		)
		const found = entries.filter(({ name }) => /^\d+$/.test(name))
		if (found.length !== 1)
			throw new DriverError(
				found.length ? 'TARGET_AMBIGUOUS' : 'TARGET_NOT_FOUND',
				`${found.length} elements match ${css}.`,
			)
		const { node } = await this.cdp.send<{ node: { backendNodeId: number } }>(
			'DOM.describeNode',
			{ objectId: found[0]!.value!.objectId },
			sessionId,
		)
		const id = node.backendNodeId
		return { id, label: css, name: await nameOf(this.cdp, sessionId, id) }
	}

	/** Calls `fn` with the element as `this`. */
	async #on<T>(
		sessionId: string,
		id: number,
		fn: string,
		...args: unknown[]
	): Promise<T> {
		const { object } = await this.cdp.send<{ object: { objectId: string } }>(
			'DOM.resolveNode',
			{ backendNodeId: id },
			sessionId,
		)
		const { result } = await this.cdp.send<{ result: { value: T } }>(
			'Runtime.callFunctionOn',
			{
				objectId: object.objectId,
				functionDeclaration: fn,
				arguments: args.map((value) => ({ value })),
				returnByValue: true,
			},
			sessionId,
		)
		return result.value
	}

	/** The element's box in the page's viewport; undefined when it draws nothing. */
	async #boxOf(sessionId: string, id: number): Promise<Box | undefined> {
		const { quads } = await this.cdp
			.send<{ quads: number[][] }>(
				'DOM.getContentQuads',
				{ backendNodeId: id },
				sessionId,
			)
			.catch(() => ({ quads: [] }))
		const quad = quads[0]
		if (!quad) return undefined
		const xs = quad.filter((_, i) => i % 2 === 0)
		const ys = quad.filter((_, i) => i % 2 === 1)
		const [x, y] = [Math.min(...xs), Math.min(...ys)]
		const box = {
			x,
			y,
			width: Math.max(...xs) - x,
			height: Math.max(...ys) - y,
		}
		return box.width > 0 && box.height > 0 ? box : undefined
	}

	/** The page's viewport, and where it starts in the window. */
	async #view(sessionId: string) {
		const [width, height, top] = await this.#evaluate<number[]>(
			sessionId,
			'[innerWidth, innerHeight, outerHeight - innerHeight]',
		)
		return { width: width!, height: height!, top: top! }
	}

	/** Retries until the target is there: pages take a moment. */
	async waitFor(target: PageTarget, signal: AbortSignal, timeoutMs: number) {
		await eventually(
			async () => {
				const { sessionId } = await this.#active()
				const { id } = await this.#find(sessionId, target)
				if (!(await this.#boxOf(sessionId, id)))
					throw new DriverError('TARGET_NOT_FOUND', 'It is not drawn yet.')
			},
			signal,
			timeoutMs,
		)
	}

	// MARK: acting

	/** Finds the target, scrolls to it by hand if need be, and goes there. */
	async #approach(
		target: PageTarget,
		kind: 'click' | 'dblclick' | 'hover' | 'fill' | 'drag',
		signal: AbortSignal,
		button = 0,
	) {
		const { found, sessionId } = await eventually(
			async () => {
				const { sessionId } = await this.#active()
				return { found: await this.#find(sessionId, target), sessionId }
			},
			signal,
			this.findMs,
		)
		await this.hand.react(kind, signal, found.id)
		let centred = false
		let holdMs = 0
		for (let attempt = 0; attempt < 6; attempt++) {
			await this.#reveal(sessionId, found, signal, false)
			const view = await this.#view(sessionId)
			const box = await this.#settledBox(sessionId, found, signal)
			const { x, y } = found.at ?? { x: 0.5, y: 0.5 }
			const point = { x: box.x + box.width * x, y: box.y + box.height * y }
			const at = { x: point.x, y: point.y + view.top }
			const here = this.hand.position
			if (!here || Math.hypot(here.x - at.x, here.y - at.y) > 1)
				holdMs = await this.hand.move(
					at,
					filmed(found, box, view),
					{ kind, label: found.name },
					signal,
					(p) => this.#moved(sessionId, view, p, button),
				)
			// It may have moved while the hand was on its way.
			const now = await this.#boxOf(sessionId, found.id)
			if (!now || Math.hypot(now.x - box.x, now.y - box.y) > 2) continue
			const cover = await this.#on<string>(sessionId, found.id, COVER, x, y)
			signal.throwIfAborted()
			if (!cover) return { sessionId, found, view, at, holdMs, box }
			if (centred)
				throw new DriverError(
					'TARGET_COVERED',
					`${found.label} is under ${cover}.`,
				)
			// Under a sticky bar: the middle of the view is clear of those.
			centred = true
			await this.#reveal(sessionId, found, signal, true)
		}
		throw new DriverError(
			'TARGET_MOVING',
			`${found.label} does not hold still.`,
		)
	}

	async #settledBox(sessionId: string, found: Found, signal: AbortSignal) {
		let last: Box | undefined
		for (let i = 0; i < 40; i++) {
			const box = await this.#boxOf(sessionId, found.id)
			if (
				box &&
				last &&
				Math.hypot(box.x - last.x, box.y - last.y) < 0.5 &&
				Math.abs(box.width - last.width) < 0.5
			)
				return box
			last = box
			await until(hostMs() + 34, signal)
		}
		throw new DriverError(
			last ? 'TARGET_MOVING' : 'TARGET_NOT_FOUND',
			last
				? `${found.label} does not hold still.`
				: `${found.label} is on the page but draws nothing.`,
		)
	}

	/** Scrolls whatever holds the target until it is in view, with the wheel, as a person would. */
	async #reveal(
		sessionId: string,
		found: Found,
		signal: AbortSignal,
		centre: boolean,
	) {
		for (let turn = 0; turn < 5; turn++) {
			const view = await this.#view(sessionId)
			const here = this.hand.position
			const need = await this.#on<{ at: Point; dx: number; dy: number } | null>(
				sessionId,
				found.id,
				SCROLL_NEED,
				centre,
				here ? { x: here.x, y: here.y - view.top } : null,
			)
			if (!need) return
			const before = await this.#boxOf(sessionId, found.id)
			await this.#wheel(sessionId, view, need.at, need, signal)
			// The wheel is acknowledged before the page has moved.
			for (let i = 0; i < 20; i++) {
				const now = await this.#boxOf(sessionId, found.id)
				if (now?.x !== before?.x || now?.y !== before?.y) break
				await until(hostMs() + 17, signal)
			}
			await this.#settledBox(sessionId, found, signal)
			if (centre) return
		}
	}

	#moved(
		sessionId: string,
		view: { width: number; height: number; top: number },
		{ x, y }: Point,
		buttons: number,
	) {
		const at = { x, y: y - view.top }
		// Over the tab strip there is no page to tell.
		if (at.x < 0 || at.y < 0 || at.x >= view.width || at.y >= view.height)
			return
		void this.cdp
			.send(
				'Input.dispatchMouseEvent',
				{
					type: 'mouseMoved',
					...at,
					buttons,
					button: buttons ? 'left' : 'none',
				},
				sessionId,
			)
			.catch(() => {})
	}

	async click(
		target: PageTarget,
		options: { count?: number; button?: Button },
		signal: AbortSignal,
	) {
		const { count = 1, button = 'left' } = options
		const { sessionId, at, view, holdMs, found } = await this.#approach(
			target,
			count === 2 ? 'dblclick' : 'click',
			signal,
		)
		for (let clickCount = 1; clickCount <= count; clickCount++) {
			if (clickCount > 1) await until(hostMs() + 90, signal)
			await this.#press(sessionId, view, at, {
				button,
				clickCount,
				holdMs,
				name: found.name,
			})
		}
	}

	async #press(
		sessionId: string,
		view: { top: number },
		at: Point,
		press: {
			button: Button
			clickCount: number
			holdMs: number
			name: string
		},
	) {
		const { button, clickCount, holdMs, name } = press
		const mouse = (type: string, buttons: number) =>
			this.cdp.send(
				'Input.dispatchMouseEvent',
				{ type, x: at.x, y: at.y - view.top, button, buttons, clickCount },
				sessionId,
			)
		const down = hostMs()
		const pressed = mouse('mousePressed', BUTTONS[button])
		this.hand.did(down, {
			action: 'down',
			clickCount,
			...(name ? { label: name.slice(0, 80) } : {}),
		})
		// Released even when the script was just cancelled: no button stays down.
		await Bun.sleep(holdMs)
		const up = hostMs()
		const released = mouse('mouseReleased', 0)
		this.hand.did(up, { action: 'up', clickCount })
		await this.#unlessDialog(Promise.all([pressed, released]))
	}

	async hover(target: PageTarget, signal: AbortSignal) {
		await this.#approach(target, 'hover', signal)
	}

	async drag(from: PageTarget, to: PageTarget, signal: AbortSignal) {
		const start = await this.#approach(from, 'drag', signal)
		const { sessionId, view } = start
		const mouse = (type: string, at: Point, buttons: number) =>
			this.cdp.send(
				'Input.dispatchMouseEvent',
				{
					type,
					x: at.x,
					y: at.y - view.top,
					button: 'left',
					buttons,
					clickCount: 1,
				},
				sessionId,
			)
		const down = hostMs()
		const pressed = mouse('mousePressed', start.at, 1)
		this.hand.did(down, {
			action: 'down',
			clickCount: 1,
			...(start.found.name ? { label: start.found.name.slice(0, 80) } : {}),
		})
		try {
			await pressed
			const goal = await this.#find(sessionId, to)
			const box = await this.#settledBox(sessionId, goal, signal)
			const { x, y } = goal.at ?? { x: 0.5, y: 0.5 }
			await this.hand.move(
				{ x: box.x + box.width * x, y: box.y + box.height * y + view.top },
				filmed(goal, box, view),
				{ kind: 'drag', label: goal.name },
				signal,
				(p) => this.#moved(sessionId, view, p, 1),
			)
		} finally {
			const up = hostMs()
			const released = mouse('mouseReleased', this.hand.position!, 0)
			this.hand.did(up, { action: 'up', clickCount: 1 })
			await this.#unlessDialog(released)
		}
	}

	async scroll(
		by: { dx?: number; dy?: number },
		target: PageTarget | undefined,
		signal: AbortSignal,
	) {
		const { sessionId } = await this.#active()
		const view = await this.#view(sessionId)
		const here = this.hand.position
		// Where the pointer is, if that is over the page; else its middle.
		let place =
			here &&
			here.y > view.top &&
			here.y < view.top + view.height &&
			here.x < view.width
				? { x: here.x, y: here.y - view.top }
				: { x: view.width / 2, y: view.height / 2 }
		if (target !== undefined) {
			const found = await eventually(
				() => this.#find(sessionId, target),
				signal,
				this.findMs,
			)
			await this.#reveal(sessionId, found, signal, false)
			const box = await this.#settledBox(sessionId, found, signal)
			const { x, y } = found.at ?? { x: 0.5, y: 0.5 }
			place = { x: box.x + box.width * x, y: box.y + box.height * y }
		}
		await this.hand.react('wheel', signal)
		await this.#wheel(
			sessionId,
			view,
			place,
			{ dx: by.dx ?? 0, dy: by.dy ?? 0 },
			signal,
		)
	}

	/** Turns the wheel at `place`, in the page's viewport. */
	async #wheel(
		sessionId: string,
		view: { width: number; height: number; top: number },
		place: Point,
		by: { dx: number; dy: number },
		signal: AbortSignal,
	) {
		const goal = { x: place.x, y: place.y + view.top }
		const here = this.hand.position
		if (!here || Math.hypot(here.x - goal.x, here.y - goal.y) > 1)
			await this.hand.move(goal, undefined, { kind: 'wheel' }, signal, (p) =>
				this.#moved(sessionId, view, p, 0),
			)
		const at = this.hand.position!
		const steps =
			this.hand.pace === 'instant' ? [{ ...by, beforeMs: 0 }] : planScroll(by)
		let due = hostMs()
		for (const { dx, dy, beforeMs } of steps) {
			due += beforeMs
			await until(due, signal)
			const sent = hostMs()
			// Chromium may never acknowledge a wheel that scrolls past the end.
			void this.cdp
				.send(
					'Input.dispatchMouseEvent',
					{
						type: 'mouseWheel',
						x: at.x,
						y: at.y - view.top,
						deltaX: dx,
						deltaY: dy,
					},
					sessionId,
				)
				.catch(() => {})
			this.hand.did(sent, { action: 'wheel', dx, dy })
		}
		// The frame that shows the last step.
		await until(hostMs() + 50, signal)
	}

	// MARK: typing

	/** The field that has the caret, in window points. */
	async #field(sessionId: string) {
		return this.#evaluate<Box | null>(sessionId, FOCUSED_BOX)
	}

	async type(text: string, options: { enter?: boolean }, signal: AbortSignal) {
		const { sessionId } = await this.#active()
		const field = await this.#field(sessionId)
		if (!field)
			throw new DriverError(
				'NOTHING_FOCUSED',
				'No field has the caret. Click one first, or use app.fill(target, text).',
			)
		if (text) await this.#keys(sessionId, text, field, signal)
		if (options.enter) await this.press('Enter', signal)
	}

	async #keys(sessionId: string, text: string, box: Box, signal: AbortSignal) {
		signal.throwIfAborted()
		const insert = (piece: string) =>
			this.cdp.send('Input.insertText', { text: piece }, sessionId)
		const plan = this.hand.pace === 'instant' ? undefined : planTyping(text)
		// A canvas or remote picture takes keys through a speck of a field, far
		// from where the text appears.
		const shown = box.width >= 8 && box.height >= 8
		const count = [...text].length
		const told = (at: number) =>
			this.hand.did(at, {
				action: 'input',
				inputKind: 'text',
				...(count <= MAX_COUNT ? { count } : {}),
				...(shown ? { box: this.hand.shareOf(box) } : {}),
			})
		if (!plan) {
			const at = hostMs()
			const sent = insert(text)
			told(at)
			await this.#unlessDialog(sent)
			return
		}
		let due = hostMs()
		for (const [index, step] of plan.entries()) {
			due += step.beforeMs
			await until(due, signal)
			if (index === 0) told(hostMs())
			const key = charKey(step.char)
			if (!key) {
				await this.#unlessDialog(insert(step.char))
				continue
			}
			await this.#key(sessionId, key, step.holdMs, signal)
			due += step.holdMs
		}
	}

	async #key(
		sessionId: string,
		key: object,
		holdMs: number,
		signal: AbortSignal,
	) {
		signal.throwIfAborted()
		const down = this.cdp.send(
			'Input.dispatchKeyEvent',
			{ type: 'text' in key && key.text ? 'keyDown' : 'rawKeyDown', ...key },
			sessionId,
		)
		await Bun.sleep(holdMs)
		const up = this.cdp.send(
			'Input.dispatchKeyEvent',
			{ ...key, type: 'keyUp', text: undefined, commands: undefined },
			sessionId,
		)
		await this.#unlessDialog(Promise.all([down, up]))
	}

	async press(chord: string, signal: AbortSignal) {
		const { event, shown } = parseChord(chord)
		const { sessionId } = await this.#active()
		await this.hand.react('press', signal, 'keyboard')
		signal.throwIfAborted()
		const at = hostMs()
		const pressed = this.#key(sessionId, event, keyHoldMs(), signal)
		this.hand.did(at, {
			action: 'input',
			inputKind: 'press',
			...(shown ? { key: shown } : {}),
		})
		await pressed
	}

	/** Replaces what a field holds. */
	async fill(target: PageTarget, text: string, signal: AbortSignal) {
		const { sessionId, view, at, holdMs, found } = await this.#approach(
			target,
			'fill',
			signal,
		)
		await this.#press(sessionId, view, at, {
			button: 'left',
			clickCount: 1,
			holdMs,
			name: found.name,
		})
		const field = await this.#field(sessionId)
		if (!field)
			throw new DriverError(
				'NOT_A_FIELD',
				`${found.label} takes no text: clicking it put the caret nowhere.`,
			)
		await this.#key(sessionId, parseChord('Meta+a').event, 0, signal)
		if (text) await this.#keys(sessionId, text, field, signal)
		else await this.#key(sessionId, parseChord('Backspace').event, 0, signal)
	}

	/** Chooses in a `<select>`, whose own list is a menu of the system. */
	async select(target: PageTarget, option: string, signal: AbortSignal) {
		const { sessionId, found, box, view } = await this.#approach(
			target,
			'click',
			signal,
		)
		const at = hostMs()
		const error = await this.#on<string | null>(
			sessionId,
			found.id,
			CHOOSE,
			option,
		)
		if (error) throw new DriverError('TARGET_NOT_FOUND', error)
		this.hand.did(at, {
			action: 'input',
			inputKind: 'select',
			box: this.hand.shareOf({ ...box, y: box.y + view.top }),
		})
	}
}

const BUTTONS = { left: 1, right: 2, middle: 4 } as const
/** How long switching tabs may leave none in view. */
const SWITCH_MS = 1_000

// These run in the page.

/** What is on top of `this` at a fraction of its box; empty when a click there reaches it. */
const COVER = `function (fx, fy) {
	const el = this.nodeType === 1 ? this : this.parentElement
	const range = document.createRange()
	if (el !== this) range.selectNode(this)
	const box = (el === this ? el : range).getBoundingClientRect()
	let x = box.x + box.width * fx
	let y = box.y + box.height * fy
	const top = (root) => {
		const hit = root.elementFromPoint(x, y)
		const inner = hit?.shadowRoot
		return inner && inner !== root ? (top(inner) ?? hit) : hit
	}
	const name = (hit) => !hit ? 'nothing that takes a click' :
		'<' + hit.localName + (hit.id ? '#' + hit.id : '') +
		(typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\\s+/).join('.') : '') + '>'
	const within = (hit, target) => {
		for (let node = hit; node; node = node.parentNode ?? node.host) if (node === target) return true
		return false
	}
	const hit = top(el.ownerDocument)
	const label = el.closest('label')
	// A label passes its click on; one inside another control is that control's.
	if (!within(hit, el) && !(label && within(hit, label))) return name(hit)
	// The frames around it: of another site they cannot be asked.
	for (let win = el.ownerDocument.defaultView; win !== win.parent; win = win.parent) {
		let frame
		try { frame = win.frameElement } catch {}
		if (!frame) return ''
		const at = frame.getBoundingClientRect()
		x += at.x + frame.clientLeft
		y += at.y + frame.clientTop
		const over = top(frame.ownerDocument)
		if (over !== frame) return name(over)
	}
	return ''
}`

/** The nearest thing that must scroll for \`this\` to be in view, innermost first. */
const SCROLL_NEED = `function (centre, pointer) {
	const el = this.nodeType === 1 ? this : this.parentElement
	let r = el.getBoundingClientRect()
	let doc = el.ownerDocument
	let s = el
	const MARGIN = 12
	for (;;) {
		s = s.parentElement
		const root = !s || s === doc.documentElement || s === doc.body && getComputedStyle(doc.documentElement).overflowY !== 'hidden'
		const win = doc.defaultView
		const box = root ? { left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight } : s.getBoundingClientRect()
		const page = doc.scrollingElement ?? doc.documentElement
		const style = root ? null : getComputedStyle(s)
		const can = (overflow, full, seen) => full > seen + 1 && (root || overflow === 'auto' || overflow === 'scroll')
		const need = (lo, hi, min, max) => {
			const middle = (lo + hi) / 2 - (min + max) / 2
			if (centre) return middle
			// Taller than the view: its middle is what has to show.
			if (hi - lo > max - min - 2 * MARGIN) return (lo + hi) / 2 < min || (lo + hi) / 2 > max ? middle : 0
			return lo < min + MARGIN || hi > max - MARGIN ? middle : 0
		}
		const at = root ? page : s
		// Only as far as it can go: an element at the very top is in view as it is.
		const clamp = (by, now, max) => Math.max(-now, Math.min(max - now, by))
		const dy = can(style?.overflowY, at.scrollHeight, root ? win.innerHeight : s.clientHeight)
			? clamp(need(r.top, r.bottom, box.top, box.bottom), at.scrollTop, at.scrollHeight - (root ? win.innerHeight : s.clientHeight)) : 0
		const dx = can(style?.overflowX, at.scrollWidth, root ? win.innerWidth : s.clientWidth)
			? clamp(need(r.left, r.right, box.left, box.right), at.scrollLeft, at.scrollWidth - (root ? win.innerWidth : s.clientWidth)) : 0
		if (Math.abs(dy) >= 1 || Math.abs(dx) >= 1) {
			let [left, top] = [0, 0]
			for (let w = win; w !== w.parent; w = w.parent) {
				const frame = w.frameElement?.getBoundingClientRect()
				if (!frame) break
				left += frame.left
				top += frame.top
			}
			// Somewhere over it but not over another thing that scrolls: a wheel turns what is under it.
			const min = { x: Math.max(box.left, 0), y: Math.max(box.top, 0) }
			const max = { x: Math.min(box.right, win.innerWidth), y: Math.min(box.bottom, win.innerHeight) }
			const turns = ({ x, y }) => {
				if (x <= min.x || x >= max.x || y <= min.y || y >= max.y) return false
				for (let e = doc.elementFromPoint(x, y); e; e = e.parentElement) {
					if (e === at) return true
					if (e.localName === 'iframe') return false
					const style = getComputedStyle(e)
					if (e !== doc.body && /auto|scroll/.test(style.overflowY + style.overflowX) && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)) return false
				}
				return root
			}
			const places = pointer ? [{ x: pointer.x - left, y: pointer.y - top }] : []
			for (const fy of [0.5, 0.7, 0.3, 0.85, 0.15, 0.95, 0.05])
				for (const fx of [0.5, 0.7, 0.3, 0.95, 0.05])
					places.push({ x: min.x + (max.x - min.x) * fx, y: min.y + (max.y - min.y) * fy })
			const place = places.find(turns) ?? { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }
			return { at: { x: place.x + left, y: place.y + top }, dx, dy }
		}
		if (!root) continue
		// Out of an iframe of the same site, and on with the frame itself.
		const frame = win === win.parent ? null : win.frameElement
		if (!frame) return null
		const f = frame.getBoundingClientRect()
		r = { left: f.left + r.left, right: f.left + r.right, top: f.top + r.top, bottom: f.top + r.bottom }
		s = frame
		doc = frame.ownerDocument
	}
}`

const FOCUSED_BOX = `(() => {
	let el = document.activeElement
	let [x, y] = [0, outerHeight - innerHeight]
	for (;;) {
		const inner = el?.shadowRoot?.activeElement
		if (inner) { el = inner; continue }
		if (el?.localName !== 'iframe') break
		const frame = el.getBoundingClientRect()
		let next
		try { next = el.contentDocument?.activeElement } catch {}
		if (!next) break
		x += frame.x
		y += frame.y
		el = next
	}
	if (!el || el === el.ownerDocument.body && !el.isContentEditable) return null
	const box = el.getBoundingClientRect()
	return { x: x + box.x, y: y + box.y, width: box.width, height: box.height }
})()`

const CHOOSE = `function (wanted) {
	if (this.localName !== 'select') return 'It is not a <select>; click it instead.'
	const text = (option) => option.text.trim()
	const option = [...this.options].find((option) => text(option) === wanted || option.value === wanted)
	if (!option) return 'It offers: ' + [...this.options].map(text).join(', ')
	this.value = option.value
	this.dispatchEvent(new Event('input', { bubbles: true }))
	this.dispatchEvent(new Event('change', { bubbles: true }))
	return null
}`
