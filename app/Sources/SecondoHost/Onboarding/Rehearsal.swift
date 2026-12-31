import AppKit
import ApplicationServices
import SwiftUI

/// Uses both permissions for real: a window behind the others is typed in and
/// clicked, and filmed. The film is the proof; a stored "allowed" is not.
@MainActor enum Rehearsal {
	/// The argument that makes this app's executable the window to practise on.
	nonisolated static let argument = "--rehearsal-window"

	/// macOS asks once more, about direct recording, when filming starts.
	static func run() async throws -> (film: URL, tookFront: Bool) {
		var tookFront = false
		let watch = NSWorkspace.shared.notificationCenter.addObserver(
			forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
		) { note in
			let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
			if app?.bundleURL == Bundle.main.bundleURL, app?.processIdentifier != getpid() { tookFront = true }
		}
		defer { NSWorkspace.shared.notificationCenter.removeObserver(watch) }
		return (try await film(), tookFront)
	}

	private static func film() async throws -> URL {
		let film = FileManager.default.temporaryDirectory.appending(path: "secondo-rehearsal-\(getpid()).mp4")
		try? FileManager.default.removeItem(at: film)
		// A process of its own: reaching into it is what takes the permission.
		let process = Process()
		process.executableURL = Bundle.main.executableURL
		process.arguments = [argument]
		try process.run()
		defer { process.terminate() }
		let pid = process.processIdentifier
		let window = try await wait(5, "NO_WINDOW", "the window did not open") {
			Windows.of(pid: pid).first { $0.onScreen && $0.layer == 0 && $0.frame.height > 100 }
		}
		let app = AXUIElementCreateApplication(pid)
		let field = try await wait(3, "PERMISSION_MISSING", "macOS does not let Secondo into the window") {
			find(kAXTextFieldRole, in: app)
		}
		guard let button = find(kAXButtonRole, in: app, named: PracticeWindow.save) else {
			throw HostFailure("NO_BUTTON", "the window has no button to click")
		}
		let recorder = try Recorder(windowId: window.id, path: film.path, fps: 30, emit: { _, _ in }, failed: { _, _ in })
		_ = try await recorder.start()
		do {
			try await Task.sleep(for: .milliseconds(700))
			for text in ["", "6", "64"] {
				AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString)
				try await Task.sleep(for: .milliseconds(260))
			}
			try await Task.sleep(for: .milliseconds(350))
			guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
				throw HostFailure("PERMISSION_MISSING", "macOS did not let Secondo click")
			}
			try await Task.sleep(for: .milliseconds(1300))
		} catch {
			recorder.abandon()
			throw error
		}
		_ = try await recorder.stop()
		return film
	}

	private static func wait<T>(_ seconds: Double, _ code: String, _ message: String, for find: () -> T?) async throws -> T {
		let deadline = ContinuousClock.now + .seconds(seconds)
		while ContinuousClock.now < deadline {
			if let found = find() { return found }
			try await Task.sleep(for: .milliseconds(100))
		}
		throw HostFailure(code, message)
	}

	private static func find(_ role: String, in element: AXUIElement, named name: String? = nil) -> AXUIElement? {
		func value(_ attribute: String) -> AnyObject? {
			var value: AnyObject?
			AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
			return value
		}
		if value(kAXRoleAttribute) as? String == role,
			name == nil || [kAXTitleAttribute, kAXDescriptionAttribute].contains(where: { value($0) as? String == name })
		{
			return element
		}
		for child in value(kAXChildrenAttribute) as? [AXUIElement] ?? [] {
			if let found = find(role, in: child, named: name) { return found }
		}
		return nil
	}
}

/// What `--rehearsal-window` runs: one window behind all others, until ended.
@MainActor public enum PracticeWindow {
	static let title = t("Pricing", "价格设置")
	static let save = t("Save", "保存")
	static let size = CGSize(width: 480, height: 300)

	public nonisolated static var asked: Bool { CommandLine.arguments.contains(Rehearsal.argument) }

	public static func serve() {
		let app = NSApplication.shared
		// Started by the app in front, it would be brought there too.
		app.setActivationPolicy(.prohibited)
		let window = BackWindow(
			contentRect: CGRect(origin: .zero, size: size), styleMask: .borderless, backing: .buffered, defer: false)
		window.title = title
		window.contentView = Face(PracticeView())
		window.center()
		window.orderBack(nil)
		// Whoever started it may be gone without a word.
		let parent = getppid()
		Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in if getppid() != parent { exit(0) } }
		app.run()
	}
}

/// Never takes the keyboard: typing into it from outside would bring it to the front.
private final class BackWindow: NSWindow {
	override var canBecomeKey: Bool { false }
	override var canBecomeMain: Bool { false }
}

/// Draws its own title bar: a film has no transparency, so the round corners of
/// a real window would come out black.
struct PracticeView: View {
	@State private var price: String
	@State private var saved: Bool
	/// Only drawn: nothing in it takes the keyboard.
	private let picture: Bool

	init(price: String = "59", saved: Bool = false, picture: Bool = false) {
		self.picture = picture
		_price = State(initialValue: price)
		_saved = State(initialValue: saved)
	}

	var body: some View {
		VStack(spacing: 0) {
			ZStack {
				Text(PracticeWindow.title).font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
				HStack(spacing: 7) {
					ForEach(0..<3, id: \.self) { _ in Circle().fill(.primary.opacity(0.14)).frame(width: 11, height: 11) }
					Spacer()
				}
				.padding(.horizontal, 12)
			}
			.frame(height: 34)
			.background(.primary.opacity(0.035))
			Divider()
			form.frame(maxHeight: .infinity)
		}
		.frame(width: PracticeWindow.size.width, height: PracticeWindow.size.height)
		.background(Ink.card)
	}

	private var form: some View {
		VStack(alignment: .leading, spacing: 14) {
			Text(t("Pro plan", "专业版")).font(.system(size: 19, weight: .semibold))
			HStack(spacing: 14) {
				Text(t("Monthly price", "每月价格")).foregroundStyle(.secondary).frame(width: 96, alignment: .leading)
				Group {
					if picture { Text(price) } else { TextField("", text: $price).textFieldStyle(.plain) }
				}
					.padding(.horizontal, 10).frame(width: 150, height: 28, alignment: .leading)
					.background(.background, in: .rect(cornerRadius: 6))
					.overlay {
						RoundedRectangle(cornerRadius: 6)
							.strokeBorder(price == "59" && !saved ? AnyShapeStyle(.separator) : AnyShapeStyle(Ink.agent), lineWidth: 1.2)
					}
			}
			HStack(spacing: 14) {
				Text(t("Seats", "席位")).foregroundStyle(.secondary).frame(width: 96, alignment: .leading)
				Text(verbatim: "5").padding(.horizontal, 10)
			}
			HStack(spacing: 12) {
				Button(PracticeWindow.save) { withAnimation { saved = true } }
					.buttonStyle(InkButton(large: true)).focusable(!picture)
				if saved {
					Label(t("Saved", "已保存"), systemImage: "checkmark").foregroundStyle(Ink.agent).transition(.opacity)
				}
			}
			.padding(.leading, 110).padding(.top, 6)
		}
		.font(.system(size: 13))
		.frame(maxWidth: .infinity, alignment: .leading)
		.padding(.horizontal, 64)
	}
}
