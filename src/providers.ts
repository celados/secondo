import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Other products secondo can drive a Mac through. One that is not here is not
 * mentioned anywhere: no command, help, document or status line names it.
 */
export type Providers = { browse: boolean }

/**
 * Also where browse's installer puts it, which an app's PATH lacks. Never the
 * system's own: Debian's `/usr/bin/browse` is `xdg-open`.
 */
export const browseCli = () =>
	Bun.which('browse', {
		PATH: [
			...(process.env.PATH ?? '').split(':'),
			join(process.env.HOME ?? homedir(), '.local/bin'),
		]
			.filter((dir) => dir !== '/usr/bin' && dir !== '/bin')
			.join(':'),
	})

/** Files only, looked at on every start: a provider that is broken is still here, and says why. */
export const detect = (): Providers => ({
	browse: browseCli() !== null,
})
