import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { AppLease } from './app.ts'
import type { Cdp } from './cdp.ts'

import { IsolatedBrowser } from './browser.ts'
import { DriverError } from './errors.ts'
import { hostMs, until } from './host-clock.ts'
import { type DriverClient, SESSION } from './native.ts'

type Rect = [x: number, y: number, width: number, height: number]
type HostWindow = {
	windowId: number
	pid: number
	app: string
	title: string
	layer: number
	frame: Rect
	onScreen: boolean
}
type Size = { width: number; height: number }

/** A window this session opened, and how to take it away again. */
export type Opened = {
	window: HostWindow
	/** Set for an isolated browser. */
	web?: { cdp: Cdp; windowId: number }
	/**
	 * True for Flutter macOS apps, whose hidden NSTextView accepts AXSelectedText
	 * and echoes AXValue without notifying Flutter's Dart engine.
	 */
	keystrokesOnly?: boolean
	gone: Promise<void>
	close(): Promise<void>
	/** A person has closed the window; `gone` follows. */
	lost(): void
}

/** Flutter macOS bundles always embed FlutterMacOS.framework inside Contents/Frameworks. */
export function isFlutterAppBundle(launchPath?: string | null): boolean {
	return Boolean(
		launchPath &&
		existsSync(join(launchPath, 'Contents/Frameworks/FlutterMacOS.framework')),
	)
}

const windowsOf = async (lease: AppLease, pid: number) =>
	(await lease.request<{ windows: HostWindow[] }>('windows', { pid })).windows

/** The app's main window: ordinary layer, on screen, the largest. */
async function mainWindow(
	lease: AppLease,
	pid: number,
	known: ReadonlySet<number>,
	signal: AbortSignal,
) {
	const deadline = hostMs() + 20_000
	while (hostMs() < deadline) {
		signal.throwIfAborted()
		const [window] = (await windowsOf(lease, pid))
			.filter(
				({ layer, onScreen, windowId, frame }) =>
					layer === 0 && onScreen && !known.has(windowId) && frame[3] > 100,
			)
			.sort((a, b) => b.frame[2] * b.frame[3] - a.frame[2] * a.frame[3])
		if (window) return window
		await until(hostMs() + 100, signal)
	}
	throw new DriverError('NO_WINDOW', 'The app opened no window in 20 s.')
}

/** The window as it is now; undefined once it is closed. */
export async function currentWindow(
	lease: AppLease,
	{ pid, windowId }: HostWindow,
) {
	return (await windowsOf(lease, pid)).find(
		(window) => window.windowId === windowId,
	)
}

/** Where a window of `size` goes: the middle of the display, under its menu bar. */
export async function placeOn(
	lease: AppLease,
	display: 'main' | 'virtual',
	size: Size,
) {
	const { frame } = await lease.request<{ frame: Rect }>(
		display === 'virtual' ? 'display.acquire' : 'display.main',
	)
	const [x, y, width, height] = frame
	const free = { width, height: height - MENU_BAR }
	if (size.width > free.width || size.height > free.height)
		throw new DriverError(
			'WINDOW_TOO_LARGE',
			`${size.width}×${size.height} does not fit the display: ${free.width}×${free.height} is free.`,
		)
	return {
		x: Math.round(x + (free.width - size.width) / 2),
		y: Math.round(y + MENU_BAR + (free.height - size.height) / 2),
	}
}
/** Points kept clear at the top; the tallest menu bar is on a notched display. */
const MENU_BAR = 38

export async function openBrowser(
	lease: AppLease,
	options: {
		urls: string[]
		extensions: string[]
		size: Size
		position: { x: number; y: number }
		profiles: string
		executable: string
	},
	signal: AbortSignal,
): Promise<Opened> {
	const browser = await IsolatedBrowser.launch(options)
	try {
		const window = await mainWindow(lease, browser.pid, new Set(), signal)
		const { targetInfos } = await browser.cdp.send<{
			targetInfos: { targetId: string; type: string }[]
		}>('Target.getTargets')
		const page = targetInfos.find(({ type }) => type === 'page')
		if (!page) throw new DriverError('NO_PAGE', 'The browser opened no page.')
		const { windowId } = await browser.cdp.send<{ windowId: number }>(
			'Browser.getWindowForTarget',
			{ targetId: page.targetId },
		)
		return {
			window,
			web: { cdp: browser.cdp, windowId },
			gone: browser.exited,
			close: () => browser.close(),
			lost: () => void browser.close(),
		}
	} catch (error) {
		await browser.close()
		throw error
	}
}

/** Opens an app, or a file in it, without bringing it to the front. */
export async function openApp(
	lease: AppLease,
	driver: DriverClient,
	options: {
		app: string
		file?: string
		size?: Size
		position: { x: number; y: number }
	},
	signal: AbortSignal,
): Promise<Opened> {
	const { apps } = await driver.call<{
		apps: {
			name: string
			bundle_id?: string
			pid?: number
			launch_path?: string
		}[]
	}>('list_apps', {})
	const wanted = options.app.toLowerCase()
	const app = apps.find(
		({ name, bundle_id }) =>
			name.toLowerCase() === wanted || bundle_id?.toLowerCase() === wanted,
	)
	if (!app?.bundle_id)
		throw new DriverError(
			'APP_NOT_FOUND',
			`No app named ${options.app}; use its full name or bundle id.`,
		)
	const running = (app.pid ?? 0) > 0
	const known = new Set(
		running
			? (await windowsOf(lease, app.pid!)).map(({ windowId }) => windowId)
			: [],
	)
	const { pid } = await driver.call<{ pid: number }>('launch_app', {
		bundle_id: app.bundle_id,
		...(options.file ? { urls: [options.file] } : {}),
		session: SESSION,
	})
	// An app the person already had open stays open.
	const close = async () => {
		if (running) return
		try {
			process.kill(pid, 'SIGTERM')
		} catch {}
	}
	try {
		// Without a file, a running app shows the window it already has.
		const window = await mainWindow(
			lease,
			pid,
			options.file ? known : new Set(),
			signal,
		)
		if (options.size)
			await driver.call('set_window_frame', {
				pid,
				window_id: window.windowId,
				...options.position,
				...options.size,
				session: SESSION,
			})
		// The app may have other windows by now, of the person or of another session.
		const { promise: gone, resolve: lost } = Promise.withResolvers<void>()
		const keystrokesOnly = isFlutterAppBundle(app.launch_path)
		return { window, keystrokesOnly, gone, close, lost }
	} catch (error) {
		await close()
		throw error
	}
}
