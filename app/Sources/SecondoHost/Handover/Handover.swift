import AppKit
import ApplicationServices

/// A window a person has taken over: brought before them, and afterwards put back
/// to the point where it was, or a film of it could not go on.
@MainActor final class Handover {
	private let window: AXUIElement
	private let app: AXUIElement
	private let pid: pid_t
	private let home: CGRect
	/// What the person was in, to go back to.
	private let before: NSRunningApplication?

	init(_ id: CGWindowID) throws {
		guard let info = Windows.one(id), let window = Windows.element(info) else {
			throw HostFailure("WINDOW_NOT_FOUND", "window \(id) is gone")
		}
		self.window = window
		pid = info.pid
		app = AXUIElementCreateApplication(info.pid)
		home = info.frame
		let front = NSWorkspace.shared.frontmostApplication
		before = front?.processIdentifier == info.pid || front == .current ? nil : front
	}

	/// `screen` is where to, in global points with a top-left origin; nil leaves it where it is.
	func show(on screen: CGRect?) async throws {
		window.set(kAXMinimizedAttribute, false)
		NSRunningApplication(processIdentifier: pid)?.unhide()
		if let screen {
			let place = Self.place(home.size, on: screen)
			// Its own least size may be larger; before the person is what counts.
			_ = await move(to: place)
			guard let now = window.frame, screen.intersects(now) else {
				throw HostFailure("WINDOW_STUCK", "the window did not come over")
			}
		}
		focus(app)
		AXUIElementPerformAction(window, kAXRaiseAction as CFString)
	}

	/// Whether it is exactly where it was.
	@discardableResult func restore() async -> Bool {
		if window.get("AXFullScreen") as? Bool == true {
			window.set("AXFullScreen", false)
			for _ in 0..<40 where window.get("AXFullScreen") as? Bool == true {
				try? await Task.sleep(for: .milliseconds(50))
			}
			// It says so before its animation is over.
			try? await Task.sleep(for: .milliseconds(700))
		}
		window.set(kAXMinimizedAttribute, false)
		let exact = await move(to: home)
		// Only out of what they are still in. Whoever went elsewhere stays there.
		if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, let before, !before.isTerminated {
			focus(AXUIElementCreateApplication(before.processIdentifier))
		}
		return exact
	}

	/// In the middle, and no larger than the screen with room for the bar below it.
	nonisolated static func place(_ size: CGSize, on screen: CGRect) -> CGRect {
		let free = CGRect(x: screen.minX, y: screen.minY, width: screen.width, height: screen.height - 76)
		let fit = CGSize(width: min(size.width, free.width), height: min(size.height, free.height))
		return CGRect(
			x: (free.midX - fit.width / 2).rounded(), y: (free.midY - fit.height / 2).rounded(), width: fit.width,
			height: fit.height)
	}

	/// First over, then to size, then to the point: a size asked for on the way
	/// between two displays is ignored.
	private func move(to frame: CGRect) async -> Bool {
		// Chrome animates what is asked of it while this is on.
		let enhanced = "AXEnhancedUserInterface"
		let animated = app.get(enhanced) as? Bool == true
		if animated { app.set(enhanced, false) }
		defer { if animated { app.set(enhanced, true) } }
		let top = NSScreen.screens.first { $0.free.contains(CGPoint(x: frame.midX, y: frame.midY)) }?.free.minY ?? frame.minY
		for round in 0..<30 {
			guard let now = window.frame else { return false }
			if now == frame { return true }
			// macOS cuts off a size that would reach under the Dock; every other time it
			// is sized at the top and lowered after that.
			let sized = now.size == frame.size
			let origin = sized || round % 2 == 0 ? frame.origin : CGPoint(x: frame.minX, y: top)
			if now.origin != origin { window.set(origin: origin) }
			try? await Task.sleep(for: .milliseconds(50))
			if !sized { window.set(size: frame.size) }
			try? await Task.sleep(for: .milliseconds(50))
		}
		return window.frame == frame
	}

	/// This app is in the background, and macOS lets only the one in front pass that on.
	private func focus(_ app: AXUIElement) { app.set(kAXFrontmostAttribute, true) }
}

extension AXUIElement {
	func get(_ attribute: String) -> CFTypeRef? {
		var value: CFTypeRef?
		return AXUIElementCopyAttributeValue(self, attribute as CFString, &value) == .success ? value : nil
	}

	func set(_ attribute: String, _ value: Bool) {
		AXUIElementSetAttributeValue(self, attribute as CFString, value as CFBoolean)
	}

	func set(origin: CGPoint) {
		var origin = origin
		guard let value = AXValueCreate(.cgPoint, &origin) else { return }
		AXUIElementSetAttributeValue(self, kAXPositionAttribute as CFString, value)
	}

	func set(size: CGSize) {
		var size = size
		guard let value = AXValueCreate(.cgSize, &size) else { return }
		AXUIElementSetAttributeValue(self, kAXSizeAttribute as CFString, value)
	}

	var frame: CGRect? {
		guard let origin = get(kAXPositionAttribute), let size = get(kAXSizeAttribute) else { return nil }
		var frame = CGRect.zero
		AXValueGetValue(origin as! AXValue, .cgPoint, &frame.origin)
		AXValueGetValue(size as! AXValue, .cgSize, &frame.size)
		return frame
	}
}
