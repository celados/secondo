import AppKit
import QuartzCore

/// The menu bar icon: two keys, yours on the left and the agent's on the right.
/// Whoever is at work has theirs filled.
final class Mark: NSView {
	static let size = NSSize(width: 17, height: 14)
	private static let line = 1.3

	var look = Desk.Look.idle { didSet { if look != oldValue { draw() } } }
	private let yours = CAShapeLayer()
	private let agents = CAShapeLayer()

	init() {
		super.init(frame: NSRect(origin: .zero, size: Self.size))
		wantsLayer = true
		for key in [yours, agents] {
			key.lineWidth = Self.line
			layer?.addSublayer(key)
		}
		setAccessibilityElement(false)
		draw()
	}

	@available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

	override var isFlipped: Bool { true }
	/// The status item's button takes the click.
	override func hitTest(_: NSPoint) -> NSView? { nil }
	override func viewDidChangeEffectiveAppearance() { draw() }

	private static func key(x: Double, y: Double, grown: Double = 0) -> CGPath {
		CGPath(
			roundedRect: CGRect(x: x, y: y, width: 5.6, height: 9.6).insetBy(dx: -grown, dy: -grown),
			cornerWidth: 1.8 + grown, cornerHeight: 1.8 + grown, transform: nil)
	}

	private func draw() {
		let color: NSColor =
			switch look {
			case .needsYou: .systemOrange
			case .filming: .systemRed
			default: .labelColor
			}
		let filled = ![.idle, .needsYou, .yours].contains(look)
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		effectiveAppearance.performAsCurrentDrawingAppearance {
			for key in [yours, agents] {
				key.strokeColor = color.cgColor
				key.fillColor = nil
			}
			// Filled to where the outline would end: colors that let through show an outline on a fill.
			yours.path = Self.key(x: 1.2, y: 1, grown: look == .yours ? Self.line / 2 : 0)
			agents.path = Self.key(x: 10, y: 3.4, grown: filled ? Self.line / 2 : 0)
			if look == .yours { (yours.fillColor, yours.strokeColor) = (color.cgColor, nil) }
			if filled { (agents.fillColor, agents.strokeColor) = (color.cgColor, nil) }
		}
		CATransaction.commit()
		// It breathes while something is being done, and stands still between steps.
		agents.removeAnimation(forKey: "breathe")
		guard look == .working, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
		let breathe = CABasicAnimation(keyPath: "opacity")
		breathe.fromValue = 1
		breathe.toValue = 0.35
		breathe.duration = 1.1
		breathe.autoreverses = true
		breathe.repeatCount = .infinity
		breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
		agents.add(breathe, forKey: "breathe")
	}
}
