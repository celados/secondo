import AppKit
import SecondoHost

// Secondo.app: the one process that holds macOS permissions. secondod connects to its
// socket; LaunchServices must start it, or the permissions would be asked of
// whatever terminal did.

if CommandLine.arguments.contains("--permissions") {
	Permissions.printOwn()
	exit(0)
}

let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
if CommandLine.arguments.contains("--version") {
	print(appVersion)
	exit(0)
}

// For install.sh, which may run with nobody logged in at the screen.
if CommandLine.arguments.contains("--link") {
	CommandLink.ensure()
	exit(0)
}

if PracticeWindow.asked {
	MainActor.assumeIsolated { PracticeWindow.serve() }
}

@MainActor final class AppDelegate: NSObject, NSApplicationDelegate {
	private let ui = HostUI()
	private var server: Server?
	private var updater: Updater?

	func applicationDidFinishLaunching(_: Notification) {
		let path = Bundle.main.bundlePath
		let ownHome = ProcessInfo.processInfo.environment["SECONDO_HOME"]
		let asked = CommandLine.arguments.contains("--background") || ownHome != nil
		// Only says to install it: with the socket, it would keep the installed copy from starting.
		// A build folder's CLI starts its own copy in the background.
		if path.hasPrefix("/Volumes/") || path.contains("/AppTranslocation/") || !(CommandLink.installed || asked) {
			return ui.showOnboarding()
		}
		let home = ownHome.map { URL(fileURLWithPath: $0) }
			?? FileManager.default.homeDirectoryForCurrentUser.appending(path: ".agents/secondo")
		do {
			try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
			let host = Host(version: appVersion, home: home, ui: ui)
			let server = Server(path: home.appending(path: "app.sock").path, handler: host)
			guard try server.start() else { return NSApp.terminate(nil) }
			self.server = server
			host.appear()
			CommandLink.ensure()
			// A build without a feed's key, or run from its build folder, has nothing to update.
			if Bundle.main.bundlePath.contains("/Applications/") {
				let updater = Updater(idle: { host.idle })
				host.onIdle = { updater.installIfIdle() }
				self.updater = updater
			}
		} catch {
			NSLog("Secondo: %@", "\(error)")
			return NSApp.terminate(nil)
		}
		// Opened by a person: set up, or say that it is. For an agent, by an update or at login it stays
		// out of the way.
		let arguments = CommandLine.arguments
		let background = arguments.contains("--background") || Updater.consumeRelaunch() || Self.openedAtLogin
		if !background { ui.showOnboarding() }
	}

	private static var openedAtLogin: Bool {
		let event = NSAppleEventManager.shared().currentAppleEvent
		return event?.eventID == kAEOpenApplication
			&& event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
	}

	/// Opened again from Finder.
	func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool {
		ui.showOnboarding()
		return false
	}
}

MainActor.assumeIsolated {
	let app = NSApplication.shared
	let delegate = AppDelegate()
	app.delegate = delegate
	app.setActivationPolicy(.accessory)
	withExtendedLifetime(delegate) { app.run() }
}
