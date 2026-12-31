/** An error the agent can act on; `code` is UPPER_SNAKE. */
export class DriverError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message)
		this.name = code
	}
}

/** Nothing or too much matched: the candidates let the agent say it better. */
export function notOne(
	wanted: string,
	matches: readonly string[],
	all: readonly string[],
): DriverError {
	const list = (items: readonly string[]) =>
		items
			.slice(0, 12)
			.map((item) => `\n  ${item}`)
			.join('') + (items.length > 12 ? `\n  … ${items.length - 12} more` : '')
	return matches.length
		? new DriverError(
				'TARGET_AMBIGUOUS',
				`${matches.length} match ${wanted}; name one by its ref or a longer name:${list(matches)}`,
			)
		: new DriverError(
				'TARGET_NOT_FOUND',
				`Nothing matches ${wanted}.${all.length ? ` There is:${list(all)}` : ' There is nothing to act on here.'}`,
			)
}

/**
 * The one item named `name`: exact first, then ignoring case, then as a part.
 * Of several, the only preferred one wins: a link over the heading inside it.
 */
export function pick<T>(
	items: readonly T[],
	name: string,
	by: {
		label: (item: T) => string
		describe: (item: T) => string
		prefer?: (item: T) => boolean
		wanted: string
	},
): T {
	const lower = name.toLowerCase()
	for (const same of [
		(text: string) => text === name,
		(text: string) => text.toLowerCase() === lower,
		(text: string) => text.toLowerCase().includes(lower),
	]) {
		const found = items.filter((item) => same(by.label(item).trim()))
		const preferred = by.prefer ? found.filter(by.prefer) : []
		const [one, another] = preferred.length ? preferred : found
		if (one && another === undefined) return one
		if (one) throw notOne(by.wanted, found.map(by.describe), [])
	}
	throw notOne(by.wanted, [], items.map(by.describe))
}
