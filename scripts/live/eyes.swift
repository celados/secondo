import AppKit

// What a person at this Mac would see, for `live.ts`. Needs no permission.
//   eyes windows              every window on screen, in front first, as JSON
//   eyes front                the app in front
//   eyes watch                a line whenever the app in front or the pointer changes
//   eyes desk x y w h         a plain sheet over a place, never active, until killed

func print(json: Any) {
	Swift.print(String(decoding: try! JSONSerialization.data(withJSONObject: json, options: .sortedKeys), as: UTF8.self))
	fflush(stdout)
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "windows":
	let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
	print(
		json: all.map { window in
			let bounds = window[kCGWindowBounds as String] as! [String: Double]
			return [
				"id": window[kCGWindowNumber as String]!, "pid": window[kCGWindowOwnerPID as String]!,
				"app": window[kCGWindowOwnerName as String] ?? "", "layer": window[kCGWindowLayer as String]!,
				"x": bounds["X"]!, "y": bounds["Y"]!, "w": bounds["Width"]!, "h": bounds["Height"]!,
			]
		})
case "front":
	Swift.print(NSWorkspace.shared.frontmostApplication?.localizedName ?? "")
case "watch":
	var front = NSWorkspace.shared.frontmostApplication?.localizedName
	var pointer = NSEvent.mouseLocation
	Swift.print("watching")
	fflush(stdout)
	while true {
		RunLoop.main.run(until: .now + 0.03)
		let now = NSWorkspace.shared.frontmostApplication?.localizedName
		if now != front { print(json: ["front": now ?? ""]) }
		if NSEvent.mouseLocation != pointer { print(json: ["pointer": [NSEvent.mouseLocation.x, NSEvent.mouseLocation.y]]) }
		(front, pointer) = (now, NSEvent.mouseLocation)
	}
case "desk":
	let place = arguments.dropFirst().map { Double($0)! }
	NSApplication.shared.setActivationPolicy(.accessory)
	let sheet = NSPanel(
		contentRect: CGRect(x: place[0], y: NSScreen.screens[0].frame.height - place[1] - place[3], width: place[2], height: place[3]),
		styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
	sheet.backgroundColor = .systemTeal
	sheet.hidesOnDeactivate = false
	sheet.orderFrontRegardless()
	RunLoop.main.run()
default:
	fatalError("eyes windows | front | watch | desk x y w h")
}
