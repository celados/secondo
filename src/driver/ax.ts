import type { Cdp } from './cdp.ts'

type AXValue = { value?: unknown }
type AXNode = {
	nodeId: string
	ignored: boolean
	role?: AXValue
	name?: AXValue
	value?: AXValue
	description?: AXValue
	properties?: { name: string; value: AXValue }[]
	childIds?: string[]
	parentId?: string
	backendDOMNodeId?: number
}

/** One thing on the page, as assistive technology sees it. */
export type PageNode = {
	/** Its DOM node; `ref` in a target. */
	id: number
	role: string
	name: string
	value?: string
	state: string[]
	depth: number
}

const SHOWN_STATES = [
	'disabled',
	'checked',
	'pressed',
	'expanded',
	'selected',
	'focused',
	'required',
]
/** Say nothing on their own; their children stand in for them. */
const SILENT = new Set([
	'none',
	'generic',
	'InlineTextBox',
	'RootWebArea',
	'LineBreak',
	'ListMarker',
])

const text = (value: AXValue | undefined) =>
	typeof value?.value === 'string' || typeof value?.value === 'number'
		? String(value.value).replaceAll(/\s+/g, ' ').trim()
		: ''

/** Every frame's accessibility tree as one list, in document order. */
export async function readPage(cdp: Cdp, sessionId: string) {
	type Frame = { frame: { id: string }; childFrames?: Frame[] }
	const { frameTree } = await cdp.send<{ frameTree: Frame }>(
		'Page.getFrameTree',
		{},
		sessionId,
	)
	const frames: string[] = []
	const collect = (tree: Frame) => {
		frames.push(tree.frame.id)
		tree.childFrames?.forEach(collect)
	}
	collect(frameTree)
	const trees = await Promise.all(
		frames.map((frameId) =>
			cdp
				.send<{ nodes: AXNode[] }>(
					'Accessibility.getFullAXTree',
					{ frameId },
					sessionId,
				)
				// A frame that went away between the two calls.
				.catch(() => ({ nodes: [] as AXNode[] })),
		),
	)
	return trees.flatMap(({ nodes }) => flatten(nodes))
}

/** One element's accessible name; empty when it has none. */
export async function nameOf(cdp: Cdp, sessionId: string, id: number) {
	const { nodes } = await cdp.send<{ nodes: AXNode[] }>(
		'Accessibility.getPartialAXTree',
		{ backendNodeId: id, fetchRelatives: false },
		sessionId,
	)
	return text(nodes[0]?.name)
}

function flatten(nodes: AXNode[]): PageNode[] {
	const byId = new Map(nodes.map((node) => [node.nodeId, node]))
	const out: PageNode[] = []
	const walk = (node: AXNode, depth: number, within: string) => {
		const role = text(node.role)
		const name = text(node.name)
		// A button's own words are already its name.
		const repeats = role === 'StaticText' && within.includes(name)
		const shown =
			!node.ignored &&
			!SILENT.has(role) &&
			node.backendDOMNodeId !== undefined &&
			!repeats &&
			(name !== '' || role !== 'StaticText')
		if (shown) {
			const value = text(node.value)
			out.push({
				id: node.backendDOMNodeId!,
				role: role === 'StaticText' ? 'text' : role,
				name,
				...(value && value !== name ? { value } : {}),
				state: (node.properties ?? [])
					.filter(
						({ name, value }) =>
							SHOWN_STATES.includes(name) &&
							value.value !== undefined &&
							(value.value !== false || name === 'expanded') &&
							value.value !== 'false',
					)
					.map(({ name, value }) =>
						value.value === true || value.value === 'true'
							? name
							: `${name}=${String(value.value)}`,
					),
				depth,
			})
		}
		for (const id of node.childIds ?? []) {
			const child = byId.get(id)
			if (child)
				walk(child, shown ? depth + 1 : depth, shown && name ? name : within)
		}
	}
	const root = nodes.find((node) => node.parentId === undefined)
	if (root) walk(root, 0, '')
	return out
}

export const describeNode = (node: PageNode) =>
	[
		node.role,
		node.name && JSON.stringify(node.name),
		node.value !== undefined && `value=${JSON.stringify(node.value)}`,
		...node.state,
		`[ref=${node.id}]`,
	]
		.filter(Boolean)
		.join(' ')
