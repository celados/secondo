import AppKit
import SwiftUI

/// The app's few faces: the window that sets it up, the icon and panel in the
/// menu bar, and a notice before the screen changes. None of them takes focus
/// from the app in front except the window, which a person opened.
@MainActor public final class HostUI: NSObject, NSWindowDelegate {
	private let onboarding = Onboarding()
	private var window: NSWindow?
	private var item: StatusItem?
	let settings = Settings()
	private let library = Library()
	private let card = FilmCard()
	private var filmsWindow: FilmsWindow?
	private var settingsWindow: ChoicesWindow?
	var icon: CGRect? { item?.place }

	// MARK: menu bar

	func menuBar(_ desk: Desk, _ actions: DeskActions, photograph: @escaping () async -> Void) {
		item = StatusItem(desk: desk, actions: actions, photograph: photograph)
	}

	/// Quitting ends every session, also one that has no window to show yet.
	func confirmsQuit(_ sessions: [Desk.Session]) -> Bool {
		let alert = NSAlert()
		alert.messageText = t("Quit Secondo and end what agents are doing?", "退出 Secondo，并结束 Agent 正在做的事？")
		let names = sessions.map(\.title)
		alert.informativeText = sessions.isEmpty
			? t("An agent is just opening a window.", "有个 Agent 正在打开窗口。")
			: t("This ends \(names.map { "“\($0)”" }.formatted(.list(type: .and))) and closes its windows. Anything not saved in them is lost.",
				"会结束\(names.map { "“\($0)”" }.joined(separator: "、"))，关掉它们的窗口。窗口里没保存的内容会丢失。")
			+ (sessions.contains { $0.film != .none }
				? t(" What was recorded so far is kept.", "已经录下的部分会保留。") : "")
		alert.addButton(withTitle: t("Quit", "退出"))
		alert.addButton(withTitle: t("Cancel", "取消"))
		NSApp.activate()
		return alert.runModal() == .alertFirstButtonReturn
	}

	// MARK: recordings and settings

	/// `busy` are the folders still being written.
	func recordings(busy: @escaping () -> Set<String>) { library.busy = busy }

	func showFilms(_ film: Film.ID? = nil) {
		let window = filmsWindow ?? FilmsWindow(library)
		filmsWindow = window
		window.open(film)
	}

	/// A film has ended, one way or the other.
	func landed(_ id: Film.ID) async {
		library.refresh()
		let folder = library.folder.appending(path: id)
		guard settings.showsFilmCard, let film = await Film.read(folder, length: Library.length) else { return }
		card.show(film, await Library.picture(of: film)) { [weak self] in self?.showFilms(id) }
	}

	func showSettings(_ desk: Desk, version: String) {
		let window = settingsWindow ?? ChoicesWindow(settings, desk, version: version, fix: { [weak self] in self?.showOnboarding() },
			films: { [weak self] in self?.showFilms() })
		settingsWindow = window
		window.open()
	}

	// MARK: notice

	/// Says what is about to happen to the screen, and gives time to read it.
	func notice(_ text: String) async {
		let panel = FloatingPanel()
		panel.ignoresMouseEvents = true
		let face = Face(NoticeView(text: text).background(Material(shape: 14)))
		panel.contentView = face
		panel.setContentSize(face.fittingSize)
		panel.center()
		panel.orderFrontRegardless()
		try? await Task.sleep(for: .seconds(4))
		panel.orderOut(nil)
	}

	// MARK: setting up

	/// Whether an agent has work under way, which a restart would end.
	public var idle: () -> Bool {
		get { onboarding.idle }
		set { onboarding.idle = newValue }
	}

	/// Finished once; what is missing now was there.
	var wasSetUp: Bool { onboarding.step == .done }
	/// The person is at it, and the window takes it from there.
	var settingUp: Bool { window?.isVisible == true }

	public func showOnboarding() {
		if window == nil {
			let window = SetupWindow(OnboardingView(model: onboarding), size: OnboardingView.size)
			window.delegate = self
			window.center()
			onboarding.close = { [weak window] in window?.close() }
			self.window = window
		}
		onboarding.watch()
		window?.makeKeyAndOrderFront(nil)
		NSApp.activate()
	}

	public func windowWillClose(_: Notification) {
		onboarding.rest()
		// From its disk image there is nothing else for it to do.
		if onboarding.page == .install { NSApp.terminate(nil) }
	}
}

/// Starts this app again once this process is gone.
@MainActor enum Relaunch {
	private static let show = "--show"
	private static let quiet = "--again"
	/// This process is one it started.
	static var done: Bool { CommandLine.arguments.contains { [show, quiet].contains($0) } }

	static func now(quietly: Bool = false) {
		let arguments = quietly ? "--background \(quiet)" : show
		let script = "while /bin/kill -0 \(getpid()) 2>/dev/null; do /bin/sleep 0.1; done; /usr/bin/open \(quietly ? "-g " : "")\"$0\" --args \(arguments)"
		let process = Process()
		process.executableURL = URL(fileURLWithPath: "/bin/sh")
		process.arguments = ["-c", script, Bundle.main.bundlePath]
		try? process.run()
		NSApp.terminate(nil)
	}
}

struct NoticeView: View {
	let text: String

	var body: some View {
		Text(text).font(.system(size: 15, weight: .medium)).multilineTextAlignment(.center)
			.padding(.horizontal, 28).padding(.vertical, 22).fixedSize()
	}
}
