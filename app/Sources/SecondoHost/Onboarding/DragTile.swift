import AppKit
import SwiftUI

/// This app's icon, which a person drags into System Settings' list. The list
/// takes only a real drag of the app's file, which SwiftUI's own does not make.
struct DragTile: NSViewRepresentable {
	/// Whether something took it.
	let ended: (Bool) -> Void

	func makeNSView(context _: Context) -> DragTileView { DragTileView(ended: ended) }
	func updateNSView(_ view: DragTileView, context _: Context) { view.ended = ended }
}

final class DragTileView: NSView, NSPasteboardItemDataProvider, NSDraggingSource {
	var ended: (Bool) -> Void
	private let app = Bundle.main.bundleURL
	private let picture = CALayer()
	private var hovering = false
	private var dragging = false
	private var icon: NSImage {
		let icon = NSWorkspace.shared.icon(forFile: app.path)
		icon.size = bounds.size
		return icon
	}

	init(ended: @escaping (Bool) -> Void) {
		self.ended = ended
		super.init(frame: .zero)
		wantsLayer = true
		layer?.masksToBounds = false
		picture.contentsGravity = .resizeAspect
		picture.shadowOpacity = 0.22
		picture.shadowRadius = 8
		picture.shadowOffset = CGSize(width: 0, height: -3)
		layer?.addSublayer(picture)
		setAccessibilityRole(.image)
		setAccessibilityLabel(t("Secondo, drag it into the list", "Secondo，拖进列表"))
	}

	@available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

	// Its panel is never key: the first press already starts the drag.
	override func acceptsFirstMouse(for _: NSEvent?) -> Bool { true }

	override func layout() {
		super.layout()
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		picture.frame = bounds
		picture.contentsScale = window?.backingScaleFactor ?? 2
		picture.contents = icon.layerContents(forContentsScale: picture.contentsScale)
		CATransaction.commit()
	}

	override func updateTrackingAreas() {
		super.updateTrackingAreas()
		trackingAreas.forEach(removeTrackingArea)
		addTrackingArea(
			NSTrackingArea(
				rect: .zero, options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect, .cursorUpdate],
				owner: self))
	}

	override func mouseEntered(with _: NSEvent) {
		BackgroundCursor.allow()
		NSCursor.openHand.set()
		lift(true)
	}

	override func mouseExited(with _: NSEvent) {
		if !dragging { NSCursor.arrow.set() }
		lift(false)
	}

	override func cursorUpdate(with _: NSEvent) { NSCursor.openHand.set() }

	// macOS resets the cursor of an app that is not in front on every move.
	override func mouseMoved(with _: NSEvent) {
		if !dragging { NSCursor.openHand.set() }
	}

	override func mouseDown(with event: NSEvent) {
		NSCursor.closedHand.set()
		let item = NSPasteboardItem()
		item.setDataProvider(self, forTypes: [.fileURL])
		let drag = NSDraggingItem(pasteboardWriter: item)
		drag.setDraggingFrame(bounds, contents: icon)
		beginDraggingSession(with: [drag], event: event, source: self).animatesToStartingPositionsOnCancelOrFail = true
	}

	func pasteboard(_: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType) {
		if type == .fileURL { item.setData(app.dataRepresentation, forType: .fileURL) }
	}

	func draggingSession(_: NSDraggingSession, sourceOperationMaskFor _: NSDraggingContext) -> NSDragOperation { .copy }

	// One icon, moving: its place stays empty meanwhile.
	func draggingSession(_: NSDraggingSession, willBeginAt _: NSPoint) {
		dragging = true
		picture.opacity = 0
	}

	func draggingSession(_: NSDraggingSession, endedAt _: NSPoint, operation: NSDragOperation) {
		dragging = false
		picture.opacity = 1
		NSCursor.arrow.set()
		lift(false)
		ended(operation != [])
	}

	private func lift(_ up: Bool) {
		guard hovering != up, !dragging else { return }
		hovering = up
		CATransaction.begin()
		CATransaction.setAnimationDuration(up ? 0.18 : 0.24)
		picture.transform =
			up
			? CATransform3DConcat(CATransform3DMakeScale(1.04, 1.04, 1), CATransform3DMakeTranslation(0, 2, 0))
			: CATransform3DIdentity
		picture.shadowOpacity = up ? 0.32 : 0.22
		picture.shadowRadius = up ? 14 : 8
		CATransaction.commit()
	}
}

/// System Settings is in front while the guide is up, and macOS ignores the
/// cursors of the others. This property of the window server's connection lets
/// them through; without it only the hand is lost.
@MainActor private enum BackgroundCursor {
	private static var allowed = false

	static func allow() {
		guard !allowed else { return }
		allowed = true
		typealias Connection = @convention(c) () -> Int32
		typealias SetProperty = @convention(c) (Int32, Int32, CFString, CFTypeRef) -> Int32
		let process = dlopen(nil, RTLD_NOW)
		guard let connection = dlsym(process, "_CGSDefaultConnection") ?? dlsym(process, "CGSMainConnectionID"),
			let set = dlsym(process, "CGSSetConnectionProperty")
		else { return }
		let id = unsafeBitCast(connection, to: Connection.self)()
		_ = unsafeBitCast(set, to: SetProperty.self)(id, id, "SetsCursorInBackground" as CFString, kCFBooleanTrue)
	}
}
