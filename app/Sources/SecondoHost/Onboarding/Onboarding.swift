import AppKit
import SwiftUI

/// How far a person has come. Kept across restarts: macOS itself offers to quit
/// and reopen the app in the middle of it, and passes nothing on.
enum Step: String {
	case welcome, permissions, tryOut, done
}

/// What the window shows, and nothing else decides it.
enum Page: Equatable {
	/// Running from its disk image, where it can neither link its CLI nor update.
	case install
	case welcome
	case permissions
	case tryOut
	case ready
	/// Set up before, and macOS or a person took these back.
	case repair([Permission])
	/// Allowed, but only a new process gets it.
	case reopen
}

/// What macOS says: to this process, and to one it starts now.
struct Grants: Equatable {
	var own: Permissions
	var fresh: Permissions

	func page(at step: Step, installed: Bool) -> Page {
		if !installed { return .install }
		if step == .welcome { return .welcome }
		let missing = Permission.allCases.filter { !fresh[$0] }
		if !missing.isEmpty { return step == .done ? .repair(missing) : .permissions }
		if !own.complete { return .reopen }
		return step == .done ? .ready : .tryOut
	}
}

@MainActor @Observable final class Onboarding {
	enum Trial: Equatable {
		case ready, running
		case film(URL)
		/// And what to turn off and on again.
		case failed(String, Permission)
	}
	enum Browser: Equatable {
		case unknown
		case fetching(received: Int, expected: Int)
		case ready, failed
	}

	private(set) var step: Step
	private(set) var grants: Grants
	let installed: Bool
	private(set) var trial = Trial.ready
	private(set) var browser = Browser.unknown
	private(set) var command = "secondo"
	/// The one being asked for, in System Settings.
	private(set) var asking: Permission?
	let login = LoginItem()

	/// Whether a restart would interrupt an agent.
	@ObservationIgnored var idle: () -> Bool = { true }
	@ObservationIgnored var close: () -> Void = {}
	@ObservationIgnored private var guide: Guide?
	@ObservationIgnored private var watching: Task<Void, Never>?

	private static let key = "onboarding"

	init() {
		step = UserDefaults.standard.string(forKey: Self.key).flatMap(Step.init) ?? .welcome
		let own = Permissions.own()
		grants = Grants(own: own, fresh: own)
		installed = CommandLink.installed
	}

	/// One moment of it, for a picture.
	init(
		step: Step, own: Permissions, fresh: Permissions, installed: Bool = true, trial: Trial = .ready,
		browser: Browser = .unknown, asking: Permission? = nil
	) {
		self.step = step
		grants = Grants(own: own, fresh: fresh)
		self.installed = installed
		self.trial = trial
		self.browser = browser
		self.asking = asking
	}

	var page: Page { grants.page(at: step, installed: installed) }
	var unfinished: Bool { page != .ready }

	private func go(_ next: Step) {
		step = next
		UserDefaults.standard.set(next.rawValue, forKey: Self.key)
	}

	// MARK: while the window is open

	func watch() {
		guard installed, watching == nil else { return }
		if page == .ready { prepare() }
		login.look()
		watching = Task { [weak self] in
			while !Task.isCancelled {
				guard let self else { return }
				await look()
				try? await Task.sleep(for: .seconds(1))
			}
		}
	}

	func rest() {
		watching?.cancel()
		watching = nil
		guide?.close()
		guide = nil
		asking = nil
	}

	private func look() async {
		// Asked each time: this process does not hear of what is given or taken back.
		let now = Grants(own: Permissions.own(), fresh: await Permissions.fresh())
		guard !Task.isCancelled else { return }
		if grants != now { withAnimation { grants = now } }
		if !now.fresh.complete, trial != .ready { trial = .ready }
		if guide == nil { settle() }
	}

	// MARK: steps

	func start() { withAnimation { go(.permissions) } }

	func ask(for permission: Permission) {
		guide?.close()
		asking = permission
		let guide = Guide(
			permission, granted: { [weak self] in self?.grants.fresh[permission] == true },
			over: { [weak self] granted in self?.asked(permission, granted) })
		self.guide = guide
		guide.open()
	}

	private func asked(_: Permission, _ granted: Bool) {
		guide = nil
		asking = nil
		guard granted else { return NSApp.activate() }
		// The next one follows by itself.
		if let next = Permission.allCases.first(where: { !grants.fresh[$0] }) { return ask(for: next) }
		settle()
		NSApp.activate()
	}

	/// All allowed: carry on, in a new process if this one cannot see it.
	private func settle() {
		guard grants.fresh.complete, step != .welcome else { return }
		if step == .permissions { withAnimation { go(.tryOut) } }
		// Once is enough, or it would never stop.
		if !grants.own.complete, idle(), !Relaunch.done { reopen() }
	}

	/// Where a grant that is there and does nothing is turned off and on.
	func openSettings(_ permission: Permission) { Permissions.openSettings(permission.pane) }

	func reopen() { Relaunch.now() }

	func tryOut() {
		withAnimation { trial = .running }
		Task {
			do {
				let film = try await Rehearsal.run().film
				withAnimation { trial = .film(film) }
				NSApp.activate()
			} catch {
				NSLog("Secondo: rehearsal: %@", "\(error)")
				let missing = (error as? HostFailure)?.code == "PERMISSION_MISSING"
				withAnimation {
					trial = .failed(
						missing
							? t("macOS did not let it click. Turn Accessibility off and on again.",
								"系统没让它点按。把“辅助功能”关掉再打开，然后重试。")
							: t("No picture arrived. When macOS asks about recording the screen, choose Allow.",
								"没有录到画面。系统再问能不能录屏时，选“允许”。"),
						missing ? .accessibility : .screen)
				}
			}
		}
	}

	func finish() {
		withAnimation { go(.done) }
		login.set(true)
		prepare()
	}

	/// What the last page tells and offers.
	private func prepare() {
		Task { command = await Command.name() }
		guard browser == .unknown || browser == .failed else { return }
		Task {
			let fetched = await Command.fetchBrowser { [weak self] received, expected in
				self?.browser = .fetching(received: received, expected: expected)
			}
			withAnimation { browser = fetched ? .ready : .failed }
		}
	}
}
