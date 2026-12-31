import { dlopen, FFIType } from 'bun:ffi'

const CLOCK_UPTIME_RAW = 8

const clock =
	process.platform === 'darwin'
		? dlopen('libSystem.B.dylib', {
				clock_gettime_nsec_np: {
					args: [FFIType.i32],
					returns: FFIType.u64_fast,
				},
			}).symbols.clock_gettime_nsec_np
		: undefined

/**
 * Milliseconds on the Mac's host clock (`mach_absolute_time`): the one Secondo.app
 * stamps frames with and cua-driver reports `sent_at_us` on.
 */
export const hostMs = () =>
	// Only a Mac films; elsewhere the tests need any steady clock.
	clock ? Number(clock(CLOCK_UPTIME_RAW)) / 1e6 : performance.now()

/** Sleeps until a host time; rejects as soon as `signal` aborts. */
export async function until(at: number, signal: AbortSignal) {
	signal.throwIfAborted()
	const ms = at - hostMs()
	if (ms <= 0) return
	const { promise, resolve, reject } = Promise.withResolvers<void>()
	const timer = setTimeout(resolve, ms)
	const abort = () => reject(signal.reason)
	signal.addEventListener('abort', abort, { once: true })
	try {
		await promise
	} finally {
		clearTimeout(timer)
		signal.removeEventListener('abort', abort)
	}
}
