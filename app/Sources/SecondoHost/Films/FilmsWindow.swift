import AppKit
import SwiftUI

/// The person's recordings: to look at, find and throw away.
@MainActor final class FilmsWindow: SetupWindow, NSWindowDelegate {
	private let library: Library
	private let player = Player()

	init(_ library: Library) {
		self.library = library
		super.init(
			FilmsView(library: library, player: player, actions: .init()), size: FilmsView.size,
			style: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView])
		contentView = Face(
			FilmsView(
				library: library, player: player,
				actions: FilmActions(
					reveal: { NSWorkspace.shared.activateFileViewerSelecting([$0.video]) },
					copyPath: {
						NSPasteboard.general.clearContents()
						NSPasteboard.general.setString($0.folder.path, forType: .string)
					},
					discard: { [weak self] in self?.library.discard($0) })))
		title = t("Recordings", "录像")
		// The time line is dragged too.
		isMovableByWindowBackground = false
		contentMinSize = FilmsView.least
		delegate = self
		center()
		setFrameAutosaveName("films")
	}

	func open(_ film: Film.ID? = nil) {
		library.watch()
		if let film { library.chosen = film }
		player.show(library.film)
		KeyboardUse.shared.forget()
		makeKeyAndOrderFront(nil)
		NSApp.activate()
	}

	/// Back from Finder, perhaps.
	func windowDidBecomeKey(_: Notification) { library.refresh() }

	func windowWillClose(_: Notification) {
		player.show(nil)
		library.rest()
	}

	override func sendEvent(_ event: NSEvent) {
		if event.type == .keyDown, key(event) { return }
		super.sendEvent(event)
	}

	/// Before the button macOS has given the keyboard to, unseen. Whoever goes by Tab
	/// presses that button with the space bar.
	private func key(_ event: NSEvent) -> Bool {
		let bare = event.modifierFlags.isDisjoint(with: [.command, .option, .control])
		switch event.keyCode {
		case 49 where bare && !KeyboardUse.shared.now: player.toggle()
		case 123 where bare: player.seek(to: player.now - 5)
		case 124 where bare: player.seek(to: player.now + 5)
		case 125 where bare: move(1)
		case 126 where bare: move(-1)
		case 51 where event.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting(.capsLock) == .command:
			// Held down, it would go through the list.
			if !event.isARepeat { library.film.map(library.discard) }
		default: return false
		}
		return true
	}

	private func move(_ by: Int) {
		guard let film = library.film, let index = library.films.firstIndex(of: film),
			library.films.indices.contains(index + by)
		else { return }
		library.chosen = library.films[index + by].id
	}
}
