import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const SHOT_RETENTION_MS = 24 * 60 * 60_000

const extensions: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
}

let count = 0

/** Saves a base64 image under `<shots>/<session>/` and returns its path. */
export async function saveShot(
	shotsDir: string,
	session: string,
	image: { data: string; mimeType: string },
) {
	const dir = join(shotsDir, session)
	await mkdir(dir, { recursive: true })
	const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
	const file = join(
		dir,
		`${stamp}-${process.pid}-${++count}.${extensions[image.mimeType] ?? 'bin'}`,
	)
	await writeFile(file, Buffer.from(image.data, 'base64'))
	return file
}

/** Removes per-session screenshot directories older than 24 h unless active. */
export async function pruneShots(
	root: string,
	active: { has(name: string): boolean } = new Set<string>(),
	now = Date.now(),
) {
	const cutoff = now - SHOT_RETENTION_MS
	for (const dir of await readdir(root).catch(() => [] as string[])) {
		if (active.has(dir)) continue
		const path = join(root, dir)
		const info = await stat(path).catch(() => undefined)
		if (info && info.mtimeMs < cutoff)
			await rm(path, { recursive: true, force: true })
	}
}
