import {
	mkdir,
	readdir,
	readFile,
	rm,
	rmdir,
	stat,
	writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'

import { pruneShots, saveShot } from '../shots.ts'
import { home, shotsDir } from '../wire.ts'
import { type ToolOutput, RelayError, callTool, textOf } from './relay.ts'

/**
 * A browse session is the tab its calls continue in, plus every tab it ended
 * in so `close` can give them back. The relay keeps `state` with the tab, so
 * this pointer is all the session state secondo holds.
 */
export type TabId = number | string
/** `browser` is the connected browser secondo opened `tab` in; absent means the relay's default. */
type Memory = { tab?: TabId; browser?: string; tabs: TabId[] }

const dir = () => join(home(), 'browse')
const file = (session: string) => join(dir(), `${session}.json`)

async function load(session: string): Promise<Memory> {
	try {
		return JSON.parse(await readFile(file(session), 'utf8')) as Memory
	} catch {
		return { tabs: [] }
	}
}

async function save(session: string, memory: Memory) {
	await mkdir(dir(), { recursive: true, mode: 0o700 })
	if (memory.tabs.length) await writeFile(file(session), JSON.stringify(memory))
	else await rm(file(session), { force: true })
}

const LOCK_TIMEOUT_MS = 10_000

/**
 * Read-modify-write of one session's memory under a short lock, so parallel
 * `secondo` processes on one session merge their tabs instead of overwriting.
 */
async function update<T>(session: string, change: (memory: Memory) => T) {
	await mkdir(dir(), { recursive: true, mode: 0o700 })
	const lock = join(dir(), `${session}.lock`)
	for (let waited = 0; ; waited += 20) {
		try {
			await mkdir(lock)
			break
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
			// A lock left by a killed process is stale after a few seconds.
			const info = await stat(lock).catch(() => undefined)
			if (info && Date.now() - info.mtimeMs > 5_000)
				await rmdir(lock).catch(() => {})
			if (waited >= LOCK_TIMEOUT_MS)
				throw new Error(`Timed out waiting for browse session lock ${lock}.`)
			await Bun.sleep(20)
		}
	}
	try {
		const memory = await load(session)
		const result = change(memory)
		await save(session, memory)
		return result
	} finally {
		await rmdir(lock).catch(() => {})
	}
}

async function sessions() {
	const names = await readdir(dir()).catch(() => [] as string[])
	return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5))
}

/** `750804951` is the browser's tab id; `work-mail` an id the agent chose. */
function tabId(value: TabId): TabId {
	return typeof value === 'string' && /^\d+$/.test(value)
		? Number(value)
		: value
}

const group = (session: string) => `secondo-${session}`

function relayToolError(message: string) {
	const text = message.trim() || 'browse relay tool failed.'
	const code = /not connected|isn't connected/i.test(text)
		? 'BROWSER_NOT_CONNECTED'
		: 'RELAY_ERROR'
	return new RelayError(code, text)
}

async function newTab(
	session: string,
	browser: string | undefined,
	signal?: AbortSignal,
): Promise<TabId> {
	const output = await callTool(
		'tabs',
		{ action: 'new', group: group(session), ...(browser ? { browser } : {}) },
		signal,
	)
	const tab = (output.structuredContent as { tab?: unknown } | undefined)?.tab
	if (output.isError || (typeof tab !== 'number' && typeof tab !== 'string'))
		throw relayToolError(textOf(output))
	return tab
}

/** Resolves a `--browser` id or display name to its canonical id when `status` lists browsers. */
async function canonicalBrowser(
	requested: string,
	signal?: AbortSignal,
): Promise<string> {
	try {
		const output = await callTool('status', {}, signal)
		const ext = (
			output.structuredContent as
				| { extension?: { browsers?: unknown[] } }
				| undefined
		)?.extension
		for (const item of ext?.browsers ?? []) {
			const b = item as { id?: unknown; name?: unknown }
			if (
				typeof b.id === 'string' &&
				(b.id === requested || b.name === requested)
			)
				return b.id
		}
	} catch {
		// Best-effort normalization; fall back to the caller's spelling.
	}
	return requested
}

/**
 * Live tab identifiers reported by the relay's `tabs list`, or `undefined`
 * when the relay didn't return a structured tab array.
 */
async function liveTabIds(
	signal?: AbortSignal,
	options?: { start?: boolean },
): Promise<Set<TabId> | undefined> {
	try {
		const output = await callTool('tabs', { action: 'list' }, signal, options)
		if (output.isError) return undefined
		const list = (output.structuredContent as { tabs?: unknown } | undefined)
			?.tabs
		if (!Array.isArray(list)) return undefined
		const ids = new Set<TabId>()
		for (const entry of list) {
			if (typeof entry !== 'object' || entry === null) continue
			const { tab, id } = entry as { tab?: unknown; id?: unknown }
			if (typeof tab === 'number' || typeof tab === 'string')
				ids.add(tabId(tab))
			if (typeof id === 'number' || typeof id === 'string') ids.add(tabId(id))
		}
		return ids
	} catch {
		return undefined
	}
}

const ENDED_IN = /^tab: (\S+)/
/** The relay's errors for a tab that no longer exists (closed, or unknown after a relay restart). */
const GONE = /\bTab (\S+) (?:is gone|isn't a browse tab)\b/
const PAGE_CLOSED = /\bPage: the page closed\b/

/** True only when the relay rejected the tab before any script statement could run. */
function isPreExecGone(text: string): boolean {
	return (
		GONE.test(text) && !/\bexecute\.js:\d+/.test(text) && !/^Page:/m.test(text)
	)
}

type ExecOutput = { isError: boolean; text: string }

/**
 * Runs `code` in the session's tab (or `tab`), and remembers where it ended.
 * `browser` picks the connected browser: the session's tab is reused only when
 * secondo opened it in that browser, otherwise a new tab opens there.
 */
export async function exec(
	session: string,
	args: { code: string; tab?: TabId; browser?: string; timeout_ms?: number },
	signal?: AbortSignal,
): Promise<ExecOutput> {
	const memory = await load(session)
	const browser =
		args.browser === undefined
			? undefined
			: args.browser === memory.browser
				? args.browser
				: await canonicalBrowser(args.browser, signal)
	const openFresh = async () => {
		// Opened up front in the session's group, so `close` finds it even if
		// this call is cancelled before it reports where it ended.
		const opened = await newTab(session, browser, signal)
		await update(session, (next) => {
			remember(next, opened)
			if (browser === undefined) delete next.browser
			else next.browser = browser
		})
		return opened
	}

	let tab =
		args.tab !== undefined
			? tabId(args.tab)
			: browser === undefined || browser === memory.browser
				? memory.tab
				: undefined
	const implicitRemembered = args.tab === undefined && tab !== undefined
	if (implicitRemembered) {
		// Confirm the remembered tab still exists before running the script,
		// so recovering a closed tab never re-runs side effects.
		const live = await liveTabIds(signal)
		if (live && !live.has(tab!)) {
			const dead = tab!
			await update(session, (next) => forget(next, dead))
			tab = undefined
		}
	}
	const openedFreshUpFront = tab === undefined
	if (tab === undefined) tab = await openFresh()

	const runOnce = (target: TabId) =>
		callTool(
			'execute',
			{
				code: args.code,
				tab: target,
				...(args.timeout_ms === undefined
					? {}
					: { timeoutMs: args.timeout_ms }),
			},
			signal,
		)

	let output = await runOnce(tab)
	let text = textOf(output)
	let gone = output.isError ? GONE.exec(text)?.[1] : undefined
	if (gone !== undefined && !openedFreshUpFront && args.tab === undefined) {
		const dead = tabId(gone)
		await update(session, (next) => forget(next, dead))
		if (isPreExecGone(text)) {
			tab = await openFresh()
			output = await runOnce(tab)
			text = textOf(output)
			gone = output.isError ? GONE.exec(text)?.[1] : undefined
		} else {
			return render(session, output)
		}
	}

	const ended = ENDED_IN.exec(text)?.[1]
	const explicitTabSwitch = args.tab !== undefined
	const executedTab = tab
	await update(session, (next) => {
		if (gone !== undefined) forget(next, tabId(gone))
		else if (!output.isError && ended === undefined && PAGE_CLOSED.test(text))
			forget(next, executedTab)
		else if (ended !== undefined) {
			const nextTab = tabId(ended)
			if (explicitTabSwitch && nextTab !== next.tab) delete next.browser
			remember(next, nextTab)
		}
	})
	return render(session, output)
}

function remember(memory: Memory, tab: TabId) {
	memory.tab = tab
	if (!memory.tabs.includes(tab)) memory.tabs.push(tab)
}

function forget(memory: Memory, tab: TabId) {
	memory.tabs = memory.tabs.filter((t) => t !== tab)
	if (memory.tab === tab) {
		delete memory.tab
		delete memory.browser
	}
}

function rewriteUnsupportedHints(text: string): string {
	let out = text
	out = out.replace(
		/(?:page|context)\.addInitScript\(\)[^\n]*run page\.evaluate\(\) after navigating instead[^\n]*/gu,
		'addInitScript() is not supported in browse.exec. Do not retry with page.evaluate() to intercept main-world globals or run before page scripts: page.evaluate() runs in the extension’s isolated world after navigation. Use `secondo exec` (isolated browser with full CDP control) for main-world evaluation.',
	)
	out = out.replace(
		/(?:page\.expose(?:Function|Binding))\(\)[^\n]*read page state with page\.evaluate\(\) instead[^\n]*/gu,
		(match) =>
			`${match.replace(/read page state with page\.evaluate\(\) instead/u, 'note that page.evaluate() runs in the extension’s isolated world and cannot access main-world JS bindings; use `secondo exec` if you need main-world access')}`,
	)
	return out
}

async function render(
	session: string,
	output: ToolOutput,
): Promise<ExecOutput> {
	const lines: string[] = []
	let savedImage = false
	for (const item of output.content) {
		if (item.type === 'text')
			lines.push(
				output.isError ? rewriteUnsupportedHints(item.text) : item.text,
			)
		else if (item.type === 'image') {
			lines.push(`image: ${await saveShot(shotsDir(), session, item)}`)
			savedImage = true
		}
	}
	if (savedImage)
		await pruneShots(shotsDir(), new Set([session])).catch(() => {})
	return { isError: output.isError === true, text: `${lines.join('\n')}\n` }
}

/** The agent tabs and the tabs the user lent, as the relay lists them. */
export async function tabs() {
	const output = await callTool('tabs', { action: 'list' })
	return output.structuredContent ?? textOf(output)
}

type CloseResult = {
	closed?: TabId[]
	released?: TabId[]
	failed?: { tab: TabId; error: string }[]
}

/**
 * Closes the session's tab group and gives back the other tabs it ended in
 * (lent ones return to the user). Tabs that already no longer exist are
 * forgotten; any the browser failed to close stay remembered for a retry.
 */
export async function close(session: string) {
	const { tabs: remembered } = await load(session)
	if (!remembered.length) return { tabs_closed: 0 }
	const closed = new Set<TabId>()
	const released = new Set<TabId>()
	const failed = new Map<TabId, string>()
	const closeTabs = async (args: Record<string, unknown>) => {
		const output = await callTool('tabs', { action: 'close', ...args })
		let result: CloseResult
		try {
			result = JSON.parse(textOf(output)) as CloseResult
		} catch {
			throw relayToolError(textOf(output))
		}
		for (const tab of result.closed ?? []) closed.add(tab)
		for (const tab of result.released ?? []) released.add(tab)
		for (const { tab, error } of result.failed ?? [])
			if (!GONE.test(error)) failed.set(tab, error)
	}
	await closeTabs({ group: group(session) })
	const rest = remembered.filter((tab) => !closed.has(tab))
	if (rest.length) await closeTabs({ tabs: rest })
	await update(session, (memory) => {
		for (const tab of remembered) if (!failed.has(tab)) forget(memory, tab)
	})
	return {
		tabs_closed: closed.size,
		...(released.size ? { tabs_released: released.size } : {}),
		...(failed.size
			? { tabs_failed: [...failed].map(([tab, error]) => ({ tab, error })) }
			: {}),
	}
}

export async function closeAll() {
	let closed = 0
	for (const session of await sessions())
		closed += (await close(session)).tabs_closed
	return { tabs_closed: closed }
}

/** Connection state and each session's current tab; never starts anything new. */
export async function status() {
	let output: ToolOutput
	try {
		output = await callTool('status', {}, undefined, { start: false })
	} catch (error) {
		if (error instanceof RelayError && error.code === 'RELAY_NOT_RUNNING')
			return { running: false }
		throw error
	}
	const s = (output.structuredContent ?? {}) as Record<string, unknown>
	const extension = (s.extension ?? {}) as { browsers?: unknown[] }
	const live = await liveTabIds(undefined, { start: false })
	const rawSessions = await Promise.all(
		(await sessions()).map(async (name) => {
			const { tab, tabs } = await load(name)
			if (!live) return { name, tab, tabs }
			const aliveTabs = tabs.filter((t) => live.has(t))
			const aliveTab =
				tab !== undefined && live.has(tab) ? tab : aliveTabs.at(-1)
			return aliveTabs.length ? { name, tab: aliveTab, tabs: aliveTabs } : null
		}),
	)
	return {
		connected: s.connected === true,
		...(s.nextStep ? { next_step: s.nextStep } : {}),
		browsers: (extension.browsers ?? []).map((b) => {
			const { id, name, connected, tabs } = b as Record<string, unknown>
			return { id, name, connected, tabs }
		}),
		sessions: rawSessions.filter((entry) => entry !== null),
	}
}
