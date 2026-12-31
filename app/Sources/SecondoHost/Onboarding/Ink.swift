import AppKit
import SwiftUI

/// The few colors the app adds to the system's own.
enum Ink {
	/// The agent's half of everything: its key in the mark, what it has done.
	static let agent = dynamic(light: 0x1F7A68, dark: 0x5FBBA6)
	static let warn = dynamic(light: 0xA65F00, dark: 0xE8A44A)
	static let fail = dynamic(light: 0xC2321F, dark: 0xFF7A68)
	static let strong = dynamic(light: 0x1C2124, dark: 0xF2F4F4)
	static let onStrong = dynamic(light: 0xFFFFFF, dark: 0x1C2124)
	/// The window, the part of it that shows a picture, and what lies on that.
	/// Not the system's window color: that takes the desktop's tint.
	static let page = nsDynamic(light: 0xFCFDFD, dark: 0x1E2426)
	static let stage = dynamic(light: 0xDCE5E2, dark: 0x141A1B)
	static let card = dynamic(light: 0xFFFFFF, dark: 0x2A3234)

	private static func dynamic(light: Int, dark: Int) -> Color { Color(nsColor: nsDynamic(light: light, dark: dark)) }

	private static func nsDynamic(light: Int, dark: Int) -> NSColor {
		NSColor(name: nil) {
			let rgb = $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
			return NSColor(
				srgbRed: Double(rgb >> 16 & 0xFF) / 255, green: Double(rgb >> 8 & 0xFF) / 255,
				blue: Double(rgb & 0xFF) / 255, alpha: 1)
		}
	}
}

struct InkButton: ButtonStyle {
	enum Kind { case main, quiet }
	var kind = Kind.main
	var large = false
	@Environment(\.isEnabled) private var enabled
	@State private var hovering = false

	func makeBody(configuration: Configuration) -> some View {
		configuration.label
			.font(.system(size: large ? 13 : 12, weight: .medium))
			.foregroundStyle(kind == .main ? Ink.onStrong : Color.primary)
			.padding(.horizontal, large ? 16 : 11)
			.frame(height: large ? 30 : 24)
			.background(
				kind == .main
					? AnyShapeStyle(Ink.strong.opacity(hovering ? 0.86 : 1))
					: AnyShapeStyle(Color.primary.opacity(hovering ? 0.11 : 0.065)),
				in: .rect(cornerRadius: large ? 8 : 6, style: .continuous)
			)
			.overlay { FocusRing(corner: large ? 11 : 9) }
			.opacity(!enabled ? 0.45 : configuration.isPressed ? 0.75 : 1)
			.contentShape(.rect)
			.onHover { hovering = $0 }
	}
}

/// Where the keyboard is, for a person who uses it. A view of its own: only
/// inside the button is the button's focus known.
private struct FocusRing: View {
	let corner: CGFloat
	@Environment(\.isFocused) private var focused

	var body: some View {
		if focused, KeyboardUse.shared.now {
			RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Ink.agent, lineWidth: 2).padding(-4)
		}
	}
}

/// Draws nothing of its own but the ring of a person who uses the keyboard.
struct PlainInk: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		configuration.label.opacity(configuration.isPressed ? 0.7 : 1).overlay { FocusRing(corner: 8) }
	}
}
