import SwiftUI

/// What a person can do from the panel.
struct DeskActions {
	/// Shows the window's living picture.
	var look: (ObjectIdentifier) -> Void = { _ in }
	var take: (ObjectIdentifier) -> Void = { _ in }
	var giveBack: (ObjectIdentifier) -> Void = { _ in }
	var stopFilming: (ObjectIdentifier) -> Void = { _ in }
	var end: (ObjectIdentifier) -> Void = { _ in }
	var fix: () -> Void = {}
	var recordings: () -> Void = {}
	var settings: () -> Void = {}
	var quit: () -> Void = {}
}

/// A row shows how things are; what can be done with it appears under the pointer
/// or the keyboard, so it stays as wide with ten actions as with one.
struct PanelView: View {
	let desk: Desk
	let actions: DeskActions
	static let width: CGFloat = 300

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			if !desk.missing.isEmpty {
				Missing(permissions: desk.missing, fix: actions.fix)
				if !desk.sessions.isEmpty { line }
			}
			if desk.sessions.isEmpty, desk.missing.isEmpty {
				Text(t("No agent is using this Mac", "没有 Agent 在操作这台 Mac"))
					.foregroundStyle(.secondary).padding(.horizontal, 10).padding(.vertical, 9)
			}
			ForEach(desk.sessions) { session in
				SessionRow(
					session: session, picture: desk.pictures[session.id], blocked: !desk.missing.isEmpty,
					look: { actions.look(session.id) }, take: { actions.take(session.id) }, giveBack: { actions.giveBack(session.id) },
					stopFilming: { actions.stopFilming(session.id) }, end: { actions.end(session.id) })
			}
			line
			FootRow(title: t("Recordings", "录像"), action: actions.recordings)
			FootRow(title: t("Settings", "设置"), action: actions.settings)
			FootRow(title: t("Quit Secondo", "退出 Secondo"), action: actions.quit)
		}
		.font(.system(size: 13))
		.padding(6)
		.frame(width: Self.width)
		.fixedSize(horizontal: false, vertical: true)
	}

	private var line: some View { Divider().padding(.horizontal, 10).padding(.vertical, 5) }
}

private struct Missing: View {
	let permissions: [Permission]
	let fix: () -> Void

	var body: some View {
		VStack(alignment: .leading, spacing: 3) {
			Text(t("Secondo needs your permission", "Secondo 需要你打开权限")).fontWeight(.medium)
			Text(
				t("Agents can go on once \(permissions.map(\.name).formatted(.list(type: .and))) is on.",
					"打开“\(permissions.map(\.name).joined(separator: "”和“"))”后，Agent 才能继续。")
			)
			.foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
			Button(t("Turn on", "去打开"), action: fix).buttonStyle(InkButton()).padding(.top, 6)
		}
		.padding(.horizontal, 10).padding(.vertical, 8)
	}
}

private struct SessionRow: View {
	let session: Desk.Session
	let picture: CGImage?
	let blocked: Bool
	let look: () -> Void
	let take: () -> Void
	let giveBack: () -> Void
	let stopFilming: () -> Void
	let end: () -> Void
	@State private var hovering = false
	@Environment(\.accessibilityVoiceOverEnabled) private var spoken
	/// Its actions show. What does not show, VoiceOver does not find either.
	private var acting: Bool { hovering || KeyboardUse.shared.now || spoken }

	var body: some View {
		HStack(alignment: .top, spacing: 10) {
			Button(action: look) { thumbnail }
				.buttonStyle(PlainInk())
				.accessibilityLabel(t("Watch", "查看画面")).help(t("Watch", "查看画面"))
				.disabled(session.control != .agent || session.ending)
			VStack(alignment: .leading, spacing: 2) {
				Text(session.title).fontWeight(.medium).lineLimit(1).truncationMode(.tail)
				Text(state).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
				if session.film != .none { FilmState(film: session.film, stop: stopFilming) }
			}
			.padding(.trailing, acting ? 96 : session.control == .user ? 60 : 0)
			.frame(maxWidth: .infinity, alignment: .leading)
		}
		.overlay(alignment: .topTrailing) {
			HStack(spacing: 5) {
				// Always there: the agent waits for it.
				if session.control == .user {
					Button(t("Hand back", "交还"), action: giveBack).buttonStyle(InkButton())
				} else if session.control == .agent {
					Button(t("Take over", "接手"), action: take).buttonStyle(InkButton()).opacity(acting ? 1 : 0)
				}
				if acting || session.control != .user {
					Menu {
						menu
					} label: {
						Image(systemName: "ellipsis").accessibilityLabel(t("More", "更多"))
					}
					.menuStyle(.button).buttonStyle(InkButton(kind: .quiet)).menuIndicator(.hidden)
					.opacity(acting ? 1 : 0)
				}
			}
			.fixedSize()
			.disabled(session.ending)
		}
		.padding(8)
		.background(.primary.opacity(hovering ? 0.05 : 0), in: .rect(cornerRadius: 8, style: .continuous))
		.contentShape(.rect)
		.onHover { hovering = $0 }
		.contextMenu { menu }
		.help([session.agent?.name, session.thread].compactMap { $0 }.joined(separator: " · "))
		.accessibilityElement(children: .contain)
	}

	private var state: String {
		if session.ending { return t("Ending…", "正在结束…") }
		switch session.control {
		case .taking: return t("Taking over…", "正在接手…")
		case .user: return t("You have control", "你在操作")
		case .returning: return t("Handing back…", "正在交还…")
		case .agent: break
		}
		if blocked { return t("Waiting for the permission", "等你打开权限") }
		return session.doing?.sentence ?? t("Between steps", "等待下一步")
	}

	@ViewBuilder private var menu: some View {
		if session.film != .none { Button(t("Stop recording", "停止录制"), action: stopFilming) }
		// Loses what is not saved, so it is last and by itself.
		if session.film != .none { Divider() }
		Button(t("End session", "结束会话"), role: .destructive, action: end)
	}

	private var thumbnail: some View {
		ZStack {
			if let picture {
				Image(decorative: picture, scale: 2).resizable().scaledToFill()
			} else {
				Rectangle().fill(.primary.opacity(0.07))
			}
		}
		.frame(width: 76, height: 46)
		.clipShape(.rect(cornerRadius: 5, style: .continuous))
		.overlay { RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(.primary.opacity(0.14), lineWidth: 0.5) }
		.overlay(alignment: .bottomTrailing) {
			AgentIcon(agent: session.agent)
				.frame(width: 13, height: 13).padding(3)
				.background(Color(nsColor: Ink.page), in: .rect(cornerRadius: 5, style: .continuous))
				.shadow(color: .black.opacity(0.25), radius: 1.5, y: 0.5)
				.offset(x: 5, y: 5)
		}
	}
}

/// The state that stops it: under the pointer the dot is a stop button.
private struct FilmState: View {
	let film: Desk.Film
	let stop: () -> Void
	@State private var hovering = false

	var body: some View {
		Button(action: stop) {
			HStack(spacing: 5) {
				RoundedRectangle(cornerRadius: hovering ? 1.5 : 4)
					.fill(film.isFilming ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
					.frame(width: 8, height: 8)
				if hovering {
					Text(t("Stop recording", "停止录制"))
				} else {
					TimelineView(.periodic(from: .now, by: 1)) { context in
						Text(
							(film.isFilming ? t("Recording ", "录制中 ") : t("Recording paused ", "录制已暂停 "))
								+ clock(film.elapsed(at: context.date))
						)
						.monospacedDigit()
					}
				}
			}
			.font(.system(size: 12))
			.foregroundStyle(film.isFilming || hovering ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
			.padding(.vertical, 1)
			.contentShape(.rect)
		}
		.buttonStyle(PlainInk())
		.onHover { hovering = $0 }
		.accessibilityLabel(t("Stop recording", "停止录制"))
		.accessibilityValue(film.isFilming ? t("Recording", "录制中") : t("Recording paused", "录制已暂停"))
	}
}

private struct FootRow: View {
	let title: String
	let action: () -> Void
	@State private var hovering = false

	var body: some View {
		Button(action: action) {
			Text(title)
				.frame(maxWidth: .infinity, alignment: .leading)
				.padding(.horizontal, 10).padding(.vertical, 5)
				.background(.primary.opacity(hovering ? 0.08 : 0), in: .rect(cornerRadius: 6, style: .continuous))
				.contentShape(.rect)
		}
		.buttonStyle(PlainInk())
		.onHover { hovering = $0 }
	}
}

/// `0:24`, `1:02:03`.
func clock(_ seconds: TimeInterval) -> String {
	let all = Int(seconds)
	let (hours, minutes, rest) = (all / 3600, all / 60 % 60, all % 60)
	return hours > 0 ? String(format: "%d:%02d:%02d", hours, minutes, rest) : String(format: "%d:%02d", minutes, rest)
}
