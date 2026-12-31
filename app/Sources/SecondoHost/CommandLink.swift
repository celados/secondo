import Foundation

/// Keeps `~/.local/bin/secondo` pointing at the CLI inside this app, so the two are
/// always one version.
public enum CommandLink {
	enum Found: Equatable {
		case nothing
		case link(to: String)
		case file
	}

	enum Plan: Equatable { case keep, link, leave }

	/// `target` is this app's CLI. Only a link into another copy of the app is
	/// replaced; other programs are named `secondo` too.
	static func plan(_ found: Found, target: String) -> Plan {
		switch found {
		case .nothing: .link
		case .link(target): .keep
		case .link(let other): other.hasSuffix("/Secondo.app/Contents/Resources/secondo") ? .link : .leave
		case .file: .leave
		}
	}

	/// Only an installed app does this: a disk image or a build folder goes away.
	static func isInstalled(_ bundle: URL, home: URL) -> Bool {
		let folder = bundle.deletingLastPathComponent().standardizedFileURL.path
		return folder == "/Applications" || folder == home.appending(path: "Applications").path
	}

	public static var installed: Bool {
		isInstalled(Bundle.main.bundleURL, home: FileManager.default.homeDirectoryForCurrentUser)
	}

	public static func ensure() {
		let files = FileManager.default
		let home = files.homeDirectoryForCurrentUser
		guard installed else { return }
		let target = Bundle.main.bundleURL.appending(path: "Contents/Resources/secondo").path
		let link = home.appending(path: ".local/bin/secondo")
		switch plan(look(at: link), target: target) {
		case .keep: return
		case .leave: NSLog("Secondo: %@ is not secondo's; left alone", link.path)
		case .link:
			// Renamed into place: a command starting right now sees the old one or the new one.
			let next = link.deletingLastPathComponent().appending(path: ".secondo-\(getpid())")
			do {
				try files.createDirectory(at: link.deletingLastPathComponent(), withIntermediateDirectories: true)
				try files.createSymbolicLink(atPath: next.path, withDestinationPath: target)
				guard rename(next.path, link.path) == 0 else { throw POSIXError(.init(rawValue: errno) ?? .EIO) }
			} catch {
				try? files.removeItem(at: next)
				NSLog("Secondo: cannot link %@: %@", link.path, "\(error)")
			}
		}
	}

	private static func look(at link: URL) -> Found {
		if let to = try? FileManager.default.destinationOfSymbolicLink(atPath: link.path) { return .link(to: to) }
		guard FileManager.default.fileExists(atPath: link.path) else { return .nothing }
		return .file
	}
}
