import AppKit
import SwiftUI

/// How things stand on this Mac, looked at whenever the window comes to the front.
@MainActor @Observable private final class Found {
	var providers: [Provider] = []
	var missing: [Permission] = []
}

@MainActor final class ChoicesWindow: SetupWindow, NSWindowDelegate {
	private let login = LoginItem()
	private let found = Found()

	init(_ settings: Settings, _ desk: Desk, version: String, fix: @escaping () -> Void, films: @escaping () -> Void) {
		super.init(EmptyView(), size: .zero)
		title = t("Settings", "设置")
		contentView = Face(
			SettingsRoot(settings: settings, desk: desk, login: login, found: found, version: version, fix: fix, films: films)
				.onGeometryChange(for: CGSize.self) { $0.size } action: { [weak self] in self?.setContentSize($0) })
		setContentSize(contentView?.fittingSize ?? .zero)
		delegate = self
		center()
	}

	func open() {
		look()
		KeyboardUse.shared.forget()
		makeKeyAndOrderFront(nil)
		NSApp.activate()
	}

	func windowDidBecomeKey(_: Notification) { look() }

	private func look() {
		login.look()
		found.missing = Permissions.own().missing
		Task { found.providers = Provider.found(in: await Command.status()) }
	}
}

private struct SettingsRoot: View {
	let settings: Settings
	let desk: Desk
	let login: LoginItem
	let found: Found
	let version: String
	let fix: () -> Void
	let films: () -> Void

	var body: some View {
		SettingsView(
			settings: settings, login: login, missing: Permission.allCases.filter { desk.missing.contains($0) || found.missing.contains($0) }, providers: found.providers, version: version, fix: fix,
			films: films)
	}
}
