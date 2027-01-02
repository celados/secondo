import * as relay from './browse/relay.ts'
import ownDoc from './docs/secondo.md' with { type: 'text' }

/** Ours, so it is the document itself. */
export const ownGuide = () => ownDoc.replace(/^---\n[\s\S]*?\n---\n+/, '')

/**
 * The browse relay's instructions and `execute` tool doc, mapped onto secondo's
 * commands. Read live: browse updates on its own, so a build never freezes them.
 */
export async function browseGuide() {
	const guide = await relay.guide()
	return [
		'# Relay documentation',
		'Read live from the browse relay. `execute` is `secondo browse.exec` (its `tab` is `--tab`, and secondo continues in the session’s last tab when you leave it out); the `tabs` tool is `secondo browse.tabs` or `browse.tabs()` inside the script; `status` is `secondo status`.',
		'Note: `page.addInitScript()` and `context.addInitScript()` are not supported in `browse.exec`, and `page.evaluate()` runs in the extension’s isolated world (it cannot intercept main-world globals or run before page scripts). Use `secondo exec` when you need main-world evaluation or pre-navigation control.',
		guide.instructions,
		'## `secondo browse.exec`',
		guide.execute,
	].join('\n\n')
}
