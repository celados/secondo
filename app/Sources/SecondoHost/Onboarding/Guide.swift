import AppKit
import SwiftUI

/// One permission's guide: opens its page of System Settings and docks a panel
/// beside it with the icon to drag, until the permission is there or the person
/// closes either.
@MainActor final class Guide {
	/// Long enough to see the check mark.
	private static let linger = Duration.milliseconds(1100)
	/// After this long, an accepted drag that changed nothing met a stale entry.
	private static let stuckAfter = Duration.seconds(4)

	private let model: GuideModel
	private let granted: () -> Bool
	private let over: (_ granted: Bool) -> Void
	private let panel: GuidePanel
	private var tracking: Task<Void, Never>?
	private var stuck: Task<Void, Never>?

	/// `granted` is asked often, so it must be cheap.
	init(_ permission: Permission, granted: @escaping () -> Bool, over: @escaping (_ granted: Bool) -> Void) {
		self.granted = granted
		self.over = over
		let model = GuideModel(permission)
		self.model = model
		panel = GuidePanel()
		panel.contentView = Face(GuideView(model: model))
		model.dropped = { [weak self] in self?.waitForGrant() }
		model.back = { [weak self] in self?.end(false) }
	}

	func open() {
		Permissions.openSettings(model.permission.pane)
		tracking = Task { [weak self] in
			var seen = false
			var missing = 0
			while !Task.isCancelled {
				guard let self else { return }
				if granted() { return await finish() }
				switch SettingsWindow.now() {
				case .front(let frame, let visible):
					(seen, missing) = (true, 0)
					show(GuideDock.place(GuidePanel.size, beside: frame, on: visible))
				case .behind:
					(seen, missing) = (true, 0)
					panel.orderOut(nil)
				case .closed:
					panel.orderOut(nil)
					// It takes a moment to open, and flickers between its pages.
					missing += seen ? 1 : 0
					if missing >= 4 { return end(false) }
				}
				try? await Task.sleep(for: .milliseconds(150))
			}
		}
	}

	func close() {
		tracking?.cancel()
		stuck?.cancel()
		panel.orderOut(nil)
	}

	private func end(_ granted: Bool) {
		close()
		over(granted)
	}

	private func finish() async {
		withAnimation(.spring(duration: 0.42, bounce: 0.3)) { model.granted = true }
		try? await Task.sleep(for: Self.linger)
		guard !Task.isCancelled else { return }
		end(true)
	}

	private func waitForGrant() {
		stuck?.cancel()
		stuck = Task { [model] in
			try? await Task.sleep(for: Self.stuckAfter)
			guard !Task.isCancelled else { return }
			withAnimation { model.stuck = true }
		}
	}

	private func show(_ place: GuideDock.Place) {
		model.list = place.list
		if panel.isVisible {
			if panel.frame != place.frame { panel.setFrame(place.frame, display: true) }
			return
		}
		// It comes from the window it belongs to.
		panel.setFrame(place.frame.offsetBy(dx: place.list == .left ? -14 : 14, dy: 0), display: false)
		panel.alphaValue = 0
		panel.orderFrontRegardless()
		NSAnimationContext.runAnimationGroup { context in
			context.duration = 0.24
			context.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1)
			panel.animator().setFrame(place.frame, display: true)
			panel.animator().alphaValue = 1
		}
	}
}

/// Never key: System Settings stays in front, or the drag would not land.
final class GuidePanel: NSPanel {
	static let size = CGSize(width: 246, height: 340)

	init() {
		super.init(
			contentRect: CGRect(origin: .zero, size: Self.size), styleMask: [.borderless, .nonactivatingPanel],
			backing: .buffered, defer: false)
		isReleasedWhenClosed = false
		isOpaque = false
		backgroundColor = .clear
		level = .floating
		hidesOnDeactivate = false
		animationBehavior = .none
		collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
	}

	override var canBecomeKey: Bool { false }
	override var canBecomeMain: Bool { false }
}

@MainActor @Observable final class GuideModel {
	let permission: Permission
	var list = GuideDock.Side.left
	var granted = false
	var stuck = false
	@ObservationIgnored var dropped: () -> Void = {}
	@ObservationIgnored var back: () -> Void = {}

	init(_ permission: Permission) { self.permission = permission }
}

struct GuideView: View {
	let model: GuideModel
	@Environment(\.accessibilityReduceMotion) private var still
	@State private var nudged = false

	var body: some View {
		VStack(spacing: 0) {
			Spacer(minLength: 0)
			Text(title)
				.font(.system(size: 15, weight: .semibold))
				.multilineTextAlignment(.center)
				.fixedSize(horizontal: false, vertical: true)
			icon.frame(width: 76, height: 76).padding(.top, 28).padding(.bottom, 22)
			if !model.granted {
				Text(hint)
					.font(.system(size: 12))
					.foregroundStyle(model.stuck ? AnyShapeStyle(Ink.warn) : AnyShapeStyle(.secondary))
					.multilineTextAlignment(.center)
					.lineSpacing(2)
					.fixedSize(horizontal: false, vertical: true)
			}
			Spacer(minLength: 12)
			if !model.granted {
				Button(t("Back", "返回")) { model.back() }.buttonStyle(InkButton(kind: .quiet))
			}
		}
		.padding(18)
		.frame(width: GuidePanel.size.width, height: GuidePanel.size.height)
		.background(Color(nsColor: Ink.page), in: .rect(cornerRadius: 14, style: .continuous))
		.overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.separator, lineWidth: 0.5) }
	}

	@ViewBuilder private var icon: some View {
		if model.granted {
			Image(systemName: "checkmark.circle.fill")
				.resizable().foregroundStyle(.white, Ink.agent)
				.transition(.scale(scale: 0.5).combined(with: .opacity))
				.accessibilityLabel(t("On", "已打开"))
		} else {
			DragTile { if $0 { model.dropped() } }
				.offset(x: nudged ? (model.list == .left ? -18 : 18) : 0)
				.task {
					// Says which way, now and then.
					while !still, !Task.isCancelled {
						try? await Task.sleep(for: .seconds(1.4))
						withAnimation(.easeInOut(duration: 0.55)) { nudged = true }
						try? await Task.sleep(for: .seconds(0.6))
						withAnimation(.easeInOut(duration: 0.55)) { nudged = false }
					}
				}
		}
	}

	private var title: String {
		if model.granted {
			return t("\(model.permission.name) is on", "\(model.permission.name)已打开")
		}
		return model.list == .left
			? t("Drag the icon into the list on the left", "把图标拖进左边的列表")
			: t("Drag the icon into the list on the right", "把图标拖进右边的列表")
	}

	private var hint: String {
		model.stuck
			? t(
				"No effect? An old entry is in the way. Select Secondo in the list, remove it with −, then drag the icon in again.",
				"没有生效？列表里有一条旧的。选中 Secondo，用减号删掉，再拖一次。")
			: t("Already in the list?\nTurn on its switch.", "已经在列表里了？\n打开它右边的开关就行。")
	}
}
