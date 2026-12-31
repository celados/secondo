import AppKit
@preconcurrency import ScreenCaptureKit

/// What a picture of one window is taken of: its rectangle of its display, with
/// every other app left out.
///
/// Picturing the single window, or including its app alone, makes macOS replace
/// the window's traffic lights with its sharing badge, and a covered window
/// pictured alone stops refreshing.
struct Framing: Sendable {
	/// What a filter keeps out of the picture.
	struct LeftOut: Sendable {
		var pids: Set<pid_t> = []
		var windows: Set<CGWindowID> = []

		func covers(_ window: WindowInfo) -> Bool {
			pids.contains(window.pid) || windows.contains(window.id)
		}
	}

	let window: WindowInfo
	/// The rectangle, in global points.
	let crop: CGRect
	/// Pixels to a point.
	let scale: Double
	let size: (width: Int, height: Int)
	private let display: CGDirectDisplayID
	private let displayFrame: CGRect

	init(of windowId: CGWindowID) throws {
		guard let window = Windows.one(windowId), window.onScreen else {
			throw HostFailure("WINDOW_NOT_FOUND", "window \(windowId) is not on screen")
		}
		var id: CGDirectDisplayID = 0
		var count: UInt32 = 0
		CGGetDisplaysWithPoint(CGPoint(x: window.frame.midX, y: window.frame.midY), 1, &id, &count)
		guard count == 1, let mode = CGDisplayCopyDisplayMode(id) else {
			throw HostFailure("WINDOW_OFF_SCREEN", "the centre of window \(windowId) is on no display")
		}
		displayFrame = CGDisplayBounds(id)
		guard displayFrame.contains(window.frame) else {
			throw HostFailure("WINDOW_OFF_SCREEN", "window \(windowId) reaches past its display")
		}
		self.window = window
		display = id
		scale = Double(mode.pixelWidth) / Double(mode.width)
		// H.264 wants even sizes.
		size = (Int(window.frame.width * scale) / 2 * 2, Int(window.frame.height * scale) / 2 * 2)
		crop = CGRect(
			origin: window.frame.origin,
			size: CGSize(width: Double(size.width) / scale, height: Double(size.height) / scale))
	}

	/// ScreenCaptureKit tells apps apart by bundle id, not by process: leaving out
	/// another instance of the pictured app would leave out the pictured one too.
	/// Those are left out window by window.
	func filter() async throws -> (SCContentFilter, LeftOut) {
		let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
		guard let screen = content.displays.first(where: { $0.displayID == display }) else {
			throw HostFailure("DISPLAY_GONE", "display \(display) is gone")
		}
		guard let own = content.applications.first(where: { $0.processID == window.pid }) else {
			throw HostFailure("WINDOW_CLOSED", "the app of window \(window.id) is gone")
		}
		let others = content.applications.filter { $0.bundleIdentifier != own.bundleIdentifier }
		let twins = content.windows.filter {
			guard let owner = $0.owningApplication else { return false }
			return owner.bundleIdentifier == own.bundleIdentifier && owner.processID != window.pid
		}
		return (
			SCContentFilter(display: screen, excludingApplications: others, exceptingWindows: twins),
			LeftOut(pids: Set(others.map(\.processID)), windows: Set(twins.map(\.windowID)))
		)
	}

	func configuration() -> SCStreamConfiguration {
		let config = SCStreamConfiguration()
		config.width = size.width
		config.height = size.height
		config.sourceRect = crop.offsetBy(dx: -displayFrame.minX, dy: -displayFrame.minY)
		config.scalesToFit = true
		config.showsCursor = false
		config.pixelFormat = kCVPixelFormatType_32BGRA
		config.colorSpaceName = CGColorSpace.sRGB
		return config
	}
}
