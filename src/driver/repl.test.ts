import { expect, test } from 'bun:test'

import { Repl } from './repl.ts'

test('a leading brace is an object or a block, whichever it can be', async () => {
	const repl = new Repl({})
	await repl.run('{ a: 1 }')
	expect(repl.take()).toBe('{ a: 1 }')
	await repl.run('{\n\tconst a = await 2\n\tconsole.log(a)\n}')
	expect(repl.take()).toBe('2')
	await expect(repl.run('{ const = }')).rejects.toThrow()
})
