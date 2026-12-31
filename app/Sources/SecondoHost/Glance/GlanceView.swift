import AppKit
import SwiftUI

/// What the floating picture draws. The frames go straight to a layer.
@MainActor @Observable final class GlanceModel {
	private let desk: Desk
	var id: ObjectIdentifier? { didSet { last = desk.sessions.first { $0.id == id } ?? last } }
	/// The picture outlives its session by the moment it takes to go.
	private var last: Desk.Session?
	var session: Desk.Session? { desk.sessions.first { $0.id == id } ?? last }
	/// Of the window, for the picture's shape.
	var size = CGSize(width: 16, height: 9)
	var large = false
	/// Where the agent's pointer is in the window, by fractions.
	var pointer: CGPoint?
	@ObservationIgnored let picture = CALayer()

	init(_ desk: Desk) {
		self.desk = desk
		picture.contentsGravity = .resizeAspectFill
		picture.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
	}

	var width: CGFloat { large ? 720 : 320 }
	/// A tall window is not to fill the screen.
	var shape: CGSize {
		let ratio = min(max(size.height / max(size.width, 1), 0.4), 1.1)
		return CGSize(width: width, height: (width * ratio).rounded())
	}
}

struct GlanceActions {
	var take: () -> Void = {}
	var hide: () -> Void = {}
	var stopFilming: () -> Void = {}
	var resize: () -> Void = {}
	/// With the pointer; true once it is let go.
	var drag: (Bool) -> Void = { _ in }
}

/// A look at the agent's window. It is only looked at: whoever wants to act in it takes over.
struct GlanceView: View {
	let model: GlanceModel
	let actions: GlanceActions
	@State private var hovering = false

	var body: some View {
		if let session = model.session {
			VStack(spacing: 0) {
				picture(session)
				foot(session)
			}
			.frame(width: model.width)
			.background(Color(nsColor: Ink.page))
			.clipShape(.rect(cornerRadius: 12, style: .continuous))
			.overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.primary.opacity(0.14), lineWidth: 0.5) }
			.onHover { hovering = $0 }
			.accessibilityElement(children: .contain)
			.accessibilityLabel(session.title)
			// The button for it shows under the pointer only.
			.accessibilityAction(named: t("Hide", "收起"), actions.hide)
		}
	}

	private func picture(_ session: Desk.Session) -> some View {
		LayerView(layer: model.picture)
			.frame(width: model.shape.width, height: model.shape.height)
			.background(Ink.stage)
			.overlay {
				if let pointer = model.pointer {
					Image(nsImage: NSCursor.arrow.image)
						.shadow(color: .black.opacity(0.3), radius: 1, y: 1)
						// The arrow's tip is the point, not its middle.
						.offset(x: 4, y: 6)
						.position(x: pointer.x * model.shape.width, y: pointer.y * model.shape.height)
						.animation(.linear(duration: 0.07), value: pointer)
						.accessibilityHidden(true)
				}
			}
			.clipped()
			.contentShape(.rect)
			.onTapGesture(perform: actions.resize)
			// `.global` would move along with the window.
			.gesture(DragGesture(minimumDistance: 4).onChanged { _ in actions.drag(false) }.onEnded { _ in actions.drag(true) })
			.accessibilityElement()
			.accessibilityAddTraits(.isButton)
			.accessibilityLabel(model.large ? t("Make smaller", "缩小") : t("Make larger", "放大"))
			.accessibilityAction(.default, actions.resize)
			.overlay(alignment: .topLeading) {
				if session.film != .none { FilmBadge(film: session.film, stop: actions.stopFilming).padding(8) }
			}
			.overlay(alignment: .topTrailing) {
				Button(action: actions.hide) {
					Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
						.frame(width: 22, height: 22).background(.black.opacity(0.55), in: .circle).contentShape(.circle)
				}
				.buttonStyle(PlainInk())
				.accessibilityLabel(t("Hide", "收起")).help(t("Hide for this session", "这个会话不再弹出"))
				.opacity(hovering ? 1 : 0).padding(8)
			}
	}

	private func foot(_ session: Desk.Session) -> some View {
		HStack(spacing: 8) {
			AgentIcon(agent: session.agent).frame(width: 15, height: 15)
			Text(session.doing?.sentence ?? t("Between steps", "等待下一步"))
				.font(.system(size: 12)).lineLimit(1).truncationMode(.middle)
				.frame(maxWidth: .infinity, alignment: .leading)
			Button(t("Take over", "接手"), action: actions.take).buttonStyle(InkButton())
		}
		.padding(.leading, 11).padding(.trailing, 7)
		.frame(height: 38)
	}
}

/// On a picture, so it brings its own ground.
private struct FilmBadge: View {
	let film: Desk.Film
	let stop: () -> Void

	var body: some View {
		HStack(spacing: 6) {
			Circle().fill(film.isFilming ? AnyShapeStyle(.red) : AnyShapeStyle(.white.opacity(0.6))).frame(width: 7, height: 7)
			TimelineView(.periodic(from: .now, by: 1)) { context in
				Text(clock(film.elapsed(at: context.date))).monospacedDigit()
			}
			Button(action: stop) {
				RoundedRectangle(cornerRadius: 2).fill(.white).frame(width: 8, height: 8).padding(5).contentShape(.rect)
			}
			.buttonStyle(PlainInk())
			.accessibilityLabel(t("Stop recording", "停止录制")).help(t("Stop recording", "停止录制"))
		}
		.font(.system(size: 11, weight: .medium)).foregroundStyle(.white)
		.padding(.leading, 8).padding(.trailing, 3)
		.frame(height: 22)
		.background(.black.opacity(0.55), in: .capsule)
	}
}

/// On the upper edge of a window the person can see.
struct StripView: View {
	let session: Desk.Session
	let take: () -> Void
	static let height: CGFloat = 32

	var body: some View {
		HStack(spacing: 8) {
			AgentIcon(agent: session.agent).frame(width: 14, height: 14)
			Text(t("\(session.agent?.name ?? "An agent") is at work", "\(session.agent?.name ?? "Agent") 在操作"))
				.font(.system(size: 12, weight: .medium))
			Button(t("Take over", "接手"), action: take).buttonStyle(InkButton())
		}
		.fixedSize()
		.padding(.leading, 11).padding(.trailing, 4)
		.frame(height: Self.height)
	}
}

private struct LayerView: NSViewRepresentable {
	let layer: CALayer

	func makeNSView(context _: Context) -> NSView {
		let view = Holder()
		view.wantsLayer = true
		view.layer?.masksToBounds = true
		view.layer?.addSublayer(layer)
		return view
	}

	func updateNSView(_: NSView, context _: Context) {}

	private final class Holder: NSView {
		override func layout() {
			super.layout()
			layer?.sublayers?.first?.frame = bounds
		}
		override func hitTest(_: NSPoint) -> NSView? { nil }
	}
}
