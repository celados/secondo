import AppKit
import SwiftUI

/// The icon in the menu bar, there as long as the app runs, and the panel under it.
@MainActor final class StatusItem: NSObject, NSWindowDelegate {
	private let desk: Desk
	private let actions: DeskActions
	/// Takes the sessions' pictures anew, for as long as the panel is open.
	private let photograph: () async -> Void
	private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
	private let mark = Mark()
	private var clockTimer: Timer?
	private var panel: DeskPanel?
	private var outside: Any?
	private var photos: Task<Void, Never>?
	private var closed = Date.distantPast

	init(desk: Desk, actions: DeskActions, photograph: @escaping () async -> Void) {
		self.desk = desk
		self.actions = actions
		self.photograph = photograph
		super.init()
		guard let button = item.button else { return }
		// Keeps the place the mark is drawn in, and the text beside it.
		button.image = NSImage(size: Mark.size)
		button.imagePosition = .imageLeading
		button.target = self
		button.action = #selector(toggle)
		button.sendAction(on: [.leftMouseDown, .rightMouseDown])
		button.addSubview(mark)
		show()
	}

	/// Draws the look, and again whenever the desk changes it.
	private func show() {
		let look = withObservationTracking { desk.look } onChange: { [weak self] in
			Task { @MainActor in self?.show() }
		}
		mark.look = look
		clockTimer?.invalidate()
		clockTimer = nil
		if case .filming = look {
			let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
				MainActor.assumeIsolated { self?.title() }
			}
			RunLoop.main.add(timer, forMode: .common)
			clockTimer = timer
		}
		title()
	}

	private func title() {
		guard let button = item.button else { return }
		let (text, label): (String, String) =
			switch mark.look {
			case .needsYou: ("!", t("Secondo needs a permission", "Secondo 需要你打开权限"))
			case .filming(let film): (clock(film.elapsed(at: .now)), t("Secondo is recording", "Secondo 正在录制"))
			case .yours: ("", t("You have control", "你在操作"))
			case .working: ("", t("An agent is at work", "Agent 在操作"))
			case .holding: ("", t("An agent is between steps", "Agent 在等下一步"))
			case .idle: ("", "Secondo")
			}
		button.attributedTitle = NSAttributedString(
			string: text.isEmpty ? "" : " " + text,
			attributes: [
				.font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: mark.look == .needsYou ? .bold : .regular),
				.foregroundColor: mark.look == .needsYou ? NSColor.systemOrange : NSColor.labelColor,
			])
		button.setAccessibilityLabel(label)
		button.toolTip = label
		button.layoutSubtreeIfNeeded()
		if let cell = button.cell as? NSButtonCell { mark.frame = cell.imageRect(forBounds: button.bounds) }
	}

	// MARK: panel

	@objc private func toggle() {
		// The press that opens it anew has just closed it.
		if panel?.isVisible == true || Date.now.timeIntervalSince(closed) < 0.15 { return close() }
		open()
	}

	private func open() {
		guard let button = item.button, let window = button.window else { return }
		let panel = panel ?? DeskPanel(PanelView(desk: desk, actions: closing(actions)))
		self.panel = panel
		panel.delegate = self
		let place = window.convertToScreen(button.convert(button.bounds, to: nil))
		panel.anchor(under: place, on: window.screen ?? NSScreen.main)
		button.highlight(true)
		KeyboardUse.shared.forget()
		panel.makeKeyAndOrderFront(nil)
		outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
			MainActor.assumeIsolated { self?.close() }
		}
		photos = Task { [photograph] in
			while !Task.isCancelled {
				await photograph()
				try? await Task.sleep(for: .seconds(2))
			}
		}
	}

	/// Of the icon, on the screen that has the active menu bar.
	var place: CGRect? { item.button.flatMap { button in button.window?.convertToScreen(button.convert(button.bounds, to: nil)) } }

	func close() {
		guard let panel, panel.isVisible else { return }
		photos?.cancel()
		outside.map(NSEvent.removeMonitor)
		outside = nil
		item.button?.highlight(false)
		closed = .now
		panel.orderOut(nil)
	}

	func windowDidResignKey(_: Notification) { close() }

	/// What opens something else leaves the panel behind.
	private func closing(_ actions: DeskActions) -> DeskActions {
		var closing = actions
		closing.look = { [weak self] id in self?.close(); actions.look(id) }
		closing.take = { [weak self] id in self?.close(); actions.take(id) }
		closing.fix = { [weak self] in self?.close(); actions.fix() }
		closing.recordings = { [weak self] in self?.close(); actions.recordings() }
		closing.settings = { [weak self] in self?.close(); actions.settings() }
		closing.quit = { [weak self] in self?.close(); actions.quit() }
		return closing
	}
}

/// Takes the keyboard without bringing the app forward: whatever the person was in
/// stays the active app.
final class DeskPanel: NSPanel {
	private var top = CGPoint.zero
	private var screenFrame = CGRect.zero

	init(_ view: some View) {
		super.init(
			contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
		isReleasedWhenClosed = false
		isOpaque = false
		backgroundColor = .clear
		hasShadow = true
		level = .popUpMenu
		hidesOnDeactivate = false
		animationBehavior = .utilityWindow
		collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
		contentView = Face(
			view
				.onGeometryChange(for: CGSize.self) { $0.size } action: { [weak self] in self?.fit($0) }
				.background(Material(shape: 12))
		)
	}

	override var canBecomeKey: Bool { true }
	override func cancelOperation(_: Any?) { resignKey() }
	override func sendEvent(_ event: NSEvent) {
		if KeyboardUse.shared.revealed(by: event, in: self) { return }
		super.sendEvent(event)
	}

	/// `place` is the icon's; the panel hangs from it, whole on its screen.
	func anchor(under place: CGRect, on screen: NSScreen?) {
		screenFrame = screen?.visibleFrame ?? place
		top = CGPoint(x: place.midX, y: place.minY - 5)
		fit(contentView?.fittingSize ?? .zero)
	}

	private func fit(_ size: CGSize) {
		guard size.width > 0 else { return }
		let x = min(max(top.x - size.width / 2, screenFrame.minX + 8), screenFrame.maxX - size.width - 8)
		setFrame(CGRect(x: x.rounded(), y: top.y - size.height, width: size.width, height: size.height), display: true)
		invalidateShadow()
	}
}

/// What macOS puts behind its own menus.
struct Material: NSViewRepresentable {
	let shape: CGFloat

	func makeNSView(context _: Context) -> NSVisualEffectView {
		let view = NSVisualEffectView()
		view.material = .menu
		view.state = .active
		view.maskImage = NSImage(size: CGSize(width: shape * 2 + 1, height: shape * 2 + 1), flipped: false) { rect in
			NSBezierPath(roundedRect: rect, xRadius: shape, yRadius: shape).fill()
			return true
		}
		view.maskImage?.capInsets = NSEdgeInsets(top: shape, left: shape, bottom: shape, right: shape)
		view.maskImage?.resizingMode = .stretch
		return view
	}

	func updateNSView(_: NSVisualEffectView, context _: Context) {}
}
