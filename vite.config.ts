import { argc } from '@celados/argc/vite'
import { harness } from '@celados/harness'
import { readFile } from 'node:fs/promises'
import { defineConfig, type Plugin } from 'vite-plus'

const TEXT = '?bun-text'

/**
 * Bun's text imports (`import guide from './docs/secondo.md' with { type: 'text' }`)
 * are not a Rolldown feature: rewrite each to a suffixed id and load it as the
 * file's text, as Bun does when running from source.
 */
function bunText(): Plugin {
	return {
		name: 'secondo:bun-text',
		enforce: 'pre',
		transform(code, id) {
			if (id.includes('/node_modules/') || !code.includes('text')) return null
			const next = code.replace(
				/^(\s*import\s[^;'"]*?\bfrom\s+)(['"])([^'"]+)\2(\s+with\s+\{\s*type:\s*(['"])text\5\s*,?\s*\})/gm,
				(_, head: string, quote: string, path: string, tail: string) =>
					`${head}${quote}${path}${TEXT}${quote}${tail}`,
			)
			if (next === code) return null
			return { code: next, map: null }
		},
		async resolveId(source, importer) {
			if (!source.endsWith(TEXT)) return null
			const resolved = await this.resolve(
				source.slice(0, -TEXT.length),
				importer,
			)
			return resolved && `${resolved.id}${TEXT}`
		},
		async load(id) {
			if (!id.endsWith(TEXT)) return null
			const text = await readFile(id.slice(0, -TEXT.length), 'utf8')
			return `export default ${JSON.stringify(text)}`
		},
	}
}

// Lint, format and staged checks come from harness. The build is one executable
// bundle, dist/secondo, src/docs included. No `entry` for argc: that would fix
// help and documents at build time, and they depend on the Mac.
export default defineConfig({
	...harness(),
	plugins: [bunText(), argc({ target: 'node' })],
	ssr: { noExternal: true },
	build: {
		ssr: 'src/main.ts',
		outDir: 'dist',
		emptyOutDir: false,
		minify: true,
		rolldownOptions: {
			external: [/^bun:/],
			output: { entryFileNames: 'secondo', codeSplitting: false },
		},
	},
})
