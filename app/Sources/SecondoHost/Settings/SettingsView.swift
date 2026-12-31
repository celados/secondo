import SwiftUI

/// All of it on one page.
struct SettingsView: View {
	@Bindable var settings: Settings
	let login: LoginItem
	let missing: [Permission]
	let providers: [Provider]
	let version: String
	var fix: () -> Void = {}
	var films: () -> Void = {}
	static let width: CGFloat = 460

	var body: some View {
		VStack(alignment: .leading, spacing: 14) {
			Group {
				choice(t("Open at login", "登录时自动打开"), Binding { login.on } set: { login.set($0) })
				choice(t("Show what an agent does while its window is covered", "Agent 的窗口被挡住时显示浮窗"), $settings.showsGlance)
				choice(t("Show a card when a recording ends", "录完后显示卡片"), $settings.showsFilmCard)
			}
			.grouped()
			Group {
				ForEach(Permission.allCases, id: \.self) { permission in
					Row(permission.name) {
						if missing.contains(permission) {
							Button(t("Turn on", "去打开"), action: fix).buttonStyle(InkButton())
						} else {
							Text(t("Allowed", "已允许")).foregroundStyle(Ink.agent)
						}
					}
				}
			}
			.grouped()
			Group {
				Row(t("Recordings are kept in", "录像存放在")) {
					Button(t("Movies / Secondo", "影片 / Secondo"), action: films).buttonStyle(InkButton(kind: .quiet))
				}
			}
			.grouped()
			if !providers.isEmpty {
				VStack(alignment: .leading, spacing: 6) {
					Text(t("Other ways to use this Mac", "其他操作方式")).font(.system(size: 12)).foregroundStyle(.secondary).padding(.leading, 14)
					ForEach(providers, id: \.self) { provider in
						Row(provider.name) { Text(t("Available", "可用")).foregroundStyle(.secondary) }
					}
					.grouped()
				}
			}
			Group {
				Row(t("Version \(version)", "版本 \(version)")) {
					Text(t("Updates itself when no agent is using it", "自动更新，空闲时安装")).foregroundStyle(.secondary)
				}
			}
			.grouped()
		}
		.font(.system(size: 13))
		.padding(.horizontal, 24).padding(.top, 48).padding(.bottom, 24)
		.frame(width: Self.width)
		.overlay(alignment: .top) {
			Text(t("Settings", "设置")).font(.system(size: 13, weight: .semibold)).frame(height: 32).allowsHitTesting(false)
		}
		.fixedSize(horizontal: false, vertical: true)
	}

	private func choice(_ title: String, _ on: Binding<Bool>) -> some View {
		Row(title) { Toggle(title, isOn: on).labelsHidden().toggleStyle(.switch).controlSize(.small).tint(Ink.agent) }
	}
}

private struct Row<Value: View>: View {
	let title: String
	let value: Value

	init(_ title: String, @ViewBuilder value: () -> Value) {
		self.title = title
		self.value = value()
	}

	var body: some View {
		HStack(spacing: 12) {
			Text(title).fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 0)
			value
		}
		.padding(.horizontal, 14).frame(minHeight: 40)
	}
}

extension View {
	/// Each view of a group a row, with lines between.
	fileprivate func grouped() -> some View {
		VStack(spacing: 0) {
			Group(subviews: self) { rows in
				ForEach(rows.indices, id: \.self) { index in
					if index > 0 { Divider().padding(.leading, 14) }
					rows[index]
				}
			}
		}
		.background(.primary.opacity(0.045), in: .rect(cornerRadius: 10, style: .continuous))
	}
}
