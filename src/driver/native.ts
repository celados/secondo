import type { CallToolResult } from '@modelcontextprotocol/client'

import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

import type { AppLease } from './app.ts'
import type { Hand } from './hand.ts'

import { DriverError, pick } from './errors.ts'
import { hostMs } from './host-clock.ts'
import {
	CANONICAL_KEYS_HINT,
	charToNativeChord,
	resolveNativeKey,
} from './keys.ts'
import { FIND_MS, eventually } from './wait.ts'

export type NativeTarget =
	/** A tab in the tab strip, by title. */
	| { tab: string }
	| { tabGroup: string }
	/** Any other control of the window itself. */
	| { control: string; role?: string }
	/** A place in the window, in points from its top left. */
	| { x: number; y: number }

type Frame = { x: number; y: number; w: number; h: number }
type Element = {
	element_token?: string | null
	role: string
	label?: string | null
	value?: string | null
	depth: number
	enabled?: boolean | null
	selected?: boolean | null
	expanded?: boolean | null
	in_web_content?: boolean | null
	actions?: string[] | null
	frame?: Frame | null
}
type WindowState = {
	snapshot_id?: string
	elements?: Element[]
	window_bounds?: { x: number; y: number; width: number; height: number }
	truncated?: boolean
	screenshot_width?: number
	degraded_reason?: string
}
type ActionResult = {
	effect: string
	route?: string | null
	sent_at_us?: number | null
	summary?: string | null
	hint?: string | null
	escalation?: { reason?: string; target?: string } | null
	error?: { code: string; hint?: string | null } | null
}

const TABS = new Set(['AXTab', 'AXRadioButton'])

const describe = ({ role, label, value, selected, expanded }: Element) =>
	[
		role.replace(/^AX/, ''),
		label && JSON.stringify(label),
		value && value !== label && `value=${JSON.stringify(value.slice(0, 80))}`,
		selected && 'selected',
		expanded === true && 'expanded',
		expanded === false && 'collapsed',
	]
		.filter(Boolean)
		.join(' ')

/**
 * Without the elements that only repeat a name of what is in them: Chromium
 * reports a tab group as the whole group, and in it the chip a person clicks.
 */
export function withoutEchoes(elements: Element[]) {
	return elements.filter((element, index) => {
		const inner = elements[index + 1]
		return !(
			element.label &&
			inner?.depth === element.depth + 1 &&
			inner.role === element.role &&
			inner.label === element.label
		)
	})
}

/** One connection to the cua-driver that Secondo.app runs under its own grants. */
export class DriverClient {
	private constructor(private readonly client: Client) {}

	static async connect(lease: AppLease, executable: string) {
		const { socket } = await lease.request<{ socket: string }>('driver.start')
		const client = new Client({ name: 'secondo', version: '1' })
		// A thin bridge: the input is sent by Secondo.app's own child, not by this one.
		await client.connect(
			new StdioClientTransport({
				command: executable,
				args: ['mcp', '--embedded', '--socket', socket],
				env: {
					HOME: process.env.HOME ?? '',
					CUA_DRIVER_EMBEDDED: '1',
					CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
				},
				stderr: 'ignore',
			}),
		)
		return new DriverClient(client)
	}

	async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
		const result = (await this.client
			.callTool({ name, arguments: args }, { timeout: 30_000 })
			.catch((error: Error) => {
				throw new DriverError(
					'DRIVER_FAILED',
					`cua-driver did not answer \`${name}\` (${error.message}). If it was an input, whether it arrived is unknown: look before doing it again.`,
				)
			})) as CallToolResult
		const text = result.content
			.map((item) => (item.type === 'text' ? item.text : ''))
			.join('\n')
		if (result.isError) {
			const facts = result.structuredContent as
				| { code?: string; error?: { code?: string } }
				| undefined
			const code = facts?.error?.code ?? facts?.code ?? 'DRIVER_FAILED'
			throw new DriverError(code.toUpperCase(), text)
		}
		return (result.structuredContent ?? {}) as T
	}

	close() {
		return this.client.close()
	}
}

/**
 * The controls of a window that belong to its app and not to a web page: the
 * tab strip, extensions, menus, a native app's whole window. Its input is sent
 * by cua-driver without bringing the app to the front.
 */
export class Native {
	constructor(
		private readonly driver: () => Promise<DriverClient>,
		private readonly hand: Hand,
		private readonly window: { pid: number; windowId: number },
		private readonly browser: boolean,
		/** While filming, input whose send time is unknown is refused. */
		private readonly filming: () => boolean,
		private readonly options: { keystrokesOnly?: boolean } = {},
	) {}

	get #target() {
		return {
			kind: 'window',
			pid: this.window.pid,
			window_id: this.window.windowId,
		}
	}

	async #read() {
		const state = await (
			await this.driver()
		).call<WindowState>('get_window_state', {
			pid: this.window.pid,
			window_id: this.window.windowId,
			tree_format: 'elements',
			include_screenshot: false,
			max_elements: 2_000,
			timeout_ms: 5_000,
			session: SESSION,
		})
		return {
			bounds: state.window_bounds,
			// The page's own elements are the web channel's; listed twice, every
			// button on it would be ambiguous.
			elements: withoutEchoes(state.elements ?? []).filter(
				(element) => !this.browser || !element.in_web_content,
			),
		}
	}

	async snapshot() {
		const { elements } = await this.#read()
		return elements
			.filter(({ label, value }) => label || value)
			.map((element) => `${'  '.repeat(element.depth)}- ${describe(element)}`)
			.join('\n')
	}

	async #find(target: Exclude<NativeTarget, { x: number }>) {
		const { elements, bounds } = await this.#read()
		const [name, among, wanted] =
			'tab' in target
				? [
						target.tab,
						elements.filter(({ role }) => TABS.has(role)),
						`tab ${JSON.stringify(target.tab)}`,
					]
				: 'tabGroup' in target
					? [
							target.tabGroup,
							elements.filter(
								({ role, label }) =>
									!TABS.has(role) && /group|组|組/i.test(`${role} ${label}`),
							),
							`tab group ${JSON.stringify(target.tabGroup)}`,
						]
					: [
							target.control,
							elements.filter(
								({ role }) =>
									!target.role ||
									role.replace(/^AX/, '').toLowerCase() ===
										target.role.toLowerCase(),
							),
							`control ${JSON.stringify(target.control)}`,
						]
		const element = pick(among, name, {
			label: ({ label, value }) => label || value || '',
			describe,
			prefer: ({ role, element_token }) =>
				Boolean(element_token) && role !== 'AXStaticText',
			wanted,
		})
		if (!element.element_token || !element.frame || !bounds)
			throw new DriverError(
				'TARGET_NOT_FOUND',
				`${describe(element)} is there but cannot be clicked.`,
			)
		const { x, y, w, h } = element.frame
		return {
			// Without a press of its own, as a tab group, cua-driver would send one
			// all the same and nothing would happen: that is for the mouse.
			token: element.actions?.includes('AXPress')
				? element.element_token
				: undefined,
			// Chromium's own words for a tab run on: “group Trips - 1 Tab, • …”.
			label: 'control' in target ? element.label || element.role : String(name),
			box: { x: x - bounds.x, y: y - bounds.y, width: w, height: h },
		}
	}

	/**
	 * Makes the window look like the one in use, its title bar in full colour,
	 * though another app stays in front. A press by mouse does that on its way;
	 * this one lands in the top right corner, where there is nothing.
	 */
	async activate(signal: AbortSignal) {
		const driver = await this.driver()
		const { width } = this.hand.size
		const where = await this.#pixel(driver, { x: width - 12, y: 6 })
		signal.throwIfAborted()
		await driver.call<ActionResult>('click', {
			target: this.#target,
			delivery_mode: 'background',
			session: SESSION,
			...where,
		})
	}

	async waitFor(target: NativeTarget, signal: AbortSignal, timeoutMs: number) {
		if ('x' in target)
			throw new DriverError(
				'INVALID_TARGET',
				'A point is always there; wait for something with a name.',
			)
		await eventually(() => this.#find(target), signal, timeoutMs)
	}

	async click(
		target: NativeTarget,
		options: { count?: number; button?: 'left' | 'right' | 'middle' },
		signal: AbortSignal,
	) {
		const { count = 1, button = 'left' } = options
		// Only one of the presses would come back with its time.
		if (count > 1) this.#timed('A multiple click')
		await this.hand.react('click', signal)
		const found =
			'x' in target
				? undefined
				: await eventually(() => this.#find(target), signal, FIND_MS)
		const box = found?.box
		const point =
			'x' in target
				? target
				: { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
		await this.hand.move(
			point,
			box,
			{ kind: count === 2 ? 'dblclick' : 'click', label: found?.label },
			signal,
			// The system's pointer stays where the person left it.
			() => {},
		)
		const driver = await this.driver()
		const where = found?.token
			? { element_token: found.token }
			: await this.#pixel(driver, point)
		signal.throwIfAborted()
		const result = await driver.call<ActionResult>('click', {
			target: this.#target,
			delivery_mode: 'background',
			session: SESSION,
			...where,
			...(count > 1 ? { count } : {}),
			...(button === 'left' ? {} : { button }),
		})
		this.#check(result)
		const sentAt = result.sent_at_us ? result.sent_at_us / 1_000 : undefined
		if (sentAt === undefined) {
			if (!this.filming()) return
			throw new DriverError(
				'INPUT_TIME_UNKNOWN',
				'The click was sent, but the driver did not say when, so the recording cannot show it.',
			)
		}
		// The press is exact. The release is known only to be over by now.
		const label = found?.label.slice(0, 80)
		this.hand.did(sentAt, {
			action: 'down',
			clickCount: count,
			...(label ? { label } : {}),
		})
		this.hand.did(hostMs(), { action: 'up', clickCount: count })
	}

	/** cua-driver takes pixels of its own last screenshot of the window. */
	async #pixel(driver: DriverClient, { x, y }: { x: number; y: number }) {
		const { screenshot_width: width } = await driver.call<WindowState>(
			'get_window_state',
			{
				pid: this.window.pid,
				window_id: this.window.windowId,
				include_accessibility_tree: false,
				session: SESSION,
			},
		)
		if (!width)
			throw new DriverError(
				'DRIVER_FAILED',
				'No picture of the window came back.',
			)
		const scale = width / this.hand.size.width
		return { x: Math.round(x * scale), y: Math.round(y * scale) }
	}

	#check(result: ActionResult) {
		if (result.effect !== 'refused') return
		throw new DriverError(
			(result.error?.code ?? 'INPUT_REFUSED').toUpperCase(),
			[result.summary, result.error?.hint ?? result.hint]
				.filter(Boolean)
				.join(' ') || 'cua-driver refused the input.',
		)
	}

	#timed(what: string) {
		if (this.filming())
			throw new DriverError(
				'INPUT_TIME_UNKNOWN',
				`${what} in a native control has no known send time yet, so it is refused while filming. Pause with capture.pause() to do it off camera.`,
			)
	}

	async type(text: string, options: { enter?: boolean }, signal: AbortSignal) {
		this.#timed('Typing')
		if (this.options.keystrokesOnly) {
			const normalized = text.replace(/\r\n?/g, '\n')
			const chords: string[] = []
			const unsupported: string[] = []
			for (const ch of normalized) {
				const chord = charToNativeChord(ch)
				if (!chord) unsupported.push(ch)
				else chords.push(chord)
			}
			if (unsupported.length > 0) {
				const sample = [...new Set(unsupported)]
					.slice(0, 6)
					.map((ch) => JSON.stringify(ch))
					.join(', ')
				throw new DriverError(
					'TYPE_UNSUPPORTED',
					`This Flutter macOS app ignores background Accessibility text insertion, so app.type() sends physical US keystrokes and cannot type non-ASCII character(s): ${sample}. Use printable ASCII with app.type() or send supported chords with app.press().`,
				)
			}
			for (const chord of chords) {
				signal.throwIfAborted()
				await this.press(chord, signal)
			}
			if (options.enter) await this.press('Enter', signal)
			return
		}
		const driver = await this.driver()
		signal.throwIfAborted()
		const result = await driver.call<ActionResult>('type_text', {
			target: this.#target,
			text,
			session: SESSION,
		})
		this.#check(result)
		if (
			result.effect === 'partial' ||
			result.effect === 'suspected_noop' ||
			(result.effect === 'unverifiable' &&
				result.escalation?.reason === 'delivery_failed')
		) {
			const detail = [result.summary, result.hint].filter(Boolean).join(' ')
			throw new DriverError(
				'TYPE_NOT_DELIVERED',
				`${detail || 'Text did not land in the window.'} Click the input field to focus it first, or send ASCII characters individually with app.press('a') / app.press('Shift+;').`,
			)
		}
		if (options.enter) await this.press('Enter', signal)
	}

	async press(chord: string, signal: AbortSignal) {
		this.#timed('A key')
		const { key, modifiers } = resolveNativeKey(chord)
		const driver = await this.driver()
		signal.throwIfAborted()
		const result = await driver.call<ActionResult>('press_key', {
			target: this.#target,
			key,
			modifiers,
			session: SESSION,
		})
		if (
			result.effect === 'refused' &&
			(result.error?.code?.toUpperCase() === 'INVALID_KEY' ||
				/unknown key|invalid key|forwarddelete/i.test(
					`${result.summary ?? ''} ${result.error?.hint ?? result.hint ?? ''}`,
				))
		) {
			throw new DriverError(
				'INVALID_KEY',
				`Key \`${chord}\` was rejected by the native driver. ${CANONICAL_KEYS_HINT}`,
			)
		}
		this.#check(result)
	}

	async scroll(by: { dx?: number; dy?: number }, signal: AbortSignal) {
		this.#timed('Scrolling')
		const driver = await this.driver()
		const { width, height } = this.hand.size
		const where = await this.#pixel(
			driver,
			this.hand.position ?? { x: width / 2, y: height / 2 },
		)
		// The person may have the window by now.
		signal.throwIfAborted()
		this.#check(
			await driver.call<ActionResult>('scroll', {
				target: this.#target,
				...where,
				dx: by.dx ?? 0,
				dy: by.dy ?? 0,
				session: SESSION,
			}),
		)
	}
}

/** One label per process: tokens resolve only in the session that read them. */
export const SESSION = `secondo-${process.pid}`
