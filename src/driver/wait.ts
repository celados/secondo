import { DriverError } from './errors.ts'
import { hostMs, until } from './host-clock.ts'

/** How long a target of an action may take to show up. */
export const FIND_MS = 5_000

/** Tries again while the target is not there, or not alone, up to `timeoutMs`. */
export async function eventually<T>(
	attempt: () => Promise<T>,
	signal: AbortSignal,
	timeoutMs: number,
): Promise<T> {
	const deadline = hostMs() + timeoutMs
	for (;;) {
		try {
			return await attempt()
		} catch (error) {
			if (
				!(error instanceof DriverError) ||
				!RETRIED.has(error.code) ||
				hostMs() > deadline
			)
				throw error
		}
		await until(hostMs() + 100, signal)
	}
}
const RETRIED = new Set(['TARGET_NOT_FOUND', 'TARGET_AMBIGUOUS', 'NO_PAGE'])
