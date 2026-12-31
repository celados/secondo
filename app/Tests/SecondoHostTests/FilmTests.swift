import AppKit
import SwiftUI
import Testing

@testable import SecondoHost

private let day = Date.now.addingTimeInterval(-90)

private func film(
	_ id: String, _ title: String, agent: Agent? = .claudeCode, ago: Double = 0, seconds: Double? = 43, state: Film.State = .ready
) -> Film {
	Film(
		id: id, folder: URL(filePath: "/none/\(id)"), title: title, agent: agent, startedAt: day.addingTimeInterval(-ago * 86400),
		seconds: seconds, bytes: 150_000_000, state: state)
}

/// A folder as `src/capture` leaves it at each point.
private func folder(_ files: [String: String]) throws -> URL {
	let folder = FileManager.default.temporaryDirectory.appending(path: "cap_\(UUID().uuidString.prefix(8).lowercased())")
	try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
	for (name, text) in files { try text.write(to: folder.appending(path: name), atomically: true, encoding: .utf8) }
	return folder
}

@Test func aFolderTellsHowItsFilmEnded() async throws {
	let origin = #"{"session":"秋季价格","agent":"codex","label":"改价格"}"#
	let manifest = #"{"schemaVersion":2,"label":"old","startedAt":"2026-12-31T09:38:12.399Z","video":{"durationMs":11016.6}}"#
	let whole = try folder(["origin.json": origin, "manifest.json": manifest, "secondo.json": #"{"state":"ready"}"#, "viewport.mp4": "x"])
	let broken = try folder(["origin.json": #"{"session":"orders"}"#, "secondo.json": #"{"state":"failed","code":"WINDOW_CLOSED"}"#, "viewport.mp4": "x"])
	let killed = try folder(["origin.json": origin, "viewport.mp4": "x"])
	// Made before there was an origin.
	let old = try folder(["manifest.json": manifest, "viewport.mp4": "x"])
	defer { for folder in [whole, broken, killed, old] { try? FileManager.default.removeItem(at: folder) } }

	let ready = try #require(await Film.read(whole, length: { _ in nil }))
	#expect(ready.title == "改价格" && ready.agent == .codex && ready.state == .ready && ready.seconds == 11.0166)
	#expect(abs(ready.startedAt.timeIntervalSince1970 - 1_798_709_892.399) < 0.01)
	#expect(await Film.read(broken, length: { _ in 18 })?.state == .broken(.windowClosed))
	#expect(await Film.read(broken, length: { _ in 18 })?.title == "orders")
	#expect(await Film.read(killed, length: { _ in nil })?.state == .broken(.sessionGone))
	#expect(await Film.read(old, length: { _ in nil })?.title == "old")
	// Its video moved away in Finder, and one the person ended themselves.
	let moved = try folder(["manifest.json": manifest])
	let stopped = try folder(["secondo.json": #"{"state":"failed","code":"STOPPED_BY_USER"}"#, "viewport.mp4": "x"])
	defer { for folder in [moved, stopped] { try? FileManager.default.removeItem(at: folder) } }
	let gone = try #require(await Film.read(moved, length: { _ in 3 }))
	#expect(gone.seconds == nil && gone.state == .broken(.noVideo))
	#expect(await Film.read(stopped, length: { _ in 3 })?.state == .broken(.stopped))
	// Still being filmed, or no film at all.
	#expect(await Film.read(killed, busy: [killed.lastPathComponent], length: { _ in 3 }) == nil)
	#expect(await Film.read(FileManager.default.temporaryDirectory, length: { _ in 3 }) == nil)
}

@Test func theTimeLineHasTheClicksAndMarks() {
	let moments = Moments(
		events: """
			{"seq":0,"epoch":0,"t":0,"kind":"keyframe","videoGeometry":{"width":200,"height":100},"surface":{"contentRect":{"x":20,"y":0,"width":160,"height":100}}}
			{"seq":1,"epoch":0,"t":500,"kind":"live","message":{"type":"pointer_motion","x":1}}
			{"seq":2,"epoch":0,"t":800,"kind":"live","message":{"type":"pointer_event","events":[{"action":"move","at":1,"x":0,"y":0},{"action":"down","at":2,"x":0.5,"y":0.25},{"action":"up","at":3,"x":0.5,"y":0.25}]},"itemTimes":[800,1000,1100]}
			not a line
			{"seq":3,"epoch":0,"t":2000,"kind":"director","type":"mark","name":"edited"}
			{"seq":4,"epoch":1,"t":2500,"kind":"director","type":"pause_gap","pausedDurationMs":9}
			""")
	#expect(moments.clicks == [.init(at: 1, x: 0.5, y: 0.25)])
	#expect(moments.marks == [.init(at: 2, name: "edited")])
}

@MainActor @Test func aPressNearAClickMeansTheClick() {
	let player = Player(film("a", "a"), Moments(clicks: [.init(at: 10, x: 0, y: 0)], marks: [.init(at: 20, name: "m")]), at: 10.2)
	#expect(player.snapped(10.4, within: 0.5) == 10 && player.snapped(19.8, within: 0.5) == 20 && player.snapped(15, within: 0.5) == 15)
	#expect(player.rings.count == 1)
	player.seek(to: 99)
	#expect(player.now == 43 && player.rings.isEmpty)
}

@MainActor @Test func aDiscardedFilmLeavesTheNextOneChosen() throws {
	let folders = try (0..<2).map { _ in try folder(["viewport.mp4": "x"]) }
	let films = folders.enumerated().map { index, folder in
		Film(
			id: folder.lastPathComponent, folder: folder, title: "\(index)", agent: nil, startedAt: .now, seconds: 1, bytes: 1, state: .ready)
	}
	let library = Library(films + [film("c", "c")], chosen: films[0].id)
	library.discard(films[0])
	#expect(library.film == films[1])
	library.discard(films[1])
	#expect(library.film?.id == "c")
}

@MainActor @Test func aNewFilmDoesNotTakeThePlaceOfTheChosenOne() {
	let library = Library([])
	library.take([film("b", "b"), film("c", "c")])
	#expect(library.chosen == "b")
	library.take([film("a", "a"), film("b", "b"), film("c", "c")])
	#expect(library.film?.id == "b")
	// Deleted in Finder.
	library.take([film("a", "a"), film("c", "c")])
	#expect(library.film?.id == "c")
	// Begun while the folder was read.
	library.busy = { ["d"] }
	library.take([film("d", "d"), film("a", "a")])
	#expect(library.films.map(\.id) == ["a"] && library.film?.id == "a")
	library.take([])
	#expect(library.film == nil)
}

@Test func onlyProvidersThatAreHereAreNamed() {
	#expect(Provider.found(in: "sessions: []\napp:\n  version: 1\n").isEmpty)
	#expect(Provider.found(in: "sessions: []\nbrowse:\n  sessions: []\napp:\n") == [.browse])
	// A session may be named like one.
	#expect(Provider.found(in: "sessions:\n  - browse:\n").isEmpty)
}

@MainActor @Test func settingsAreOnUntilTurnedOff() throws {
	let name = "secondo-\(UUID())"
	let store = try #require(UserDefaults(suiteName: name))
	defer { store.removePersistentDomain(forName: name) }
	let settings = Settings(store)
	#expect(settings.showsGlance && settings.showsFilmCard)
	settings.showsGlance = false
	#expect(!Settings(store).showsGlance && Settings(store).showsFilmCard)
}

/// A page with something on it, as a film's picture.
@MainActor private func page() throws -> CGImage {
	let view = NSHostingView(rootView: PracticeView(price: "64", saved: true, picture: true))
	view.frame = CGRect(origin: .zero, size: PracticeWindow.size)
	let picture = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
	view.cacheDisplay(in: view.bounds, to: picture)
	return try #require(picture.cgImage)
}

@MainActor @Test func everyRecordingsPageDraws() throws {
	let page = try page()
	let films = [
		film("a", "调整报价"), film("b", "接管标签页", agent: .codex, ago: 1),
		film("c", "导出发票", agent: .codex, ago: 2, seconds: 18, state: .broken(.displayGone)),
		film("d", "一个很长很长很长很长的录像名字放不下", agent: nil, ago: 5, seconds: nil, state: .broken(.sessionGone)),
	]
	let pictures = ["a": page, "b": page, "c": page]
	let moments = Moments(
		clicks: [.init(at: 5, x: 0.3, y: 0.3), .init(at: 11, x: 0.5, y: 0.5), .init(at: 19.8, x: 0.62, y: 0.55)], marks: [.init(at: 34, name: "edited")])
	for (name, library, at) in [
		("films", Library(films, pictures: pictures), 20.0), ("films-broken", Library(films, pictures: pictures, chosen: "c"), 0),
		("films-nothing", Library(films, pictures: pictures, chosen: "d"), 0), ("films-none", Library([]), 0),
	] {
		let player = library.film.map { Player($0, $0.state == .ready ? moments : Moments(), at: at) } ?? Player()
		let window = SetupWindow(
			FilmsView(library: library, player: player, actions: .init()).frame(width: FilmsView.size.width, height: FilmsView.size.height),
			size: FilmsView.size)
		try draw(window, name)
	}
	let notice = FloatingPanel()
	notice.contentView = Face(NoticeView(text: "屏幕会闪一下：Secondo 正在切换到高清分辨率。").background(Material(shape: 14)))
	notice.setContentSize(try #require(notice.contentView).fittingSize)
	try draw(notice, "notice")
	for (name, film) in [("card", films[0]), ("card-broken", films[2]), ("card-nothing", films[3])] {
		let panel = FloatingPanel()
		panel.contentView = Face(
			FilmCardView(film: film, picture: pictures[film.id], open: {}, close: {}, hover: { _ in }).background(Material(shape: 12)))
		panel.setContentSize(try #require(panel.contentView).fittingSize)
		try draw(panel, name)
	}
}

@MainActor @Test func everySettingsPageDraws() throws {
	let settings = Settings(try #require(UserDefaults(suiteName: "secondo-pictures")))
	for (name, missing, providers) in [("settings", [], []), ("settings-all", [Permission.screen], Provider.allCases)] {
		let view = SettingsView(settings: settings, login: LoginItem(), missing: missing, providers: providers, version: "1.0")
		let window = SetupWindow(view, size: .zero)
		window.setContentSize(try #require(window.contentView).fittingSize)
		try draw(window, name)
	}
}
