import { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

type Harness = 'claude-code' | 'codex' | 'agy'

/** The agent that called, as its shell environment shows it. */
export type Caller = {
	cwd: string
	harness?: { id: Harness; sessionId?: string }
	/** The T3 Code thread running the agent, and its title now. */
	t3?: { threadId: string; title?: string }
}

type Env = Record<string, string | undefined>

/** The calling agent, from the `secondo` process's own environment (sent with each call). */
export function captureCaller(
	env: Env = process.env,
	cwd = process.cwd(),
): Caller {
	const caller: Caller = { cwd }
	if (env.CLAUDECODE)
		caller.harness = {
			id: 'claude-code',
			sessionId: env.CLAUDE_CODE_SESSION_ID,
		}
	else if (env.CODEX_THREAD_ID)
		caller.harness = { id: 'codex', sessionId: env.CODEX_THREAD_ID }
	else if (env.ANTIGRAVITY_CONVERSATION_ID)
		caller.harness = { id: 'agy', sessionId: env.ANTIGRAVITY_CONVERSATION_ID }
	if (env.T3CODE_THREAD_ID) caller.t3 = { threadId: env.T3CODE_THREAD_ID }
	return caller
}

/**
 * Fills in what the call could not carry: the T3 thread's current title, read
 * from T3's state database. This is the only place secondo couples to T3's schema;
 * a failed lookup leaves the title out.
 */
export function resolveCaller(caller: Caller, env: Env = process.env): Caller {
	if (!caller.t3) return caller
	const title = t3Title(caller.t3.threadId, env)
	return title ? { ...caller, t3: { ...caller.t3, title } } : caller
}

function t3Title(threadId: string, env: Env) {
	const db = join(
		env.T3CODE_HOME || join(homedir(), '.t3'),
		'userdata',
		'statev2.sqlite',
	)
	if (!existsSync(db)) return undefined
	let conn: Database | undefined
	try {
		conn = new Database(db, { readonly: true })
		conn.run('PRAGMA busy_timeout = 300')
		return (
			conn
				.query<{ title: string }, [string]>(
					'SELECT title FROM orchestration_v2_projection_threads WHERE thread_id = ?',
				)
				.get(threadId)?.title ?? undefined
		)
	} catch {
		return undefined
	} finally {
		conn?.close()
	}
}
