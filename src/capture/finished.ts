import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { capturesDir } from '../wire.ts'
import { readManifest } from './bundle.ts'
import { CaptureError, type Finished, RESULT } from './recording.ts'

/** Whether its folder already says how it ended. */
export const isFinished = (id: string) =>
	Bun.file(join(capturesDir(), id, RESULT)).exists()

/** A recording from its folder alone: the process that made it may be gone. */
export async function finishedCapture(id: string) {
	const dir = join(capturesDir(), id)
	if (!/^cap_\w+$/.test(id) || !(await readdir(dir).catch(() => undefined)))
		throw new CaptureError('NO_CAPTURE', `There is no recording ${id}.`)
	const told = await readFile(join(dir, RESULT), 'utf8').then(
		(text) => JSON.parse(text) as Finished,
		() => undefined,
	)
	const manifest = await readManifest(dir)
	// Written by Secondo.app where the script did not respond.
	if (!manifest && told?.code === 'STOPPED_BY_USER')
		throw new CaptureError(
			told.code,
			`The user stopped recording ${id}. The video up to there is in ${dir}, without its events. Ask before filming again.`,
		)
	if (!manifest)
		throw new CaptureError(
			'CAPTURE_FAILED',
			told?.error ?? 'What was filming it ended before it was finished.',
		)
	return { ...manifest, dir, warnings: told?.warnings ?? [] }
}
