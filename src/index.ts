import { compileDocs, defineArgc } from '@celados/argc'

import type { Providers } from './providers.ts'

import packageJson from '../package.json' with { type: 'json' }
import browseDoc from './docs/browse.md' with { type: 'text' }
import secondoDoc from './docs/secondo.md' with { type: 'text' }
import { outDir } from './wire.ts'

/** One root key of the router, loaded on first use. */
const load = (key: keyof typeof import('./router.ts').router) => async () =>
	(await import('./router.ts')).router[key]

const summary = (
	found: Providers,
) => `Drives UI that no connector, API or CLI exposes. UI automation is slow: prefer those whenever one can do the job.

Pick by whose window it is, then read its guide before the first call:

- A window of your own (a clean browser, a native app) that bothers nobody and can be filmed → \`exec\` and \`capture.*\`: \`secondo guide\`.${
	found.browse
		? `
- A web page in the user's own Chrome (their logins, extensions, open tabs) → \`browse.*\`: \`secondo @doc.peek browse.md\`, then \`secondo browse.guide\`.`
		: ''
}

Everywhere:

- Scripts go on stdin as the \`code\` field: \`secondo exec --code - <<'EOF'\` … \`EOF\`. Nothing to escape or indent.
- \`--session\` names the session (default \`default\`), which keeps its JavaScript and windows between calls; parallel agents pick distinct names.
- Images come back as \`image: <path>\` lines; read the file with your own image viewer.
- A failed script exits non-zero with \`$secondo.error.code: RUNTIME_ERROR\`. Killing the \`secondo\` process cancels its call.
- The user can take a window over at any time. The call then fails with \`USER_HAS_CONTROL\`: run \`secondo wait\`, look again, go on.
- \`secondo close\` ends the session and closes what it opened; \`secondo status\` shows what is open; \`secondo stop\` ends everything.${
	found.browse
		? `
- Permission prompts are answered automatically. Which actions need the user's confirmation is set by each guide; follow them.`
		: ''
}`

/** The whole CLI, for a Mac that has these providers. */
export const secondo = (found: Providers) =>
	defineArgc({
		name: 'secondo',
		version: packageJson.version,
		description: packageJson.description,
		summary: summary(found),
		// browse's own API docs stay live (`browse.guide`): it updates on its own.
		docs: compileDocs({
			'secondo.md': secondoDoc,
			...(found.browse && { 'browse.md': browseDoc }),
		}),
		// Long results (live guides, accessibility trees) spill here in full.
		output: { dir: () => outDir() },
		commands: {
			exec: load('exec'),
			wait: load('wait'),
			guide: load('guide'),
			capture: load('capture'),
			...(found.browse && { browse: load('browse') }),
			close: load('close'),
			status: load('status'),
			stop: load('stop'),
			'@browser': load('@browser'),
			'@session': load('@session'),
			'@daemon': load('@daemon'),
		},
	})
