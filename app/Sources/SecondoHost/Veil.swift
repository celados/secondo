import AppKit
import QuartzCore

/// An invisible window over what is pictured, changing a little all the time.
///
/// macOS skips drawing what other opaque windows cover, also for a picture that
/// leaves those windows out: parts of the filmed window then keep an old image.
/// Something translucent that moves on top makes it draw the whole rectangle
/// again for every frame. It takes no clicks and, being this app's, is itself
/// left out of the picture.
@MainActor final class Veil {
	private let window: NSWindow

	/// `rect` is in global points with a top-left origin.
	init(over rect: CGRect) {
		let height = CGDisplayBounds(CGMainDisplayID()).height
		window = NSWindow(
			contentRect: NSRect(
				x: rect.minX, y: height - rect.maxY, width: rect.width, height: rect.height),
			styleMask: .borderless, backing: .buffered, defer: false)
		window.isReleasedWhenClosed = false
		window.isOpaque = false
		window.backgroundColor = .clear
		window.hasShadow = false
		window.ignoresMouseEvents = true
		window.level = .statusBar
		window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
		window.setAccessibilityElement(false)
		let view = NSView()
		view.wantsLayer = true
		window.contentView = view
		let layer = CALayer()
		layer.frame = CGRect(origin: .zero, size: rect.size)
		layer.backgroundColor = NSColor.black.cgColor
		layer.opacity = 0.002
		let change = CABasicAnimation(keyPath: "opacity")
		change.fromValue = 0.001
		change.toValue = 0.003
		change.duration = 0.5
		change.autoreverses = true
		change.repeatCount = .infinity
		layer.add(change, forKey: "change")
		view.layer?.addSublayer(layer)
		window.orderFrontRegardless()
	}

	func lift() { window.close() }
}
