import AVFoundation
import SwiftUI

/// Every page is one picture above one line with its button. The window keeps
/// its size and the button its place; only the picture changes.
struct OnboardingView: View {
	let model: Onboarding
	static let size = CGSize(width: 560, height: 420)

	var body: some View {
		page.frame(width: Self.size.width, height: Self.size.height)
	}

	@ViewBuilder private var page: some View {
		switch model.page {
		case .install:
			Sheet(
				t("Drag Secondo into Applications", "把 Secondo 拖进“应用程序”"),
				t("Then open it from there.", "然后从那里打开。")
			) {
				HStack(spacing: 38) {
					AppIcon(size: 92)
					Image(systemName: "arrow.right").font(.system(size: 28, weight: .light)).foregroundStyle(.secondary)
					Image(nsImage: NSWorkspace.shared.icon(forFile: "/Applications")).resizable().frame(width: 92, height: 92)
				}
				.accessibilityHidden(true)
			}
		case .welcome:
			Sheet(
				t("Agents use this Mac. You keep using yours.", "让 Agent 用这台 Mac，你照常用你的"),
				t("They click, type and record in windows of their own, out of your way.",
					"它在你看不见的窗口里点按、打字和录屏，不抢你的鼠标和键盘。")
			) {
				TwoWindows()
			} foot: {
				MainButton(t("Set up", "开始设置")) { model.start() }
			}
		case .permissions:
			asking(
				Permission.allCases, t("Turn on two permissions", "打开两项权限"),
				t("macOS wants you to do this yourself.", "系统要求由你亲自打开。"))
		case .repair(let missing):
			asking(
				missing,
				missing.count == 1
					? t("Turn \(missing[0].name) back on", "重新打开\(missing[0].name)权限")
					: t("Turn the permissions back on", "重新打开权限"),
				t("macOS took it away. Agents cannot go on without it.", "系统收回了权限，Agent 要等它打开才能继续。"))
		case .reopen:
			Sheet(
				t("Reopen Secondo to use it", "重新打开后生效"),
				t("The permission is on. Secondo has to start again to get it; that ends what agents have open.",
					"权限已经打开，Secondo 要重启一次才能用上。Agent 正在用的窗口会关掉。")
			) {
				rows(Permission.allCases)
			} foot: {
				MainButton(t("Reopen", "重新打开")) { model.reopen() }
			}
		case .tryOut: TryOut(model: model)
		case .ready: Ready(model: model)
		}
	}

	private func asking(_ permissions: [Permission], _ title: String, _ lead: String) -> some View {
		Sheet(title, lead) {
			rows(permissions)
		} foot: {
			if let asking = model.asking {
				Button(t("Open Settings again", "再次打开设置")) { model.ask(for: asking) }
					.buttonStyle(InkButton(kind: .quiet, large: true))
			} else if let next = permissions.first(where: { !model.grants.fresh[$0] }) {
				MainButton(t("Allow \(next.name)", "允许\(next.name)")) { model.ask(for: next) }
			}
		}
	}

	private func rows(_ permissions: [Permission]) -> some View {
		Card {
			ForEach(permissions, id: \.self) { permission in
				if permission != permissions.first { Divider().padding(.leading, 60) }
				PermissionRow(
					permission: permission, on: model.grants.fresh[permission], asking: model.asking == permission)
			}
		}
	}
}

/// The picture, then the line and its buttons.
private struct Sheet<Stage: View, Foot: View>: View {
	let title: String
	let lead: String
	@ViewBuilder let stage: Stage
	@ViewBuilder let foot: Foot

	init(
		_ title: String, _ lead: String, @ViewBuilder stage: () -> Stage, @ViewBuilder foot: () -> Foot = { EmptyView() }
	) {
		self.title = title
		self.lead = lead
		self.stage = stage()
		self.foot = foot()
	}

	var body: some View {
		VStack(spacing: 0) {
			stage
				.frame(maxWidth: .infinity, maxHeight: .infinity)
				.background(Ink.stage)
				.clipped()
			HStack(spacing: 24) {
				VStack(alignment: .leading, spacing: 5) {
					Text(title).font(.system(size: 17, weight: .semibold))
					Text(lead).font(.system(size: 13)).foregroundStyle(.secondary).lineSpacing(2)
				}
				.fixedSize(horizontal: false, vertical: true)
				Spacer(minLength: 0)
				HStack(spacing: 8) { foot }.fixedSize()
			}
			.padding(.horizontal, 28)
			.frame(height: 108)
		}
	}
}

private struct MainButton: View {
	let title: String
	let action: () -> Void

	init(_ title: String, _ action: @escaping () -> Void) {
		self.title = title
		self.action = action
	}

	var body: some View {
		Button(title, action: action).buttonStyle(InkButton(large: true)).keyboardShortcut(.defaultAction)
	}
}

/// Rows on the stage.
private struct Card<Content: View>: View {
	@ViewBuilder let content: Content

	var body: some View {
		VStack(spacing: 0) { content }
			.font(.system(size: 13))
			.frame(width: 440)
			.onStage()
	}
}

extension View {
	fileprivate func onStage(corner: CGFloat = 12) -> some View {
		background(Ink.card)
			.clipShape(.rect(cornerRadius: corner, style: .continuous))
			.overlay { RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(.primary.opacity(0.08), lineWidth: 0.5) }
			.shadow(color: .black.opacity(0.14), radius: 14, y: 6)
	}
}

private struct PermissionRow: View {
	let permission: Permission
	let on: Bool
	let asking: Bool

	var body: some View {
		HStack(spacing: 12) {
			Image(systemName: permission.symbol)
				.font(.system(size: 14)).frame(width: 32, height: 32)
				.background(.primary.opacity(0.06), in: .rect(cornerRadius: 8, style: .continuous))
				.accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 2) {
				Text(permission.name).fontWeight(.medium)
				Text(permission.why).font(.system(size: 12)).foregroundStyle(.secondary)
			}
			Spacer()
			Group {
				if on {
					Label(t("On", "已打开"), systemImage: "checkmark").foregroundStyle(Ink.agent)
				} else {
					Text(asking ? t("In System Settings…", "正在系统设置里打开…") : t("Off", "未打开")).foregroundStyle(.secondary)
				}
			}
			.font(.system(size: 12, weight: .medium))
		}
		.padding(.horizontal, 16).padding(.vertical, 14)
		.accessibilityElement(children: .combine)
	}
}

/// Yours in front, the agent's at work behind it.
private struct TwoWindows: View {
	var body: some View {
		ZStack {
			PracticeWindowPicture(width: 312, price: "64", saved: true)
				.overlay(alignment: .topLeading) {
					Pointer(color: Ink.agent).offset(x: 176, y: 160)
				}
				.offset(x: 72, y: -14)
			VStack(alignment: .leading, spacing: 11) {
				HStack(spacing: 5) {
					ForEach([0xFF5F57, 0xFEBC2E, 0x28C840], id: \.self) { rgb in
						Circle().fill(Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255))
							.frame(width: 8, height: 8)
					}
				}
				.padding(.bottom, 6)
				ForEach([0.52, 0.94, 0.86, 0.9, 0.4], id: \.self) { part in
					Capsule().fill(.primary.opacity(part == 0.52 ? 0.3 : 0.11)).frame(width: 164 * part, height: part == 0.52 ? 8 : 6)
				}
				Spacer(minLength: 0)
			}
			.padding(13)
			.frame(width: 190, height: 150, alignment: .topLeading)
			.onStage(corner: 9)
			.overlay(alignment: .topLeading) { Pointer(color: .black).offset(x: 92, y: 104) }
			.offset(x: -146, y: 48)
		}
		.accessibilityHidden(true)
	}
}

private struct Pointer: View {
	let color: Color
	var body: some View {
		ZStack {
			Image(systemName: "cursorarrow").font(.system(size: 21, weight: .black)).foregroundStyle(.white)
			Image(systemName: "cursorarrow").font(.system(size: 18, weight: .bold)).foregroundStyle(color)
		}
		.shadow(color: .black.opacity(0.25), radius: 2, y: 1)
	}
}

/// The window to practise on, drawn where its film will be.
private struct PracticeWindowPicture: View {
	let width: CGFloat
	var price = "59"
	var saved = false
	var film: URL?

	var body: some View {
		let scale = width / PracticeWindow.size.width
		ZStack {
			PracticeView(price: price, saved: saved, picture: true)
				.scaleEffect(scale)
				.frame(width: width, height: PracticeWindow.size.height * scale)
				.allowsHitTesting(false).accessibilityHidden(true)
			if let film { LoopingFilm(url: film) }
		}
		.frame(width: width, height: PracticeWindow.size.height * scale)
		.onStage(corner: 10)
	}
}

private struct TryOut: View {
	let model: Onboarding

	var body: some View {
		Sheet(title, lead) {
			PracticeWindowPicture(width: 384, film: film).opacity(model.trial == .running ? 0.55 : 1)
		} foot: {
			switch model.trial {
			case .ready: MainButton(t("Start", "开始"), model.tryOut)
			case .running: ProgressView().controlSize(.small)
			case .film:
				Button(t("Do it again", "再试一次")) { model.tryOut() }.buttonStyle(InkButton(kind: .quiet, large: true))
				MainButton(t("Continue", "继续"), model.finish)
			case .failed(_, let permission):
				Button(t("Open Settings", "打开设置")) { model.openSettings(permission) }
					.buttonStyle(InkButton(kind: .quiet, large: true))
				MainButton(t("Try again", "重试"), model.tryOut)
			}
		}
	}

	private var film: URL? {
		if case .film(let url) = model.trial { url } else { nil }
	}

	private var title: String {
		switch model.trial {
		case .ready: t("Try it once", "试一次")
		case .running: t("Working in the background…", "正在后台操作…")
		case .film: t("It works", "录到了")
		case .failed: t("That did not work", "没有成功")
		}
	}

	private var lead: String {
		switch model.trial {
		case .ready:
			t("Secondo changes a price in a window behind the others, and films it. macOS may ask once more: choose Allow.",
				"Secondo 会在后面的窗口里改一个价格并录下来。\n系统可能再问一次，选“允许”。")
		case .running: t("Your pointer and keyboard stay yours.", "你的鼠标和键盘不受影响。")
		case .film: t("Filmed just now, in the background.", "刚才在后台录下的。")
		case .failed(let why, _): why
		}
	}
}

private struct Ready: View {
	let model: Onboarding

	private var sentence: String {
		t("Run `\(model.command) --help` and learn to use this Mac.", "运行 \(model.command) --help，学会使用这台 Mac。")
	}

	var body: some View {
		Sheet(t("All set", "设置好了"), t("Send your agent the line above.", "把上面这句话发给你的 Agent。")) {
			VStack(spacing: 14) {
				Card {
					HStack(spacing: 12) {
						Text(sentence).font(.system(size: 14, weight: .medium)).textSelection(.enabled)
							.fixedSize(horizontal: false, vertical: true)
						Spacer(minLength: 0)
						CopyButton(text: sentence)
					}
					.padding(16)
				}
				Card {
					Toggle(isOn: Binding { model.login.on } set: { model.login.set($0) }) {
						Text(t("Open at login", "登录时自动打开")).frame(maxWidth: .infinity, alignment: .leading)
					}
					.toggleStyle(.switch).controlSize(.small).tint(Ink.agent)
					.padding(.horizontal, 16).padding(.vertical, 12)
					browser
				}
			}
		} foot: {
			MainButton(t("Done", "完成")) { model.close() }
		}
	}

	@ViewBuilder private var browser: some View {
		switch model.browser {
		case .unknown, .ready: EmptyView()
		case .fetching(let received, let expected):
			Divider().padding(.leading, 16)
			VStack(spacing: 7) {
				HStack {
					Text(t("Downloading the agents' own browser", "正在下载 Agent 专用的浏览器"))
					Spacer()
					Text(verbatim: "\(received / 1_000_000) / \(expected / 1_000_000) MB")
						.monospacedDigit().foregroundStyle(.secondary)
				}
				ProgressView(value: Double(received), total: Double(max(expected, 1))).tint(Ink.agent)
			}
			.padding(.horizontal, 16).padding(.vertical, 12)
		case .failed:
			Divider().padding(.leading, 16)
			Text(t("The agents' browser did not download; its first use tries again.", "Agent 专用的浏览器没有下载成功，第一次用到时会再试。"))
				.foregroundStyle(.secondary)
				.frame(maxWidth: .infinity, alignment: .leading)
				.padding(.horizontal, 16).padding(.vertical, 12)
		}
	}
}

struct AppIcon: View {
	let size: CGFloat
	var body: some View {
		Image(nsImage: NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath))
			.resizable().frame(width: size, height: size).accessibilityHidden(true)
	}
}

/// Only the film: a player view would show its black behind it.
private struct LoopingFilm: NSViewRepresentable {
	let url: URL

	func makeNSView(context: Context) -> NSView {
		let player = AVQueuePlayer()
		context.coordinator.looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: url))
		let layer = AVPlayerLayer(player: player)
		layer.videoGravity = .resizeAspectFill
		let view = NSView()
		view.layer = layer
		view.wantsLayer = true
		player.play()
		return view
	}

	func updateNSView(_: NSView, context _: Context) {}
	func makeCoordinator() -> Coordinator { Coordinator() }
	final class Coordinator { var looper: AVPlayerLooper? }
}
