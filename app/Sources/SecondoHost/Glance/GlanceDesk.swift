import AppKit
import SwiftUI

/// Shows what `Glance` decides: the floating picture, or the strip on the window.
@MainActor final class GlanceDesk {
	private let desk: Desk
	private let settings: Settings
	private let outOfSight: (CGPoint) -> Bool
	private let take: (ObjectIdentifier) -> Void
	private let stopFilming: (ObjectIdentifier) -> Void
	/// Where the menu bar icon is, for the picture to go to.
	private let icon: () -> CGRect?

	private var glance = Glance()
	private let model: GlanceModel
	private var panel: FloatingPanel?
	private var preview: Preview?
	/// Where the window was at the last look.
	private var seen: CGRect?
	private var letGo: Task<Void, Never>?
	private var strip: Strip?
	private var grip: (mouse: CGPoint, origin: CGPoint)?
	/// Longer than an agent usually thinks: see `Preview`.
	private static let linger = Duration.seconds(30)

	init(
		desk: Desk, settings: Settings, outOfSight: @escaping (CGPoint) -> Bool, icon: @escaping () -> CGRect?,
		take: @escaping (ObjectIdentifier) -> Void, stopFilming: @escaping (ObjectIdentifier) -> Void
	) {
		self.desk = desk
		self.settings = settings
		model = GlanceModel(desk)
		self.outOfSight = outOfSight
		self.icon = icon
		self.take = take
		self.stopFilming = stopFilming
	}

	/// Once a second.
	func look() {
		// Nobody at work, nothing shown: nothing to look for.
		guard !desk.sessions.isEmpty || glance.shown != nil else { return }
		let windows = desk.sessions.isEmpty ? [] : Windows.onScreen()
		glance.look(
			desk.sessions.map { session in
				.init(
					id: session.id, acting: session.doing != nil, theirs: session.control != .agent || session.ending,
					hidden: hidden(session.window, among: windows))
			}, fullScreen: fullScreen(windows), wanted: settings.showsGlance, at: .now)
		show()
	}

	/// Asked for from the panel.
	func pin(_ id: ObjectIdentifier) {
		glance.pin(id)
		look()
	}

	func point(_ id: ObjectIdentifier, _ place: CGPoint) {
		if glance.shown == .picture(id) { model.pointer = place }
	}

	private func hidden(_ id: CGWindowID, among windows: [WindowInfo]) -> Bool {
		guard let index = windows.firstIndex(where: { $0.id == id }) else { return true }
		let frame = windows[index].frame
		if outOfSight(CGPoint(x: frame.midX, y: frame.midY)) { return true }
		let above = windows[..<index].filter { $0.layer == 0 && $0.pid != getpid() }
		return Glance.covered(frame, by: above.map(\.frame)) > 0.5
	}

	private func fullScreen(_ windows: [WindowInfo]) -> Bool {
		guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier,
			let window = windows.first(where: { $0.pid == front && $0.layer == 0 })
		else { return false }
		return NSScreen.screens.contains { $0.frame.size == window.frame.size }
	}

	private func show() {
		let session = desk.sessions.first { $0.id == glance.shown?.id }
		switch glance.shown {
		case .picture:
			strip = nil
			if let session { showPicture(session) }
		case .strip:
			hidePicture()
			guard let session else { return }
			if strip?.window != session.window {
				let id = session.id
				strip = Strip(session) { [weak self] in self?.take(id) }
			}
		case nil:
			strip = nil
			hidePicture()
		}
	}

	// MARK: the picture

	private func showPicture(_ session: Desk.Session) {
		if model.id != session.id {
			model.pointer = nil
			model.id = session.id
		}
		film(session.window)
		letGo?.cancel()
		letGo = nil
		guard panel == nil else { return }
		let panel = FloatingPanel()
		panel.level = .floating
		self.panel = panel
		panel.contentView = Face(
			GlanceView(
				model: model,
				actions: GlanceActions(
					take: { [weak self] in self?.act { $0.take($1) } }, hide: { [weak self] in self?.dismiss() },
					stopFilming: { [weak self] in self?.act { $0.stopFilming($1) } },
					resize: { [weak self] in self?.resize() }, drag: { [weak self] in self?.drag(ended: $0) })))
		place(on: NSScreen.pointed, animated: false)
		panel.alphaValue = 0
		panel.orderFrontRegardless()
		Task { [weak self] in
			// Its first frame takes a moment; before that it would be a black box.
			for _ in 0..<20 where self?.model.picture.contents == nil { try? await Task.sleep(for: .milliseconds(50)) }
			guard self?.panel === panel else { return }
			await NSAnimationContext.runAnimationGroup {
				$0.duration = 0.2
				panel.animator().alphaValue = 1
			}
		}
	}

	private func act(_ work: (GlanceDesk, ObjectIdentifier) -> Void) {
		if let id = model.id { work(self, id) }
	}

	private func dismiss() {
		glance.dismiss()
		show()
	}

	private func hidePicture() {
		guard let panel else { return }
		self.panel = nil
		model.large = false
		// To the icon, where it can be found again.
		let still = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
		NSAnimationContext.runAnimationGroup {
			$0.duration = still ? 0.15 : 0.28
			$0.timingFunction = CAMediaTimingFunction(name: .easeIn)
			panel.animator().alphaValue = 0
			if !still, let icon = icon() {
				let size = CGSize(width: panel.frame.width / 5, height: panel.frame.height / 5)
				panel.animator().setFrame(
					CGRect(x: icon.midX - size.width / 2, y: icon.minY - size.height, width: size.width, height: size.height),
					display: true)
			}
		} completionHandler: {
			MainActor.assumeIsolated { panel.orderOut(nil) }
		}
		letGo = Task { [weak self] in
			try? await Task.sleep(for: Self.linger)
			guard !Task.isCancelled, let self else { return }
			preview?.stop()
			preview = nil
			model.picture.contents = nil
			model.id = nil
		}
	}

	/// The stream of this window, anew when it has moved.
	private func film(_ window: CGWindowID) {
		let now = Windows.one(window)?.frame
		defer { seen = now }
		if let preview, preview.window == window {
			// One that broke off is not tried again at every look; one that moves is let arrive.
			if preview.over ? ContinuousClock.now - preview.begun < .seconds(5) : now == preview.frame || now != seen { return }
		}
		if preview?.window != window { model.picture.contents = nil }
		preview?.stop()
		preview = try? Preview(window) { [weak self] in self?.model.picture.contents = $0 }
		guard let preview else { return }
		let before = model.shape
		model.size = preview.frame.size
		if model.shape != before { place(on: panel?.screen, animated: false) }
		Task { await preview.start() }
	}

	// MARK: where it is

	private static let corner = "glanceCorner"

	private func place(on screen: NSScreen?, animated: Bool) {
		guard let panel, let free = screen?.visibleFrame, let size = panel.contentView?.fittingSize else { return }
		let frame = GlanceCorner(rawValue: UserDefaults.standard.integer(forKey: Self.corner))!.frame(size, in: free)
		panel.setFrame(frame, display: true, animate: animated)
		panel.invalidateShadow()
	}

	private func resize() {
		model.large.toggle()
		panel?.contentView?.layoutSubtreeIfNeeded()
		place(on: panel?.screen, animated: false)
	}

	/// Goes with the pointer, then to the nearest corner.
	private func drag(ended: Bool) {
		guard let panel else { return }
		let mouse = NSEvent.mouseLocation
		let grip = grip ?? (mouse, panel.frame.origin)
		self.grip = ended ? nil : grip
		panel.setFrameOrigin(CGPoint(x: grip.origin.x + mouse.x - grip.mouse.x, y: grip.origin.y + mouse.y - grip.mouse.y))
		guard ended, let screen = NSScreen.pointed else { return }
		let corner = GlanceCorner.nearest(to: CGPoint(x: panel.frame.midX, y: panel.frame.midY), in: screen.visibleFrame)
		UserDefaults.standard.set(corner.rawValue, forKey: Self.corner)
		place(on: screen, animated: true)
	}
}

/// Screen coordinates here have their origin at the lower left.
enum GlanceCorner: Int, CaseIterable {
	/// Away from the menu bar, the Dock's usual middle and where notices come in.
	case lowerRight, lowerLeft, upperRight, upperLeft

	func frame(_ size: CGSize, in free: CGRect) -> CGRect {
		let gap: CGFloat = 16
		let right = self == .lowerRight || self == .upperRight
		let lower = self == .lowerRight || self == .lowerLeft
		return CGRect(
			x: right ? free.maxX - size.width - gap : free.minX + gap,
			y: lower ? free.minY + gap : free.maxY - size.height - gap, width: size.width, height: size.height)
	}

	static func nearest(to point: CGPoint, in free: CGRect) -> GlanceCorner {
		switch (point.x >= free.midX, point.y < free.midY) {
		case (true, true): .lowerRight
		case (false, true): .lowerLeft
		case (true, false): .upperRight
		case (false, false): .upperLeft
		}
	}
}

/// The mark on a window in sight. It goes where the window goes, just above it in
/// the order too, so whatever covers the window covers it.
@MainActor private final class Strip {
	let window: CGWindowID
	private let panel = FloatingPanel()
	private var following: Task<Void, Never>?

	init(_ session: Desk.Session, take: @escaping () -> Void) {
		window = session.window
		panel.level = .normal
		panel.collectionBehavior = [.moveToActiveSpace, .ignoresCycle]
		let face = Face(StripView(session: session, take: take).background(Material(shape: 9)))
		panel.contentView = face
		panel.setContentSize(face.fittingSize)
		following = Task { [weak self] in
			var moved = ContinuousClock.now
			var last = CGRect.null
			while !Task.isCancelled {
				guard let frame = self?.follow() else { return }
				if frame != last { (last, moved) = (frame, .now) }
				// Asking costs some two milliseconds: often only while it moves.
				try? await Task.sleep(for: ContinuousClock.now - moved < .milliseconds(500) ? .milliseconds(16) : .milliseconds(200))
			}
		}
	}

	deinit {
		following?.cancel()
		let panel = panel
		Task { @MainActor in panel.orderOut(nil) }
	}

	private func follow() -> CGRect? {
		let windows = Windows.onScreen()
		guard let index = windows.firstIndex(where: { $0.id == window }) else {
			panel.orderOut(nil)
			return .null
		}
		let frame = windows[index].frame
		let height = CGDisplayBounds(CGMainDisplayID()).height
		let size = panel.frame.size
		// Above the window; without room there, over the end of its title bar.
		let top = NSScreen.screens.first { $0.frame.contains(CGPoint(x: frame.midX, y: height - frame.midY)) }?.free.minY ?? 0
		let y = frame.minY - size.height - 6 >= top ? frame.minY - size.height - 6 : frame.minY + 4
		panel.setFrameOrigin(CGPoint(x: frame.maxX - size.width - 4, y: height - y - size.height))
		let above = windows[..<index].last { $0.layer == 0 }
		if above?.id != CGWindowID(panel.windowNumber) { panel.order(.above, relativeTo: Int(window)) }
		return frame
	}
}
