import AppKit
import ApplicationServices
import ScreenCaptureKit

enum Permission: CaseIterable {
	case accessibility, screen

	/// As System Settings calls it.
	var name: String {
		switch self {
		case .accessibility: t("Accessibility", "辅助功能")
		case .screen: t("Screen Recording", "录屏")
		}
	}
	/// For agents, who are told in English.
	var english: String {
		switch self {
		case .accessibility: "Accessibility"
		case .screen: "Screen Recording"
		}
	}
	var why: String {
		switch self {
		case .accessibility: t("Clicks and types for you", "替你点按和打字")
		case .screen: t("Sees the windows it works in", "看见它自己在操作的窗口")
		}
	}
	var symbol: String {
		switch self {
		case .accessibility: "cursorarrow"
		case .screen: "display"
		}
	}
	/// Its page of System Settings.
	var pane: String {
		switch self {
		case .accessibility: "Privacy_Accessibility"
		case .screen: "Privacy_ScreenCapture"
		}
	}
}

public struct Permissions: Equatable, Sendable {
	public var accessibility: Bool
	public var screen: Bool

	subscript(_ permission: Permission) -> Bool {
		switch permission {
		case .accessibility: accessibility
		case .screen: screen
		}
	}
	public var complete: Bool { accessibility && screen }
	var missing: [Permission] { Permission.allCases.filter { !self[$0] } }

	var json: JSON { ["accessibility": accessibility, "screen": screen] }

	/// This process's own answers. macOS keeps a process's screen-recording
	/// answer from when it started, so a new grant needs a new process.
	public static func own() -> Permissions {
		Permissions(accessibility: AXIsProcessTrusted(), screen: CGPreflightScreenCaptureAccess())
	}

	/// The answers a fresh process gets: a child of this app is judged by this
	/// app's grants, so it sees one the person has just given.
	public static func fresh() async -> Permissions {
		guard let executable = Bundle.main.executableURL else { return own() }
		return await withCheckedContinuation { continuation in
			let process = Process()
			let output = Pipe()
			process.executableURL = executable
			process.arguments = ["--permissions"]
			process.standardOutput = output
			process.terminationHandler = { _ in
				let data = output.fileHandleForReading.readDataToEndOfFile()
				let answer = (try? JSONSerialization.jsonObject(with: data) as? [String: Bool]) ?? [:]
				continuation.resume(
					returning: Permissions(
						accessibility: answer["accessibility"] ?? false, screen: answer["screen"] ?? false))
			}
			do { try process.run() } catch { continuation.resume(returning: own()) }
		}
	}

	public static func printOwn() {
		let now = own()
		print("{\"accessibility\": \(now.accessibility), \"screen\": \(now.screen)}")
	}

	/// Proof, not the stored answer: one real frame of the main display.
	static func captures() async -> Bool {
		guard CGPreflightScreenCaptureAccess(),
			let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
			let display = content.displays.first
		else { return false }
		let config = SCStreamConfiguration()
		config.width = 64
		config.height = 64
		let filter = SCContentFilter(display: display, excludingWindows: [])
		return (try? await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)) != nil
	}

	@MainActor static func openSettings(_ pane: String) {
		NSWorkspace.shared.open(
			URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)")!)
	}
}
