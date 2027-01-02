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

const MODIFIER_NAMES = Object.keys(modifiers)
const NAMED_KEY_NAMES = Object.keys(named)

const KEY_ALIASES: Readonly<Record<string, string>> = {
	return: 'Enter',
	enter: 'Enter',
	cr: 'Enter',
	esc: 'Escape',
	escape: 'Escape',
	tab: 'Tab',
	space: 'Space',
	spacebar: 'Space',
	backspace: 'Backspace',
	bs: 'Backspace',
	del: 'Delete',
	delete: 'Delete (forward) or Backspace',
	forwarddelete: 'Delete',
	up: 'ArrowUp',
	down: 'ArrowDown',
	left: 'ArrowLeft',
	right: 'ArrowRight',
	home: 'Home',
	end: 'End',
	pageup: 'PageUp',
	pgup: 'PageUp',
	pagedown: 'PageDown',
	pgdn: 'PageDown',
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
	cmd: 'Meta',
	command: 'Meta',
	meta: 'Meta',
	super: 'Meta',
	ctrl: 'Control',
	control: 'Control',
	opt: 'Alt',
	option: 'Alt',
	alt: 'Alt',
	shift: 'Shift',
}

/** US-layout shifted printable characters mapped to their unshifted physical key. */
const SHIFTED_US_KEYS: Readonly<Record<string, string>> = {
	'!': '1',
	'@': '2',
	'#': '3',
	$: '4',
	'%': '5',
	'^': '6',
	'&': '7',
	'*': '8',
	'(': '9',
	')': '0',
	_: '-',
	'+': '=',
	'{': '[',
	'}': ']',
	'|': '\\',
	':': ';',
	'"': "'",
	'<': ',',
	'>': '.',
	'?': '/',
	'~': '`',
}

const UNSHIFTED_NATIVE_CHARS = /^[a-z0-9\-=[\]\\;',./` ]$/

const NATIVE_DRIVER_KEYS: Readonly<Record<string, string>> = {
	Enter: 'return',
	Tab: 'tab',
	Escape: 'escape',
	Backspace: 'delete',
	Delete: 'forwarddelete',
	Space: 'space',
	' ': 'space',
	ArrowUp: 'up',
	ArrowDown: 'down',
	ArrowLeft: 'left',
	ArrowRight: 'right',
	Home: 'home',
	End: 'end',
	PageUp: 'pageup',
	PageDown: 'pagedown',
}

const NATIVE_MODIFIERS: Readonly<Record<string, string>> = {
	Meta: 'cmd',
	Shift: 'shift',
	Alt: 'option',
	Control: 'ctrl',
}

export const CANONICAL_KEYS_HINT = `Valid keys: a-z, 0-9, unshifted punctuation, or ${NAMED_KEY_NAMES.join(', ')} (modifiers: ${MODIFIER_NAMES.join(', ')}).`

function invalidKeyMessage(badName: string): string {
	const alias = KEY_ALIASES[badName.toLowerCase()]
	const suggestion = alias ? ` Use \`${alias}\` instead.` : ''
	return `\`${badName}\` is not a valid key.${suggestion} ${CANONICAL_KEYS_HINT}`
}

/** `Enter`, `a`, `Meta+a`, `Shift+Tab`. */
export function parseChord(chord: string) {
	const parts = chord === '+' ? ['+'] : chord.split('+')
	const name = parts.pop()!
	const held = parts.map((part) => {
		if (!(part in modifiers)) {
			const alias = MODIFIER_ALIASES[part.toLowerCase()]
			const suggestion = alias ? ` Use \`${alias}\` instead.` : ''
			throw new DriverError(
				'INVALID_KEY',
				`\`${part}\` is not a valid modifier.${suggestion} Use ${MODIFIER_NAMES.join(', ')}.`,
			)
		}
		return part
	})
	const key = named[name] ?? (name.length === 1 ? charKey(name) : undefined)
	if (!key) throw new DriverError('INVALID_KEY', invalidKeyMessage(name))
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

/**
 * Validates a chord for native macOS key dispatch at one canonical boundary
 * and maps it to cua-driver's lower-layer key/modifier names.
 */
export function resolveNativeKey(chord: string): {
	key: string
	modifiers: string[]
} {
	const { held, name } = parseChord(chord)
	const driverModifiers = held.map((modifier) => NATIVE_MODIFIERS[modifier]!)
	if (name in NATIVE_DRIVER_KEYS) {
		return { key: NATIVE_DRIVER_KEYS[name]!, modifiers: driverModifiers }
	}
	if (name in SHIFTED_US_KEYS) {
		const baseKey = SHIFTED_US_KEYS[name]!
		throw new DriverError(
			'INVALID_KEY',
			`\`${name}\` requires Shift on a US layout; use \`Shift+${baseKey}\` or \`app.type(${JSON.stringify(name)})\`. ${CANONICAL_KEYS_HINT}`,
		)
	}
	if (/^[A-Z]$/.test(name)) {
		const lower = name.toLowerCase()
		if (held.length > 0) {
			return { key: lower, modifiers: driverModifiers }
		}
		throw new DriverError(
			'INVALID_KEY',
			`\`${name}\` requires Shift; use \`Shift+${lower}\` or \`app.type(${JSON.stringify(name)})\`. ${CANONICAL_KEYS_HINT}`,
		)
	}
	if (UNSHIFTED_NATIVE_CHARS.test(name)) {
		return { key: name, modifiers: driverModifiers }
	}
	throw new DriverError('INVALID_KEY', invalidKeyMessage(name))
}

/**
 * Maps a single character to a canonical native key chord accepted by
 * `resolveNativeKey`, or `undefined` if it cannot be typed via physical US
 * keyboard chords (e.g. non-ASCII characters).
 */
export function charToNativeChord(char: string): string | undefined {
	if (char === '\n') return 'Enter'
	if (char === '\t') return 'Tab'
	if (char === ' ') return 'Space'
	if (/^[A-Z]$/.test(char)) return `Shift+${char.toLowerCase()}`
	if (char in SHIFTED_US_KEYS) return `Shift+${SHIFTED_US_KEYS[char]!}`
	if (UNSHIFTED_NATIVE_CHARS.test(char)) return char
	return undefined
}
