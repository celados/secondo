import {
	ArgcError,
	createClient,
	DOC_INDEX_VERSION,
	verify,
} from '@celados/argc'
import { verifyDocs } from '@celados/argc/verify'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Providers } from './providers.ts'

import { secondo } from './index.ts'
import { router } from './router.ts'

// The release artifact, a private build of it: never the shared
// dist/secondo another process may be running.
const ROOT = join(import.meta.dir, '..')
const buildDir = mkdtempSync(join(tmpdir(), 'secondo-build-'))
const ENTRY = join(buildDir, 'secondo')
// An empty home: commands that must not start a daemon find none.
const home = await mkdtemp(join(tmpdir(), 'secondo-cli-'))

beforeAll(() => {
	const build = Bun.spawnSync(
		[process.execPath, 'x', 'vp', 'build', '--outDir', buildDir],
		{ cwd: ROOT },
	)
	if (build.exitCode !== 0)
		throw new Error(
			`vp build failed:\n${build.stdout.toString()}\n${build.stderr.toString()}`,
		)
}, 60_000)

afterAll(async () => {
	await rm(buildDir, { recursive: true, force: true })
	await rm(home, { recursive: true, force: true })
})

/** A Mac with these providers: the files secondo looks for, and nothing that runs. */
async function mac(found: Providers) {
	const dir = await mkdtemp(join(home, 'mac-'))
	await mkdir(join(dir, '.local/bin'), { recursive: true })
	if (found.browse)
		await writeFile(join(dir, '.local/bin/browse'), '', { mode: 0o755 })
	return {
		HOME: dir,
		PATH: '/usr/bin:/bin',
		SECONDO_HOME: home,
		OPENCODE_BROWSER_HOME: home,
		// No relay answers here and none can start.
		OPENCODE_BROWSER_PORT: '1',
	}
}
const WITH_BROWSE = { browse: true }

async function runOn(found: Providers, ...args: string[]) {
	const proc = Bun.spawn([process.execPath, 'run', ENTRY, ...args], {
		stderr: 'pipe',
		env: await mac(found),
	})
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	])
	return { stdout, stderr, exitCode }
}
const run = (...args: string[]) => runOn(WITH_BROWSE, ...args)

test('router schema, positionals, and examples pass verify()', async () => {
	const result = await verify(router, { name: 'secondo' })
	expect(result.commands).toBe(15)
})

for (const found of [WITH_BROWSE, { browse: false }])
	test(`compiled doc index is v2 and passes verifyDocs(): ${JSON.stringify(found)}`, async () => {
		const app = secondo(found)
		const index = await app.docIndex()
		expect(DOC_INDEX_VERSION).toBe(2)
		expect(index.version).toBe(DOC_INDEX_VERSION)
		const files: Record<string, string> = {
			'secondo.md': await readFile(join(ROOT, 'src/docs/secondo.md'), 'utf8'),
			...(found.browse && {
				'browse.md': await readFile(join(ROOT, 'src/docs/browse.md'), 'utf8'),
			}),
		}
		const violations = await verifyDocs({ files, index, cli: 'secondo' })
		expect(violations).toEqual([])
	})

for (const found of [WITH_BROWSE, { browse: false }])
	test(`names browse only where it is: ${JSON.stringify(found)}`, async () => {
		const said = await Promise.all(
			[
				['--help'],
				['@doc.list'],
				['@doc.toc', 'commands.md'],
				[
					'@doc.peek',
					'commands.md::{exec,wait,guide,capture,close,status,stop}',
				],
				['guide'],
				['status'],
				['close'],
				['stop'],
				['nothing'],
			].map((args) => runOn(found, ...args)),
		)
		const text = said.map(({ stdout, stderr }) => stdout + stderr).join('\n')
		expect(/browse\b/i.test(text)).toBe(found.browse)

		for (const [name, here] of Object.entries(found)) {
			const { stdout, exitCode } = await runOn(found, name, '--help')
			expect(exitCode).toBe(here ? 0 : 64)
			if (!here) expect(stdout).toContain('UNKNOWN_COMMAND')
			const doc = await runOn(found, '@doc.peek', `${name}.md`)
			expect(doc.exitCode === 0).toBe(here)
		}
	}, 30_000)

test('--help lists core commands, folding maintenance and hiding @daemon', async () => {
	const { stdout, stderr, exitCode } = await run('--help')
	expect(exitCode, stderr).toBe(0)
	for (const name of [
		'exec',
		'guide',
		'browse.exec',
		'browse.tabs',
		'browse.guide',
		'close',
	])
		expect(stdout).toContain(`- \`${name}\` — `)
	expect(stdout).toContain('`status`, `stop` (folded)')
	expect(stdout).not.toContain('@daemon')
	expect(stdout).not.toMatch(/@skill|@schema/)
})

test('exec commands document their stdin script field', async () => {
	for (const name of ['exec', 'browse.exec']) {
		const { stdout, exitCode } = await run(name, '--help')
		expect(exitCode).toBe(0)
		expect(stdout).toContain('`code: string` (stdin: `--code -`)')
		expect(stdout).toContain(`secondo ${name} --code - <<'EOF'`)
	}
})

test('a usage error is one $secondo header on stdout with exit 64', async () => {
	const { stdout, stderr, exitCode } = await run('browse.exce')
	expect(exitCode).toBe(64)
	expect(stderr).toBe('')
	expect(Bun.YAML.parse(stdout)).toMatchObject({
		$secondo: {
			error: { code: 'UNKNOWN_COMMAND', did_you_mean: 'browse.exec' },
		},
	})
})

test('browse.exec --tab with --browser is an input error: exit 64 on stdout', async () => {
	const { stdout, stderr, exitCode } = await run(
		'browse.exec',
		'--tab',
		'1',
		'--browser',
		'work',
		'--code',
		'1',
	)
	expect(exitCode).toBe(64)
	expect(stderr).toBe('')
	expect(Bun.YAML.parse(stdout)).toMatchObject({
		$secondo: { error: { code: 'INVALID_INPUT' } },
	})
})

test('--session rejects dot and parent-directory traversal names', async () => {
	for (const bad of ['.', '..', '.hidden', 'a/../b', 'a b']) {
		const { stdout, stderr, exitCode } = await run(
			'browse.exec',
			'--session',
			bad,
			'--code',
			'1',
		)
		expect(exitCode, `session=${bad}`).toBe(64)
		expect(stderr).toBe('')
		expect(Bun.YAML.parse(stdout)).toMatchObject({
			$secondo: { error: { code: 'INVALID_INPUT' } },
		})
	}
})

test('status and stop start neither the daemon nor the browse relay', async () => {
	const { stdout } = await run('status')
	expect(stdout).toContain('sessions: []')
	expect(stdout).toContain('browse:')
	expect((await run('stop')).stdout).toContain('stopped: false')
	expect(existsSync(join(home, 'daemon.log'))).toBe(false)
})

test('browse.exec without its extension set up is a domain error naming the fix', async () => {
	const { stderr, exitCode } = await run('browse.exec', '--code', 'return 1')
	expect(exitCode).toBe(1)
	expect(Bun.YAML.parse(stderr)).toMatchObject({
		$secondo: { error: { code: 'BROWSE_MISSING', retryable: false } },
	})
})

test('exec requires code', async () => {
	let caught: unknown
	try {
		await createClient(router).exec({} as never)
	} catch (error) {
		caught = error
	}
	expect(caught).toBeInstanceOf(ArgcError)
})

test(
	'@daemon raw command serves status and exits cleanly on stop',
	async () => {
		const daemonHome = await mkdtemp(join(tmpdir(), 'secondo-daemon-cli-'))
		const daemonEnv = {
			...process.env,
			SECONDO_HOME: daemonHome,
			OPENCODE_BROWSER_HOME: daemonHome,
			OPENCODE_BROWSER_PORT: '1',
		}
		const daemon = Bun.spawn(['bun', 'run', ENTRY, '@daemon'], {
			stdout: 'ignore',
			stderr: 'pipe',
			env: daemonEnv,
		})
		try {
			const deadline = Date.now() + 15_000
			let statusOut = ''
			while (Date.now() < deadline) {
				const proc = Bun.spawn(['bun', 'run', ENTRY, 'status'], {
					stderr: 'pipe',
					env: daemonEnv,
				})
				const settled = await Promise.race([
					proc.exited.then(() => true),
					Bun.sleep(5_000).then(() => false),
				])
				if (!settled) {
					proc.kill()
					await proc.exited
					continue
				}
				statusOut = await new Response(proc.stdout).text()
				if (statusOut.includes('sessions:')) break
				await Bun.sleep(50)
			}
			expect(statusOut).toContain('sessions: []')

			const stopProc = Bun.spawn(['bun', 'run', ENTRY, 'stop'], {
				stderr: 'pipe',
				env: daemonEnv,
			})
			const [stopOut, stopErr, stopCode] = await Promise.all([
				new Response(stopProc.stdout).text(),
				new Response(stopProc.stderr).text(),
				stopProc.exited,
			])
			expect(stopCode, stopErr).toBe(0)
			expect(stopOut).toContain('stopped: true')
			expect(await daemon.exited).toBe(0)
		} finally {
			if (daemon.exitCode === null) daemon.kill()
			await daemon.exited
			await rm(daemonHome, { recursive: true, force: true })
		}
	},
	{ timeout: 10_000 },
)

test('secondo#2: every non-empty CLI stdout output terminates with a trailing newline', async () => {
	// Stub browse relay returning text WITHOUT trailing newline (reproduces browse.guide & browse.exec)
	const relayHome = await mkdtemp(join(tmpdir(), 'secondo-nl-'))
	await writeFile(join(relayHome, 'relay-token'), 't0ken\n')
	const stubRelay = Bun.serve({
		port: 0,
		async fetch(req) {
			const url = new URL(req.url)
			if (url.pathname === '/version')
				return Response.json({
					version: '0.3.1',
					buildId: 'b',
					instanceId: 'i',
					startedAt: 's',
					shutdownProtocol: 2,
				})
			if (url.pathname === '/instructions')
				return Response.json({ instructions: 'relay instructions' })
			if (url.pathname === '/tools')
				return Response.json([
					{ name: 'execute', description: 'Close tabs (`page.close()`).' },
				])
			if (url.pathname === '/tools/call') {
				const body = (await req.json()) as {
					name: string
					arguments: Record<string, unknown>
				}
				if (body.name === 'tabs' && body.arguments.action === 'new')
					return Response.json({ content: [], structuredContent: { tab: 7 } })
				return Response.json({
					content: [{ type: 'text', text: 'tab: 7\n\n"ok"' }],
				})
			}
			return new Response('not found', { status: 404 })
		},
	})
	try {
		const env = {
			...(await mac(WITH_BROWSE)),
			SECONDO_HOME: relayHome,
			OPENCODE_BROWSER_HOME: relayHome,
			OPENCODE_BROWSER_PORT: String(stubRelay.port),
		}
		const runRelay = async (...args: string[]) => {
			const proc = Bun.spawn([process.execPath, 'run', ENTRY, ...args], {
				stderr: 'pipe',
				env,
			})
			const [stdout, stderr, exitCode] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			])
			return { stdout, stderr, exitCode }
		}

		for (const args of [
			['guide'],
			['browse.guide'],
			['browse.exec', '--code', 'return "ok"'],
			['status'],
			['stop'],
		]) {
			const res = await runRelay(...args)
			expect(res.exitCode, `${args.join(' ')}: ${res.stderr}`).toBe(0)
			expect(res.stdout.length, args.join(' ')).toBeGreaterThan(0)
			expect(
				res.stdout.endsWith('\n'),
				`missing \\n for ${args.join(' ')}`,
			).toBe(true)
		}
	} finally {
		await stubRelay.stop(true)
		await rm(relayHome, { recursive: true, force: true })
	}
})
