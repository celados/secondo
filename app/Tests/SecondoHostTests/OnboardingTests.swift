import AppKit
import SwiftUI
import Testing

@testable import SecondoHost

private let none = Permissions(accessibility: false, screen: false)
private let half = Permissions(accessibility: true, screen: false)
private let all = Permissions(accessibility: true, screen: true)

@Test func thePageFollowsFromWhatMacOSSays() {
	func page(_ step: Step, _ own: Permissions, _ fresh: Permissions, installed: Bool = true) -> Page {
		Grants(own: own, fresh: fresh).page(at: step, installed: installed)
	}
	#expect(page(.done, all, all, installed: false) == .install)
	#expect(page(.welcome, all, all) == .welcome)
	#expect(page(.permissions, none, half) == .permissions)
	// macOS restarted the app on the way, or a person took one back before the end.
	#expect(page(.tryOut, half, half) == .permissions)
	#expect(page(.permissions, half, all) == .reopen)
	#expect(page(.permissions, all, all) == .tryOut)
	#expect(page(.tryOut, all, all) == .tryOut)
	#expect(page(.done, all, all) == .ready)
	#expect(page(.done, half, half) == .repair([.screen]))
	#expect(page(.done, none, none) == .repair([.accessibility, .screen]))
	#expect(page(.done, half, all) == .reopen)
}

@Test func theGuideStaysBesideTheList() {
	let screen = CGRect(x: 0, y: 0, width: 1440, height: 860)
	let size = CGSize(width: 246, height: 340)
	let place = { GuideDock.place(size, beside: $0, on: screen) }
	let right = place(CGRect(x: 200, y: 200, width: 700, height: 600))
	#expect(right == .init(frame: CGRect(x: 912, y: 408, width: 246, height: 340), list: .left))
	let left = place(CGRect(x: 700, y: 200, width: 700, height: 600))
	#expect(left == .init(frame: CGRect(x: 442, y: 408, width: 246, height: 340), list: .right))
	// It fills the screen: over its far edge, still on the screen.
	let over = place(screen)
	#expect(over.list == .left)
	#expect(screen.contains(over.frame))
}

/// Every state can be drawn. `SECONDO_PICTURES=<folder>` keeps the pictures, to look at.
@MainActor @Test func everyStateDraws() throws {
	let film = URL(filePath: "/none.mp4")
	let states: [(String, Onboarding)] = [
		("install", .init(step: .welcome, own: none, fresh: none, installed: false)),
		("welcome", .init(step: .welcome, own: none, fresh: none)),
		("permissions", .init(step: .permissions, own: none, fresh: none)),
		("permissions-asking", .init(step: .permissions, own: half, fresh: half, asking: .screen)),
		("try", .init(step: .tryOut, own: all, fresh: all)),
		("try-running", .init(step: .tryOut, own: all, fresh: all, trial: .running)),
		("try-film", .init(step: .tryOut, own: all, fresh: all, trial: .film(film))),
		(
			"try-failed",
			.init(
				step: .tryOut, own: all, fresh: all,
				trial: .failed(t("No picture arrived. When macOS asks about recording the screen, choose Allow.",
					"没有录到画面。系统再问能不能录屏时，选“允许”。"), .screen))
		),
		("ready", .init(step: .done, own: all, fresh: all, browser: .fetching(received: 124_000_000, expected: 200_000_000))),
		("repair", .init(step: .done, own: half, fresh: half)),
		("repair-both", .init(step: .done, own: none, fresh: none)),
		("reopen", .init(step: .done, own: half, fresh: all)),
	]
	for (name, model) in states {
		let window = SetupWindow(OnboardingView(model: model), size: OnboardingView.size)
		// No strip of the window's own below the page.
		#expect(window.frame.size == OnboardingView.size && window.contentView?.fittingSize == OnboardingView.size)
		try draw(window, name)
	}
	let guides: [(String, (GuideModel) -> Void)] = [
		("guide", { _ in }), ("guide-right", { $0.list = .right }), ("guide-stuck", { $0.stuck = true }),
		("guide-on", { $0.granted = true }),
	]
	for (name, change) in guides {
		let model = GuideModel(.screen)
		change(model)
		let panel = GuidePanel()
		panel.contentView = Face(GuideView(model: model))
		try draw(panel, name)
	}
}

@MainActor func draw(_ window: NSWindow, _ name: String) throws {
	let folder = ProcessInfo.processInfo.environment["SECONDO_PICTURES"]
	window.isReleasedWhenClosed = false
	let size = window.frame.size
	for dark in [false, true] {
		window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
		let host = try #require(window.contentView)
		host.layoutSubtreeIfNeeded()
		RunLoop.main.run(until: .now + 0.05)
		#expect(host.fittingSize.height <= size.height + 0.5, "\(name) does not fit its window")
		// With the title bar and the background, which are the window's.
		let whole = try #require(host.superview)
		let picture = try #require(whole.bitmapImageRepForCachingDisplay(in: whole.bounds))
		whole.cacheDisplay(in: whole.bounds, to: picture)
		guard let folder else { continue }
		try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
		try picture.representation(using: .png, properties: [:])?
			.write(to: URL(filePath: "\(folder)/\(name)\(dark ? "-dark" : "").png"))
	}
}

private final class FrontWindow: SetupWindow {
	override var isKeyWindow: Bool { true }
	override var canBecomeKey: Bool { true }
}

/// macOS focuses a button as the window opens. Only a person who presses Tab sees where.
@MainActor @Test func aButtonIsRingedOnceTabIsPressed() throws {
	let model = Onboarding(step: .tryOut, own: all, fresh: all, trial: .film(URL(filePath: "/none.mp4")))
	let window = FrontWindow(OnboardingView(model: model), size: OnboardingView.size)
	NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: window)
	func press(_ type: NSEvent.EventType) throws {
		window.sendEvent(
			try #require(
				NSEvent.keyEvent(
					with: type, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
					context: nil, characters: "\t", charactersIgnoringModifiers: "\t", isARepeat: false, keyCode: 48)))
	}
	window.alphaValue = 0
	window.orderBack(nil)
	defer { window.orderOut(nil) }
	window.recalculateKeyViewLoop()
	RunLoop.main.run(until: .now + 0.2)
	window.selectNextKeyView(nil)
	let opened = try picture(of: window, "focus-opened")
	try press(.keyDown)
	#expect(KeyboardUse.shared.now)
	#expect(try picture(of: window, "focus-tab") != opened)
}

@MainActor private func picture(of window: NSWindow, _ name: String) throws -> Data {
	RunLoop.main.run(until: .now + 0.3)
	let host = try #require(window.contentView)
	let picture = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
	host.cacheDisplay(in: host.bounds, to: picture)
	let png = try #require(picture.representation(using: .png, properties: [:]))
	if let folder = ProcessInfo.processInfo.environment["SECONDO_PICTURES"] {
		try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
		try png.write(to: URL(filePath: "\(folder)/\(name).png"))
	}
	return png
}
