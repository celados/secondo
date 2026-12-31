import ApplicationServices
import Foundation

struct WindowInfo: Equatable {
	let id: CGWindowID
	let pid: pid_t
	let app: String
	let title: String
	let layer: Int
	let frame: CGRect
	let onScreen: Bool

	init?(_ info: [String: Any]) {
		guard let id = info[kCGWindowNumber as String] as? CGWindowID,
			let pid = info[kCGWindowOwnerPID as String] as? pid_t,
			let bounds = info[kCGWindowBounds as String] as? NSDictionary,
			let frame = CGRect(dictionaryRepresentation: bounds)
		else { return nil }
		self.id = id
		self.pid = pid
		self.frame = frame
		app = info[kCGWindowOwnerName as String] as? String ?? ""
		title = info[kCGWindowName as String] as? String ?? ""
		layer = info[kCGWindowLayer as String] as? Int ?? 0
		onScreen = info[kCGWindowIsOnscreen as String] as? Bool ?? false
	}

	var json: JSON {
		[
			"windowId": Int(id), "pid": Int(pid), "app": app, "title": title, "layer": layer,
			"frame": frame.json, "onScreen": onScreen,
		]
	}
}

extension CGRect {
	/// `[x, y, width, height]`, in points with a top-left origin.
	var json: [Double] { [minX, minY, width, height].map(Double.init) }
}

enum Windows {
	static func one(_ id: CGWindowID) -> WindowInfo? {
		let ids = [UnsafeRawPointer(bitPattern: UInt(id))]
		let array = ids.withUnsafeBufferPointer { pointer in
			CFArrayCreate(nil, UnsafeMutablePointer(mutating: pointer.baseAddress), 1, nil)
		}
		let found = CGWindowListCreateDescriptionFromArray(array) as? [[String: Any]]
		return found?.first.flatMap(WindowInfo.init)
	}

	/// Whether a person has closed it. macOS goes on listing a closed window, as it
	/// lists one that is minimized, hidden or on another desktop; only the app no
	/// longer names it, which it also does not for one on another desktop.
	static func closed(_ id: CGWindowID) -> Bool {
		guard let window = one(id) else { return true }
		guard !window.onScreen, !(CGSCopySpacesForWindows(CGSMainConnectionID(), 5, [id] as CFArray) as? [Int] ?? []).isEmpty
		else { return false }
		guard let named = named(by: window.pid) else { return false }
		return !named.contains { number(of: $0) == nil || number(of: $0) == id }
	}

	/// Accessibility's own hold on a window.
	static func element(_ window: WindowInfo) -> AXUIElement? {
		named(by: window.pid)?.first { number(of: $0) == window.id }
	}

	private static func named(by pid: pid_t) -> [AXUIElement]? {
		let app = AXUIElementCreateApplication(pid)
		AXUIElementSetMessagingTimeout(app, 0.5)
		return app.get(kAXWindowsAttribute) as? [AXUIElement]
	}

	private static func number(of window: AXUIElement) -> CGWindowID? {
		var id: CGWindowID = 0
		return _AXUIElementGetWindow(window, &id) == .success ? id : nil
	}

	/// Front to back.
	static func onScreen() -> [WindowInfo] {
		let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]
		return (all ?? []).compactMap(WindowInfo.init)
	}

	static func of(pid: pid_t) -> [WindowInfo] {
		let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]
		return (all ?? []).compactMap(WindowInfo.init).filter { $0.pid == pid }
	}
}

// Private, and old: every window manager uses them.
@_silgen_name("_AXUIElementGetWindow")
private func _AXUIElementGetWindow(_: AXUIElement, _: UnsafeMutablePointer<CGWindowID>) -> AXError
@_silgen_name("CGSMainConnectionID")
private func CGSMainConnectionID() -> Int32
/// `5` asks for the desktops in view only.
@_silgen_name("CGSCopySpacesForWindows")
private func CGSCopySpacesForWindows(_: Int32, _: Int32, _: CFArray) -> CFArray?
