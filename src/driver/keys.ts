import { POINTER_KEYS } from '../capture/format.ts'
import { DriverError } from './errors.ts'

type Key = {
	key: string
	code: string
	windowsVirtualKeyCode: number
	text?: string
}

const named: Record<string, Key> = {
	Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
	Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
	Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
	Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
	Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
	Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
	ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
	ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
	ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
	ArrowRight: {
		key: 'ArrowRight',
		code: 'ArrowRight',
		windowsVirtualKeyCode: 39,
	},
	Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
	End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
	PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
	PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
}

const modifiers: Record<string, number> = {
	Alt: 1,
	Control: 2,
	Meta: 4,
	Shift: 8,
}

/** What macOS makes of these; Chromium only does it when told. */
const editing: Record<string, string> = {
	a: 'selectAll',
	c: 'copy',
	v: 'paste',
	x: 'cut',
	z: 'undo',
}

/** One printable ASCII character as a real key, or nothing if it needs an input method. */
export function charKey(char: string): Key | undefined {
	if (char === '\n') return named.Enter
	if (!/^[ -~]$/.test(char)) return undefined
	const upper = char.toUpperCase()
	const code = /[A-Z]/.test(upper)
		? `Key${upper}`
		: /\d/.test(char)
			? `Digit${char}`
			: char === ' '
				? 'Space'
				: ''
	return {
		key: char,
		code,
		// Punctuation has a code of its own that depends on the layout; pages read `key`.
		windowsVirtualKeyCode: code ? upper.charCodeAt(0) : 0,
		text: char,
	}
}

/** `Enter`, `a`, `Meta+a`, `Shift+Tab`. */
export function parseChord(chord: string) {
	const parts = chord === '+' ? ['+'] : chord.split('+')
	const name = parts.pop()!
	const held = parts.map((part) => {
		if (!(part in modifiers))
			throw new DriverError(
				'INVALID_KEY',
				`\`${part}\` is not a modifier; use ${Object.keys(modifiers).join(', ')}.`,
			)
		return part
	})
	const key = named[name] ?? (name.length === 1 ? charKey(name) : undefined)
	if (!key)
		throw new DriverError(
			'INVALID_KEY',
			`\`${name}\` is not a key; use one character or ${Object.keys(named).join(', ')}.`,
		)
	const command = held.includes('Meta') || held.includes('Control')
	const edit = held.includes('Meta') ? editing[name.toLowerCase()] : undefined
	return {
		held,
		name,
		/** The name the recording knows; a letter is not told. */
		shown: (name in named && !held.length ? name : undefined) as
			| (typeof POINTER_KEYS)[number]
			| undefined,
		event: {
			...key,
			// A shortcut types nothing.
			text: command ? undefined : key.text,
			modifiers: held.reduce((sum, part) => sum + modifiers[part]!, 0),
			...(edit
				? {
						commands: [
							held.includes('Shift') && edit === 'undo' ? 'redo' : edit,
						],
					}
				: {}),
		},
	}
}
