import {
	defineBase,
	defineRouter,
	domainError,
	group,
	inputError,
	raw,
} from '@celados/argc'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import * as v from 'valibot'

import type { CaptureAction } from './driver/sessions.ts'
import type { CallOutput, Request } from './wire.ts'

import * as browse from './browse/browse.ts'
import { RelayError } from './browse/relay.ts'
import { captureCaller } from './caller.ts'
import { finishedCapture, isFinished } from './capture/finished.ts'
import { CaptureError } from './capture/recording.ts'
import { DaemonError, request } from './client.ts'
import { serve } from './daemon.ts'
import { appStatus } from './driver/app.ts'
import { chromium } from './driver/chromium.ts'
import { serveSession } from './driver/session.ts'
import { browseGuide, ownGuide } from './guides.ts'
import { detect } from './providers.ts'

const session = v.optional(
	v.pipe(
		v.string(),
		// Also a folder's name.
		v.regex(/^[^\s./\\:-][^\s/\\:]*$/),
		v.description(
			'Session name, in the user’s language: they see it in the menu bar. Each session has its own JavaScript state and windows; parallel agents use distinct names',
		),
	),
	'default',
)

const code = v.pipe(v.string(), v.minLength(1))
const timeout_ms = v.optional(v.pipe(v.number(), v.integer(), v.minValue(1)))

const baseRaw = defineBase({
	jsonSchema: toStandardJsonSchema,
	mapError: (error) =>
		error instanceof RelayError ||
		error instanceof DaemonError ||
		error instanceof CaptureError
			? domainError(error.code, error.message)
			: undefined,
})

function ensureTrailingNewline<T>(value: T): T {
	if (typeof value === 'string' && value.length > 0 && !value.endsWith('\n')) {
		return `${value}\n` as T
	}
	return value
}

/**
 * Unified output layer: every non-empty plain-text command result terminates
 * with a trailing newline so chained shell commands never glue onto the same line.
 */
function withTrailingNewline<B extends typeof baseRaw>(builder: B): B {
	return {
		input(fields: Parameters<B['input']>[0]) {
			return withTrailingNewline(builder.input(fields) as unknown as B)
		},
		provide(fn: Parameters<B['provide']>[0]) {
			return withTrailingNewline(builder.provide(fn) as unknown as B)
		},
		command(spec: unknown, handler: (args: unknown) => unknown) {
			return (
				builder.command as (
					spec: unknown,
					handler: (args: unknown) => unknown,
				) => unknown
			)(spec, async (args: unknown) =>
				ensureTrailingNewline(await handler(args)),
			)
		},
	} as unknown as B
}

const base = withTrailingNewline(baseRaw)
const sessionCmd = base.input({ session })

const runtimeError = (text: string) =>
	domainError(
		'RUNTIME_ERROR',
		text.trim() || 'Runtime reported an error without output.',
	)

function print(output: CallOutput) {
	if (output.isError) throw runtimeError(output.text)
	return output.text
}

const capture = (session: string, work: CaptureAction) =>
	request({ op: 'capture', session, work })

/** A side that has nothing running answers without starting it; a failure is data. */
async function settle<T>(task: Promise<T>) {
	try {
		return await task
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) }
	}
}

/**
 * What the daemon says of its sessions, `none` when it does not run, and what
 * the browse relay says of its own, where browse is.
 */
async function everywhere<T extends object>(
	ask: Request,
	none: T,
	relay: () => Promise<unknown>,
) {
	const own = ((await request(ask, { start: false })) ?? none) as T
	return {
		...own,
		...(detect().browse && { browse: await settle(relay()) }),
	}
}

export const router = defineRouter({
	exec: sessionCmd.command(
		{
			description:
				'Run JavaScript with `secondo`, `capture` and `sleep` in the session’s REPL; images print as `image: <path>`',
			input: v.object({
				code,
				timeout_ms: v.optional(
					v.pipe(
						v.number(),
						v.integer(),
						v.minValue(1),
						v.description('The script is cancelled after this long'),
					),
					300_000,
				),
			}),
			stdin: 'code',
			examples: [
				"secondo exec --code - <<'EOF'\nconst app = await secondo.open({ browser: { urls: ['https://example.com'] } })\nawait app.snapshot()\nEOF",
			],
		},
		async ({ input: { session, code, timeout_ms } }) =>
			print(
				(await request({
					op: 'exec',
					session,
					code,
					timeoutMs: timeout_ms,
					caller: captureCaller(),
				})) as CallOutput,
			),
	),
	wait: sessionCmd.command(
		{
			description:
				'After `USER_HAS_CONTROL`: wait until the user hands the window back',
			input: v.object({
				timeout_ms: v.optional(
					v.pipe(
						v.number(),
						v.integer(),
						v.minValue(1),
						v.description(
							'Answer `control: user` after this long; then wait again',
						),
					),
					300_000,
				),
			}),
		},
		({ input: { session, timeout_ms } }) =>
			request({ op: 'wait', session, timeoutMs: timeout_ms }),
	),
	guide: base.command(
		{
			description:
				'Print the whole API of `exec` and `capture.*`: opening, targets, acting, filming',
		},
		() => ownGuide(),
	),
	browse: group(
		{
			description:
				'The user’s own Chrome-family browser through the browse relay and extension',
		},
		{
			exec: sessionCmd.command(
				{
					description:
						'Run JavaScript with a Playwright-style `page` in the session’s tab; images print as `image: <path>`',
					input: v.object({
						code,
						tab: v.optional(
							v.pipe(
								v.union([v.pipe(v.number(), v.integer()), v.string()]),
								v.description(
									'Tab to run in, by id from a result or `browse.tabs`; defaults to the tab the session’s last call ended in. Exclusive with `browser`',
								),
							),
						),
						browser: v.optional(
							v.pipe(
								v.string(),
								v.minLength(1),
								v.description(
									'Connected browser (a Chrome profile) to work in, by the id or name `secondo status` lists; the session opens a tab there unless its tab is already in it. Defaults to the first connected one. Exclusive with `tab`',
								),
							),
						),
						timeout_ms,
					}),
					stdin: 'code',
					examples: [
						"secondo browse.exec --code - <<'EOF'\nawait page.goto('https://example.com')\nreturn await snapshot()\nEOF",
					],
				},
				async ({ input: { session, ...args }, io }) => {
					if (args.tab !== undefined && args.browser !== undefined)
						throw inputError(
							'INVALID_INPUT',
							'Pass `tab` or `browser`, not both: a tab already belongs to one browser',
							{ hint: 'secondo browse.exec --help' },
						)
					const output = await browse.exec(session, args, io.signal)
					if (output.isError) throw runtimeError(output.text)
					return output.text
				},
			),
			tabs: base.command(
				{
					description:
						'List the agent tabs and the tabs the user lent, with their ids, urls and windows',
				},
				() => browse.tabs(),
			),
			guide: base.command(
				{
					description:
						'Print the browse relay’s live docs: `page`, `snapshot()`, `ref()`, `handoff()`',
				},
				() => browseGuide(),
			),
		},
	),
	capture: group(
		{
			description: 'Film the session’s window; also `capture` inside `exec`',
		},
		{
			start: sessionCmd.command(
				{
					description: 'Start filming the window the session opened last',
					input: v.object({
						label: v.optional(v.pipe(v.string(), v.maxLength(200))),
						fps: v.optional(v.picklist([30, 60])),
					}),
				},
				({ input: { session, ...options } }) =>
					capture(session, { action: 'start', options }),
			),
			mark: sessionCmd.command(
				{
					description: 'Name this moment of the recording',
					input: v.object({
						name: v.pipe(v.string(), v.minLength(1)),
						note: v.optional(v.string()),
					}),
				},
				({ input: { session, name, note } }) =>
					capture(session, { action: 'mark', name, note }),
			),
			pause: sessionCmd.command(
				{
					description: 'Stop filming for now; paused time is not in the video',
				},
				({ input: { session } }) => capture(session, { action: 'pause' }),
			),
			resume: sessionCmd.command(
				{ description: 'Go on filming' },
				({ input: { session } }) => capture(session, { action: 'resume' }),
			),
			stop: sessionCmd.command(
				{
					description:
						'End the recording; `capture.wait` gives the finished bundle',
				},
				({ input: { session } }) => capture(session, { action: 'stop' }),
			),
			wait: sessionCmd.command(
				{
					description:
						'Wait until the bundle is written and checked; prints its manifest, folder and warnings',
					input: v.object({
						id: v.optional(
							v.pipe(
								v.string(),
								v.description(
									'A finished recording, also of a session that is closed; defaults to the session’s own',
								),
							),
						),
					}),
				},
				async ({ input: { session, id } }) =>
					id && (await isFinished(id))
						? finishedCapture(id)
						: capture(session, { action: 'wait', capture: id }),
			),
		},
	),
	close: sessionCmd.command(
		{
			description:
				'End the session: drop its JavaScript state and close the windows and tabs it opened; a recording is finished first',
		},
		({ input: { session } }) =>
			everywhere({ op: 'close', session }, { closed: false }, () =>
				browse.close(session),
			),
	),
	status: base.command(
		{
			description:
				'List open sessions, and Secondo.app with its two macOS permissions',
			visibility: 'fold',
		},
		async () => ({
			...(await everywhere({ op: 'status' }, { sessions: [] }, browse.status)),
			app: await settle(appStatus()),
		}),
	),
	stop: base.command(
		{
			description: 'Close every session, and stop the daemon',
			visibility: 'fold',
		},
		() => everywhere({ op: 'stop' }, { stopped: false }, browse.closeAll),
	),
	'@browser': raw(
		{
			description:
				'Fetch the isolated browser for Secondo.app, printing bytes received and expected',
			visibility: 'hidden',
		},
		async ({ signal }) => {
			let said = 0
			await chromium(
				signal,
				() => {},
				(received, expected) => {
					// A line each half megabyte is as fine as a progress bar shows.
					if (received - said < 500_000 && received !== expected) return
					said = received
					process.stdout.write(`${received} ${expected}\n`)
				},
			)
			return 0
		},
	),
	'@session': raw(
		{
			description: 'Run one session for the daemon',
			visibility: 'hidden',
		},
		({ argv: [name] }) => serveSession(name ?? 'default'),
	),
	'@daemon': raw(
		{
			description: 'Run the background secondo daemon',
			visibility: 'hidden',
		},
		async () => {
			await serve()
			return 0
		},
	),
})
