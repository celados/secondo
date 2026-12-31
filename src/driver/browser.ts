import type { Readable, Writable } from 'node:stream'

import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { Cdp } from './cdp.ts'

type BrowserOptions = {
	/** The browser binary inside its .app. */
	executable: string
	urls: string[]
	/** Unpacked extension folders. */
	extensions?: string[]
	size: { width: number; height: number }
	/** Top-left of the window, in global points. */
	position?: { x: number; y: number }
	/** Where the throwaway profile goes. */
	profiles: string
}

/**
 * A Chromium of its own: a new profile each time, its own process, no window
 * until it can open one without taking the front. Everything Chromium would
 * otherwise put in the picture or in the way is dealt with at launch.
 */
export class IsolatedBrowser {
	private constructor(
		readonly process: ChildProcess,
		readonly exited: Promise<void>,
		readonly cdp: Cdp,
		private readonly profile: string,
	) {}

	get pid() {
		return this.process.pid!
	}

	static async launch(options: BrowserOptions) {
		await mkdir(options.profiles, { recursive: true, mode: 0o700 })
		const profile = await mkdtemp(join(options.profiles, 'chromium-'))
		const { width, height } = options.size
		const { x, y } = options.position ?? { x: 0, y: 0 }
		const process = spawn(
			options.executable,
			[
				`--user-data-dir=${profile}`,
				'--remote-debugging-pipe',
				'--no-first-run',
				// No “Sign in to Chromium?” button, which folds away in mid-film.
				'--allow-browser-signin=false',
				'--no-default-browser-check',
				// The first window comes from Target.createTarget, which can leave the
				// front app alone; Chromium's own startup window cannot.
				'--no-startup-window',
				`--window-size=${width},${height}`,
				`--window-position=${x},${y}`,
				// Asking for the keychain password blocks every network request.
				'--use-mock-keychain',
				// No “controlled by automated test software” or “for testing” bar.
				'--test-type',
				// A covered window keeps painting, as long as Secondo.app keeps it awake. Not
				// --disable-frame-rate-limit instead: without one an animated page paints
				// hundreds of frames a second, and the picture falls seconds behind.
				'--disable-backgrounding-occluded-windows',
				'--disable-renderer-backgrounding',
				// Every frame of a page in one process: one DevTools session reads them all.
				// The profile is new and thrown away, so there is nothing to isolate from.
				'--disable-site-isolation-trials',
				'--disable-background-timer-throttling',
				'--disable-features=Translate,TranslateUI,CalculateNativeWinOcclusion,MediaRouter,IsolateOrigins,site-per-process',
				'--deny-permission-prompts',
				...(options.extensions?.length
					? [
							`--load-extension=${options.extensions.map((path) => resolve(path)).join(',')}`,
						]
					: []),
			],
			{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
		)
		const exited = new Promise<void>((resolve) => {
			process.once('exit', () => resolve())
			process.once('error', () => resolve())
		})
		const cdp = new Cdp(
			process.stdio[3] as Writable,
			process.stdio[4] as Readable,
		)
		const browser = new IsolatedBrowser(process, exited, cdp, profile)
		void exited.then(() => cdp.close())
		try {
			await cdp.send('Target.setDiscoverTargets', { discover: true })
			for (const [index, url] of options.urls.entries())
				await cdp.send('Target.createTarget', {
					url,
					// One window, the rest are its tabs; the first tab stays in view.
					newWindow: index === 0,
					background: true,
					...(index === 0 ? { width, height, left: x, top: y } : {}),
				})
			return browser
		} catch (error) {
			await browser.close()
			throw error
		}
	}

	async close() {
		// Asked first, so extensions and pages get their unload; the pipe ends it anyway.
		await Promise.race([
			this.cdp.send('Browser.close').catch(() => {}),
			Bun.sleep(2_000),
		])
		this.cdp.close()
		const exited = await Promise.race([
			this.exited.then(() => true),
			Bun.sleep(3_000).then(() => false),
		])
		if (!exited) this.process.kill('SIGKILL')
		await this.exited
		await rm(this.profile, { recursive: true, force: true })
	}
}
