import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { browseCli } from '../providers.ts'

/**
 * Client of the browse relay (github.com/anomalyco/browse): the local HTTP
 * API its own CLI and MCP server use. The relay owns the browser connection,
 * the extension pairing and the script engine; secondo only calls its tools.
 */

const DEFAULT_PORT = 19988
const START_TIMEOUT_MS = 15_000
/** Names this client to the relay, which then serves the `execute` surface. */
const CLIENT = 'secondo'

type Content =
	| { type: 'text'; text: string }
	| { type: 'image'; data: string; mimeType: string }

export type ToolOutput = {
	content: Content[]
	isError?: boolean
	structuredContent?: unknown
}

type ToolSpec = { name: string; description: string }

/** A relay failure; `code` is UPPER_SNAKE, whatever spelling the relay used. */
export class RelayError extends Error {
	readonly code: string
	constructor(code: string, message: string) {
		super(message)
		const normalized = code
			.replace(/[^A-Za-z0-9]+/g, '_')
			.toUpperCase()
			.replace(/^_+|_+$/g, '')
		this.code = /^[A-Z][A-Z0-9_]+$/.test(normalized)
			? normalized
			: 'RELAY_ERROR'
	}
}

/** browse's own directories: `$OPENCODE_BROWSER_HOME`, else the XDG ones. */
function paths() {
	const root = process.env.OPENCODE_BROWSER_HOME
	if (root) return { data: root, state: root }
	const xdg = (variable: string, fallback: string) => {
		const configured = process.env[variable]
		return join(
			configured && isAbsolute(configured)
				? configured
				: join(homedir(), fallback),
			'browse',
		)
	}
	return {
		data: xdg('XDG_DATA_HOME', '.local/share'),
		state: xdg('XDG_STATE_HOME', '.local/state'),
	}
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

/** The port the relay listens on: a pinned one, else a live relay.json's, else 19988. */
async function port() {
	const pinned = Number(process.env.OPENCODE_BROWSER_PORT)
	if (Number.isInteger(pinned) && pinned > 0) return pinned
	try {
		const state = JSON.parse(
			await readFile(
				join(paths().state, 'relays', String(DEFAULT_PORT), 'relay.json'),
				'utf8',
			),
		) as { port?: number; pid?: number }
		if (state.port && state.pid && alive(state.pid)) return state.port
	} catch {}
	return DEFAULT_PORT
}

async function token() {
	try {
		return (await readFile(join(paths().data, 'relay-token'), 'utf8')).trim()
	} catch {
		throw new RelayError(
			'BROWSE_MISSING',
			'browse is not set up on this computer. Ask the user to run `curl -fsSL https://opencode.ai/browse/install | bash` and add the browse extension to their browser.',
		)
	}
}

const endpoint = async () => `http://127.0.0.1:${await port()}`

/** A browse relay answers `/version` with these; Playwriter's relay, also on 19988, does not. */
async function running() {
	try {
		const response = await fetch(`${await endpoint()}/version`, {
			signal: AbortSignal.timeout(2_000),
		})
		const body = (await response.json()) as Record<string, unknown>
		return (
			response.ok &&
			['version', 'buildId', 'instanceId', 'startedAt'].every(
				(key) => typeof body[key] === 'string',
			) &&
			typeof body.shutdownProtocol === 'number'
		)
	} catch {
		return false
	}
}

/** The variables `browse serve` gets: never the agent's API keys. */
function relayEnv() {
	const keep =
		/^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|TZ|XDG_\w+|OPENCODE_BROWSER_\w+|(HTTP|HTTPS|NO|ALL)_PROXY|SSL_CERT_(FILE|DIR))$/i
	return Object.fromEntries(
		Object.entries(process.env).filter(([name]) => keep.test(name)),
	)
}

/**
 * Starts `browse serve` when no relay answers, as browse's own clients do;
 * without `start`, a missing relay is an error. The port is resolved again
 * each time: a relay whose port is taken moves to a fallback one.
 */
async function ensure(start: boolean) {
	if (await running()) return
	if (!start)
		throw new RelayError(
			'RELAY_NOT_RUNNING',
			`No browse relay is running at ${await endpoint()}.`,
		)
	const browse = browseCli()
	if (!browse)
		throw new RelayError(
			'BROWSE_MISSING',
			'The browse CLI is not installed. Ask the user to run `curl -fsSL https://opencode.ai/browse/install | bash`.',
		)
	Bun.spawn([browse, 'serve'], {
		stdin: 'ignore',
		stdout: 'ignore',
		stderr: 'ignore',
		env: relayEnv(),
		detached: true,
	}).unref()
	const deadline = Date.now() + START_TIMEOUT_MS
	while (Date.now() < deadline) {
		if (await running()) return
		await Bun.sleep(100)
	}
	throw new RelayError(
		'RELAY_UNAVAILABLE',
		`The browse relay did not start at ${await endpoint()}; run \`browse status\` to see why.`,
	)
}

/**
 * An authorized request. A relay that is gone is started again and the
 * request sent once more; a relay still starting or restarting answers 503
 * before running anything, so that is retried until the new one is up. A
 * request that may have reached a relay is never repeated.
 */
async function relay(
	method: 'GET' | 'POST',
	path: string,
	options: { body?: unknown; signal?: AbortSignal; start?: boolean } = {},
): Promise<unknown> {
	const start = options.start !== false
	// No token means browse was never set up: say so before touching the network.
	const auth = await token()
	await ensure(start)
	let unreachable = false
	let waiting = 0
	for (;;) {
		let response: Response
		try {
			response = await fetch(`${await endpoint()}${path}`, {
				method,
				headers: {
					authorization: `Bearer ${auth}`,
					'opencode-browser-client': CLIENT,
					// The relay stops the calls of a client process that is gone.
					'opencode-browser-client-pid': String(process.pid),
					...(options.body === undefined
						? {}
						: { 'content-type': 'application/json' }),
				},
				body:
					options.body === undefined ? undefined : JSON.stringify(options.body),
				signal: options.signal,
			})
		} catch (error) {
			if (options.signal?.aborted || unreachable || !refused(error)) throw error
			unreachable = true
			await ensure(start)
			continue
		}
		const body = (await response.json().catch(() => ({}))) as Record<
			string,
			unknown
		>
		if (response.ok) return body
		if (
			response.status === 503 &&
			(body.code === 'relay-starting' || body.code === 'relay-restarting') &&
			waiting++ < 30
		) {
			await Bun.sleep(100)
			await ensure(start)
			continue
		}
		throw new RelayError(
			typeof body.code === 'string' ? body.code : 'RELAY_ERROR',
			`browse relay answered ${response.status}: ${String(body.error ?? response.statusText)}`,
		)
	}
}

/** The connection was never made, so the relay cannot have run the request. */
function refused(error: unknown) {
	const code = (error as { code?: unknown }).code
	return code === 'ConnectionRefused' || code === 'ECONNREFUSED'
}

/**
 * Calls one browse tool. If this process dies mid-call, the relay notices the
 * dropped connection (and the gone client pid) and cancels the call itself.
 */
export async function callTool(
	name: string,
	args: Record<string, unknown>,
	signal?: AbortSignal,
	options: { start?: boolean } = {},
): Promise<ToolOutput> {
	return (await relay('POST', '/tools/call', {
		body: { name, arguments: args },
		signal,
		start: options.start,
	})) as ToolOutput
}

/** The relay's agent instructions and the `execute` tool's description. */
export async function guide() {
	const [{ instructions }, tools] = (await Promise.all([
		relay('GET', '/instructions'),
		relay('GET', '/tools'),
	])) as [{ instructions: string }, ToolSpec[]]
	return {
		instructions,
		execute: tools.find((tool) => tool.name === 'execute')?.description ?? '',
	}
}

/** Text of a tool result, joined. */
export function textOf(output: ToolOutput) {
	return output.content
		.filter((item) => item.type === 'text')
		.map((item) => item.text)
		.join('\n')
}
