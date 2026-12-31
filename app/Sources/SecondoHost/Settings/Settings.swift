import AppKit
import ServiceManagement
import SwiftUI

/// What a person can choose. Kept in the app's own defaults; both are on until turned off.
@MainActor @Observable final class Settings {
	private static let glance = "showsGlance"
	private static let card = "showsFilmCard"

	var showsGlance: Bool { didSet { store.set(showsGlance, forKey: Self.glance) } }
	var showsFilmCard: Bool { didSet { store.set(showsFilmCard, forKey: Self.card) } }
	@ObservationIgnored private let store: UserDefaults

	init(_ store: UserDefaults = .standard) {
		self.store = store
		store.register(defaults: [Self.glance: true, Self.card: true])
		showsGlance = store.bool(forKey: Self.glance)
		showsFilmCard = store.bool(forKey: Self.card)
	}
}

/// Opens at login. macOS keeps it, and a person may change it in its settings too.
@MainActor @Observable final class LoginItem {
	private(set) var on = SMAppService.mainApp.status == .enabled

	func look() { on = SMAppService.mainApp.status == .enabled }

	func set(_ wanted: Bool) {
		do {
			if wanted { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
		} catch { NSLog("Secondo: login item: %@", "\(error)") }
		look()
	}
}

/// Other ways to drive this Mac, where they are installed.
enum Provider: String, CaseIterable {
	case browse

	var name: String {
		switch self {
		case .browse: t("Your own Chrome (browse)", "你自己的 Chrome（browse）")
		}
	}

	/// Those that `secondo status` speaks of: each has a line of its own.
	static func found(in status: String) -> [Provider] {
		let lines = Set(status.split(separator: "\n").map(String.init))
		return allCases.filter { lines.contains("\($0.rawValue):") }
	}
}
