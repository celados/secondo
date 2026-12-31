import AppKit
import SwiftUI

/// Holds every SwiftUI view the app shows. macOS focuses the first button of a
/// window as it opens and SwiftUI rings it; here a ring is drawn by our own
/// controls, once Tab has been pressed.
final class Face<Content: View>: NSHostingView<FaceRoot<Content>> {
	init(_ content: Content) {
		super.init(rootView: FaceRoot(content: content))
		// The view covers its window, title bar and all. Left in, the title bar's
		// height is added to the window's.
		safeAreaRegions = []
	}

	/// A panel that never becomes the active window still takes the first click.
	override func acceptsFirstMouse(for _: NSEvent?) -> Bool { window is NSPanel }

	@available(*, unavailable) required init(rootView _: FaceRoot<Content>) { fatalError() }
	@available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }
}

struct FaceRoot<Content: View>: View {
	let content: Content
	var body: some View { content.focusEffectDisabled() }
}

/// Whether the person is finding their way by keyboard.
@MainActor @Observable final class KeyboardUse {
	static let shared = KeyboardUse()
	private(set) var now = false

	/// Opened anew, until they press Tab again.
	func forget() { if now { now = false } }

	/// Whether that is all the event was for: macOS has picked a window's first control,
	/// unseen, and the first Tab shows it and stays there.
	func revealed(by event: NSEvent, in window: NSWindow) -> Bool {
		let before = now
		saw(event)
		return !before && now && window.firstResponder !== window
	}

	func saw(_ event: NSEvent) {
		switch event.type {
		case .keyDown where event.keyCode == 48: if !now { now = true }
		case .leftMouseDown, .rightMouseDown: if now { now = false }
		default: break
		}
	}
}

/// The app's windows. Each paints its background itself, all of
/// it: painted by the pages too, a seam would show.
class SetupWindow: NSWindow {
	init(_ view: some View, size: CGSize, style: StyleMask = [.titled, .closable, .fullSizeContentView]) {
		super.init(contentRect: CGRect(origin: .zero, size: size), styleMask: style, backing: .buffered, defer: false)
		title = "Secondo"
		titlebarAppearsTransparent = true
		titleVisibility = .hidden
		backgroundColor = Ink.page
		isMovableByWindowBackground = true
		isReleasedWhenClosed = false
		contentView = Face(view)
		setContentSize(size)
	}

	override func sendEvent(_ event: NSEvent) {
		if KeyboardUse.shared.revealed(by: event, in: self) { return }
		super.sendEvent(event)
	}

	/// The app has no menu that would do it.
	override func performKeyEquivalent(with event: NSEvent) -> Bool {
		if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "w" {
			performClose(nil)
			return true
		}
		return super.performKeyEquivalent(with: event)
	}
}
