import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CACHE = join(homedir(), 'Library/Caches/ms-playwright')

/** For tests: Playwright's headless Chromium, when this machine has one. No window opens. */
export const headlessChromium = existsSync(CACHE)
	? [
			...new Bun.Glob(
				'chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell',
			).scanSync({
				cwd: CACHE,
				absolute: true,
				onlyFiles: false,
				throwErrorOnBrokenSymlink: false,
			}),
		].sort()[0]
	: undefined
