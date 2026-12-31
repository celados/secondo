import type { NativeTarget } from './native.ts'
import type { PageTarget } from './page.ts'

/** What an action is, for the person watching the menu bar. */
export type Verb =
	| 'click'
	| 'hover'
	| 'drag'
	| 'type'
	| 'press'
	| 'fill'
	| 'select'
	| 'scroll'
	| 'wait'
	| 'open'
	| 'answer'
	| 'look'

/**
 * One action, by its kind and the name of the control. Never what is typed, the
 * key pressed or the option chosen: codes and passwords go into ordinary fields.
 */
export type Doing = { verb: Verb; name?: string }

export function doing(verb: Verb, target?: PageTarget | NativeTarget): Doing {
	const name = nameOf(target)
	return { verb, ...(name && { name: name.slice(0, 80) }) }
}

function nameOf(target?: PageTarget | NativeTarget): string | undefined {
	if (typeof target !== 'object') return target
	if ('in' in target) return nameOf(target.in)
	if ('tab' in target) return target.tab
	if ('tabGroup' in target) return target.tabGroup
	// It may have been found by what it holds.
	if ('control' in target) return undefined
	if ('role' in target) return target.name
	// By ref, by css or by place: the page says its name on the way there.
	return undefined
}
