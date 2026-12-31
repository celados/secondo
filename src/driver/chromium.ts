import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { home } from '../wire.ts'
import { DriverError } from './errors.ts'

const FEED =
	'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json'
const BINARY =
	'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'

/**
 * Chrome for Testing, secondo's own copy: the one Chromium build that still loads
 * unpacked extensions, and never the browser the user works in. Fetched once;
 * delete `$SECONDO_HOME/chromium` to get a newer one. That takes minutes on a slow
 * line, so a call that ends does not end it, and the next one finds it further on.
 */
export async function chromium(
	signal: AbortSignal,
	print: (text: string) => void,
	progress?: Progress,
) {
	const root = join(home(), 'chromium')
	const [installed] = await readdir(root).then(
		(names) => names.filter((name) => /^\d/.test(name)).sort(byVersion),
		() => [] as string[],
	)
	if (installed) return join(root, installed, BINARY)

	print(
		'Fetching Chrome for Testing, about 200 MB, once for this Mac. If this call ends first it goes on in this session: open the window again.',
	)
	fetching ??= fetchChromium(root, progress).finally(
		() => (fetching = undefined),
	)
	const { promise: ended, reject } = Promise.withResolvers<never>()
	const end = () => reject(signal.reason)
	signal.addEventListener('abort', end, { once: true })
	try {
		return await Promise.race([fetching, ended])
	} finally {
		signal.removeEventListener('abort', end)
	}
}
let fetching: Promise<string> | undefined

/** Bytes received, and expected in all. */
type Progress = (received: number, expected: number) => void

async function fetchChromium(root: string, progress?: Progress) {
	const platform = process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
	await mkdir(root, { recursive: true, mode: 0o700 })
	const work = await mkdtemp(join(root, '.fetch-'))
	try {
		const { version, url } = await latest(platform)
		const zip = join(work, 'chrome.zip')
		const response = await fetch(url)
		if (!response.ok) throw new Error(`${url}: ${response.status}`)
		const expected = Number(response.headers.get('content-length'))
		const file = Bun.file(zip).writer()
		let received = 0
		for await (const chunk of response.body!) {
			await file.write(chunk)
			await file.flush()
			progress?.((received += chunk.length), expected)
		}
		await file.end()
		if (expected && received !== expected)
			throw new Error(`${url} broke off after ${received} bytes`)
		// ditto keeps what the app's signature covers.
		const ditto = Bun.spawn(['/usr/bin/ditto', '-xk', zip, work], {
			stdio: ['ignore', 'ignore', 'pipe'],
		})
		if (await ditto.exited)
			throw new Error(await new Response(ditto.stderr).text())
		await rename(join(work, `chrome-${platform}`), join(root, version)).catch(
			async (error) => {
				// Another session fetched the same one first.
				if (!(await readdir(root)).includes(version)) throw error
			},
		)
		return join(root, version, BINARY)
	} catch (error) {
		throw new DriverError(
			'BROWSER_DOWNLOAD_FAILED',
			`Cannot fetch Chrome for Testing: ${error instanceof Error ? error.message : String(error)}`,
		)
	} finally {
		await rm(work, { recursive: true, force: true })
	}
}

async function latest(platform: string) {
	const feed = (await (await fetch(FEED)).json()) as {
		channels: {
			Stable: {
				version: string
				downloads: { chrome: { platform: string; url: string }[] }
			}
		}
	}
	const { version, downloads } = feed.channels.Stable
	const build = downloads.chrome.find((item) => item.platform === platform)
	if (!build) throw new Error(`no build for ${platform}`)
	return { version, url: build.url }
}

/** Newest first. */
const byVersion = (a: string, b: string) =>
	b.localeCompare(a, 'en', { numeric: true })
