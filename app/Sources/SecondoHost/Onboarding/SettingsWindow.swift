import AppKit

/// Where System Settings is, for the guide that sits beside it.
enum SettingsWindow: Equatable {
	/// In front, with this frame on the screen that shows most of it.
	case front(frame: CGRect, visible: CGRect)
	/// Open, behind another app.
	case behind
	case closed

	private static let bundleId = "com.apple.systempreferences"

	@MainActor static func now() -> SettingsWindow {
		let pids = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).map(\.processIdentifier)
		let largest = Windows.onScreen()
			.filter { pids.contains($0.pid) && $0.layer == 0 && $0.frame.width > 320 && $0.frame.height > 240 }
			.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
		guard let frame = largest?.frame else { return .closed }
		guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId else { return .behind }
		// The window list counts down from the top of the screen with the menu bar.
		let height = CGDisplayBounds(CGMainDisplayID()).height
		let flipped = CGRect(x: frame.minX, y: height - frame.maxY, width: frame.width, height: frame.height)
		let share = { (screen: NSScreen) in
			let part = screen.frame.intersection(flipped)
			return part.isNull ? 0 : part.width * part.height
		}
		let screen = NSScreen.screens.max { share($0) < share($1) }
		return .front(frame: flipped, visible: screen?.visibleFrame ?? flipped)
	}
}

/// Where the guide goes: beside System Settings, never over the list it points at.
enum GuideDock {
	enum Side { case left, right }
	struct Place: Equatable {
		let frame: CGRect
		/// The side of the guide the list is on.
		let list: Side
	}

	private static let gap: CGFloat = 12
	private static let margin: CGFloat = 8
	/// Below System Settings' toolbar, level with its content.
	private static let toolbar: CGFloat = 52

	/// Right of System Settings when it fits, else left of it, else over its far
	/// edge, when the window fills the screen.
	static func place(_ size: CGSize, beside settings: CGRect, on visible: CGRect) -> Place {
		let x: CGFloat
		let list: Side
		if settings.maxX + gap + size.width <= visible.maxX - margin {
			(x, list) = (settings.maxX + gap, .left)
		} else if settings.minX - gap - size.width >= visible.minX + margin {
			(x, list) = (settings.minX - gap - size.width, .right)
		} else {
			(x, list) = (min(settings.maxX, visible.maxX) - size.width - margin * 2, .left)
		}
		let top = min(settings.maxY - toolbar, visible.maxY - margin)
		let origin = CGPoint(x: max(x, visible.minX + margin), y: max(top - size.height, visible.minY + margin))
		return Place(frame: CGRect(origin: origin, size: size), list: list)
	}
}
