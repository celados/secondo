import { inspect } from 'node:util'
import vm from 'node:vm'

/**
 * A JavaScript session: bindings persist across calls, `await` works at the top
 * level, and the value of the last expression is printed like `console.log`.
 */
export class Repl {
	readonly #context: vm.Context
	readonly #transpiler = new Bun.Transpiler({ loader: 'ts', replMode: true })
	#lines: string[] = []

	constructor(globals: Record<string, unknown>) {
		const print = (...values: unknown[]) => this.print(...values)
		this.#context = vm.createContext({
			console: {
				log: print,
				info: print,
				warn: print,
				error: print,
				debug: print,
			},
			setTimeout,
			clearTimeout,
			setInterval,
			clearInterval,
			performance,
			fetch,
			URL,
			URLSearchParams,
			TextEncoder,
			TextDecoder,
			AbortController,
			AbortSignal,
			Buffer,
			structuredClone,
			...globals,
		})
	}

	print(...values: unknown[]) {
		this.#lines.push(
			values
				.map((value) =>
					typeof value === 'string' ? value : inspect(value, { depth: 6 }),
				)
				.join(' '),
		)
	}

	/** What was printed since the last call. */
	take() {
		const text = this.#lines.join('\n')
		this.#lines = []
		return text
	}

	/** A script may begin with a block; the transpiler takes `{` for an object. */
	#compile(code: string) {
		try {
			return this.#transpiler.transformSync(code)
		} catch (error) {
			if (!code.trimStart().startsWith('{')) throw error
			return this.#transpiler.transformSync(`;${code}`)
		}
	}

	async run(code: string) {
		const script = this.#compile(code)
		const result = (await vm.runInContext(script, this.#context, {
			filename: 'script',
		})) as { value?: unknown } | undefined
		const value = await result?.value
		if (value !== undefined) this.print(value)
	}
}

/** An error from inside the session is of another realm: `instanceof` does not know it. */
export function errorText(error: unknown) {
	const { name, message, code, errors } = (error ?? {}) as {
		name?: unknown
		message?: unknown
		code?: unknown
		errors?: unknown[]
	}
	if (typeof message !== 'string') return `Thrown: ${inspect(error)}`
	const title = typeof code === 'string' ? code : name
	// A syntax error comes as a list of messages.
	const details = Array.isArray(errors)
		? errors.map((item) => `\n  ${String((item as Error).message)}`).join('')
		: ''
	return `${String(title ?? 'Error')}: ${message}${details}`
}
