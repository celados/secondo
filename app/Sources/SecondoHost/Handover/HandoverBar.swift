import AppKit
import SwiftUI

/// What the bar at the foot of the screen says while a window changes hands.
enum HandoverState: Equatable {
	case taking
	/// `paused`: a film waits.
	case yours(agent: Agent?, paused: Bool)
	case returning
	/// It would not come over; the agent keeps it.
	case failed(agent: Agent?)
}

extension Desk {
	/// The bar is there exactly as long as a session is not, or not quite, the agent's.
	var handover: HandoverState? {
		if let session = sessions.first(where: { $0.control != .agent }) {
			switch session.control {
			case .taking: return .taking
			case .returning: return .returning
			default: return .yours(agent: session.agent, paused: session.film != .none)
			}
		}
		return refused.map { .failed(agent: $0.agent) }
	}
}

struct HandoverView: View {
	let state: HandoverState
	var giveBack: () -> Void = {}
	var dismiss: () -> Void = {}

	var body: some View {
		HStack(spacing: 14) {
			switch state {
			case .taking: busy(t("Taking over…", "正在接手…"))
			case .returning: busy(t("Handing back…", "正在交还…"))
			case .yours(let agent, let paused):
				Text(
					paused
						? t("You have control. The recording is paused.", "你在操作，录制已暂停")
						: t("You have control.", "你在操作"))
				Button(action: giveBack) {
					Text(t("Hand back to \(agent?.name ?? "the agent")", "交还给 \(agent?.name ?? "Agent")"))
				}
				.buttonStyle(InkButton(large: true))
			case .failed(let agent):
				Text(
					t("This window cannot be moved here. \(agent?.name ?? "The agent") carries on.",
						"这个窗口搬不过来，\(agent?.name ?? "Agent") 会继续操作。"))
				Button(t("OK", "好"), action: dismiss).buttonStyle(InkButton(kind: .quiet, large: true))
			}
		}
		.font(.system(size: 13, weight: .medium))
		.fixedSize()
		.padding(.leading, 18)
		.padding(.trailing, trailing)
		.frame(height: 46)
	}

	private var trailing: CGFloat {
		switch state {
		case .taking, .returning: 18
		default: 8
		}
	}

	private func busy(_ text: String) -> some View {
		HStack(spacing: 8) {
			ProgressView().controlSize(.small)
			Text(text)
		}
	}
}

/// Follows the desk; there while there is something to say.
@MainActor final class HandoverBar {
	private let desk: Desk
	private let giveBack: () -> Void
	private var panel: FloatingPanel?

	init(desk: Desk, giveBack: @escaping () -> Void) {
		self.desk = desk
		self.giveBack = giveBack
		show()
	}

	private func show() {
		let state = withObservationTracking { desk.handover } onChange: { [weak self] in
			Task { @MainActor in self?.show() }
		}
		guard let state else {
			panel?.orderOut(nil)
			panel = nil
			return
		}
		let panel = panel ?? FloatingPanel()
		self.panel = panel
		let view = HandoverView(state: state, giveBack: giveBack, dismiss: { [weak self] in self?.desk.refused = nil })
		let face = Face(view.background(Material(shape: 14)))
		panel.contentView = face
		// Where the person is; it stays there while its words change.
		let screen = panel.isVisible ? panel.screen : NSScreen.pointed
		let free = screen?.visibleFrame ?? .zero
		let size = face.fittingSize
		panel.setFrame(
			CGRect(x: (free.midX - size.width / 2).rounded(), y: free.minY + 16, width: size.width, height: size.height),
			display: true)
		panel.orderFrontRegardless()
		panel.invalidateShadow()
	}
}

/// Lies over everything, on every desktop, and never takes the keyboard.
class FloatingPanel: NSPanel {
	init() {
		super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
		isReleasedWhenClosed = false
		isOpaque = false
		backgroundColor = .clear
		hasShadow = true
		level = .statusBar
		hidesOnDeactivate = false
		collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
	}

	override var canBecomeKey: Bool { false }
	override var canBecomeMain: Bool { false }
}

extension NSScreen {
	/// The one the pointer is on.
	static var pointed: NSScreen? {
		screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? main
	}

	/// The free part of it, in global points with a top-left origin.
	var free: CGRect {
		let height = CGDisplayBounds(CGMainDisplayID()).height
		return CGRect(
			x: visibleFrame.minX, y: height - visibleFrame.maxY, width: visibleFrame.width, height: visibleFrame.height)
	}
}
