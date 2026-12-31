import AppKit
import Sparkle

/// Updates the app in place, by itself, once nothing uses it.
///
/// Sparkle checks hourly and verifies what it downloads against `SUPublicEDKey`.
/// It would then wait for a quit; this app never quits, so the update goes in as
/// soon as `idle` says no recording or driver is running.
@MainActor final class Updater: NSObject, SPUUpdaterDelegate {
	private let idle: () -> Bool
	private var controller: SPUStandardUpdaterController!
	private var install: (() -> Void)?

	private static let relaunching = "relaunchingAfterUpdate"

	/// Whether this start is an update's, not a person's. True once.
	static func consumeRelaunch() -> Bool {
		defer { UserDefaults.standard.removeObject(forKey: relaunching) }
		return UserDefaults.standard.bool(forKey: relaunching)
	}

	init(idle: @escaping () -> Bool) {
		self.idle = idle
		super.init()
		controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
	}

	/// Call when the app may have become idle.
	func installIfIdle() {
		guard idle(), let install else { return }
		self.install = nil
		UserDefaults.standard.set(true, forKey: Self.relaunching)
		openAgainAfterExit()
		install()
	}

	nonisolated func updater(
		_: SPUUpdater, willInstallUpdateOnQuit _: SUAppcastItem,
		immediateInstallationBlock install: @escaping () -> Void
	) -> Bool {
		MainActor.assumeIsolated {
			self.install = install
			installIfIdle()
		}
		return true
	}

	/// Sparkle's own relaunch can lose a race with this process's exit.
	/// Only then: opening an app that already runs brings its window up.
	private func openAgainAfterExit() {
		let watcher = Process()
		watcher.executableURL = URL(fileURLWithPath: "/bin/sh")
		watcher.arguments = [
			"-c",
			"while kill -0 \"$0\" 2>/dev/null; do sleep 0.5; done; sleep 8; "
				+ "/usr/bin/pgrep -u \"$(id -u)\" -f \"^$1/Contents/MacOS/Secondo( |\\$)\" >/dev/null || "
				+ "exec /usr/bin/open -g \"$1\" --args --background",
			String(getpid()), Bundle.main.bundlePath,
		]
		watcher.standardInput = FileHandle.nullDevice
		watcher.standardOutput = FileHandle.nullDevice
		watcher.standardError = FileHandle.nullDevice
		try? watcher.run()
	}
}
