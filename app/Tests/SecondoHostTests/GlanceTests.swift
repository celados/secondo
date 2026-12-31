import AppKit
import Testing

@testable import SecondoHost

private final class Key {}
private let keys = [Key(), Key()]
private let (one, two) = (ObjectIdentifier(keys[0]), ObjectIdentifier(keys[1]))
private let start = Date(timeIntervalSince1970: 0)

private func seen(_ id: ObjectIdentifier, acting: Bool = true, theirs: Bool = false, hidden: Bool = true) -> Glance.Seen {
	.init(id: id, acting: acting, theirs: theirs, hidden: hidden)
}

/// Looks once a second from `from` to `to`.
private func pass(
	_ glance: inout Glance, _ from: Int, _ to: Int, fullScreen: Bool = false, _ sessions: Glance.Seen...
) {
	for second in from...to { glance.look(sessions, fullScreen: fullScreen, at: start + Double(second)) }
}

@Test func itComesAfterThreeSecondsAndGoesAfterEight() {
	var glance = Glance()
	pass(&glance, 0, 2, seen(one))
	#expect(glance.shown == nil)
	pass(&glance, 3, 3, seen(one))
	#expect(glance.shown == .picture(one))
	// Between two scripts it stays.
	pass(&glance, 4, 10, seen(one, acting: false))
	#expect(glance.shown == .picture(one))
	pass(&glance, 11, 11, seen(one, acting: false))
	#expect(glance.shown == nil)
}

@Test func shortScriptsWithThoughtsBetweenAreOneSpell() {
	var glance = Glance()
	pass(&glance, 0, 0, seen(one))
	pass(&glance, 1, 4, seen(one, acting: false))
	pass(&glance, 5, 5, seen(one))
	#expect(glance.shown == .picture(one))
}

@Test func workThatIsOverIsNotShown() {
	var glance = Glance()
	pass(&glance, 0, 1, seen(one))
	pass(&glance, 2, 12, seen(one, acting: false))
	#expect(glance.shown == nil)
}

@Test func aPictureAskedForCanAlwaysBeClosed() {
	var glance = Glance()
	pass(&glance, 0, 4, seen(one, hidden: false))
	glance.pin(one)
	pass(&glance, 5, 5, seen(one, hidden: false))
	#expect(glance.shown == .picture(one))
	// A talk begins; it was not asked for over that.
	pass(&glance, 6, 9, fullScreen: true, seen(one, hidden: false))
	#expect(glance.shown == nil)
	// During one, whoever asks gets it.
	glance.pin(one)
	pass(&glance, 10, 12, fullScreen: true, seen(one, hidden: false))
	#expect(glance.shown == .picture(one))
}

@Test func turnedOffItOnlyComesWhenAskedFor() {
	var glance = Glance()
	for second in 0...9 { glance.look([seen(one)], fullScreen: false, wanted: false, at: start + Double(second)) }
	#expect(glance.shown == nil)
	glance.pin(one)
	glance.look([seen(one)], fullScreen: false, wanted: false, at: start + 10)
	#expect(glance.shown == .picture(one))
}

@Test func aWindowInSightGetsAStrip() {
	var glance = Glance()
	pass(&glance, 0, 4, seen(one, hidden: false))
	#expect(glance.shown == .strip(one))
	pass(&glance, 5, 5, seen(one))
	#expect(glance.shown == .picture(one))
}

@Test func closedOnceItStaysAwayUntilAskedFor() {
	var glance = Glance()
	pass(&glance, 0, 4, seen(one))
	glance.dismiss()
	#expect(glance.shown == nil)
	pass(&glance, 5, 60, seen(one))
	#expect(glance.shown == nil)
	// The other session is another matter.
	pass(&glance, 61, 65, seen(one), seen(two))
	#expect(glance.shown == .picture(two))
	glance.pin(one)
	pass(&glance, 66, 120, seen(one, acting: false), seen(two))
	#expect(glance.shown == .picture(one))
	glance.dismiss()
	pass(&glance, 121, 121, seen(one))
	#expect(glance.shown == nil)
}

@Test func twoAtWorkDoNotTakeTurns() {
	var glance = Glance()
	pass(&glance, 0, 4, seen(one))
	pass(&glance, 5, 20, seen(one), seen(two))
	#expect(glance.shown == .picture(one))
	pass(&glance, 21, 21, seen(one, acting: false), seen(two))
	#expect(glance.shown == .picture(two))
}

@Test func notOverAFullScreenAppNorAWindowTheyHave() {
	var glance = Glance()
	pass(&glance, 0, 9, fullScreen: true, seen(one))
	#expect(glance.shown == nil)
	pass(&glance, 10, 10, seen(one))
	#expect(glance.shown == .picture(one))
	pass(&glance, 11, 11, seen(one, theirs: true))
	#expect(glance.shown == nil)
	glance.pin(one)
	pass(&glance, 12, 12, seen(one, theirs: true))
	#expect(glance.shown == nil)
	pass(&glance, 13, 13)
	#expect(glance.shown == nil)
}

@Test func coverIsMeasured() {
	let window = CGRect(x: 0, y: 0, width: 1200, height: 800)
	#expect(Glance.covered(window, by: []) == 0)
	#expect(Glance.covered(window, by: [CGRect(x: 0, y: 0, width: 600, height: 800)]) == 0.5)
	#expect(Glance.covered(window, by: [CGRect(x: 0, y: 0, width: 700, height: 800), window]) == 1)
}

@Test func itGoesToTheNearestCorner() {
	let free = CGRect(x: 0, y: 0, width: 1500, height: 900)
	#expect(GlanceCorner.nearest(to: CGPoint(x: 1400, y: 100), in: free) == .lowerRight)
	#expect(GlanceCorner.nearest(to: CGPoint(x: 100, y: 800), in: free) == .upperLeft)
	for corner in GlanceCorner.allCases {
		let frame = corner.frame(CGSize(width: 320, height: 218), in: free)
		#expect(free.contains(frame))
		#expect(GlanceCorner.nearest(to: CGPoint(x: frame.midX, y: frame.midY), in: free) == corner)
	}
}

@MainActor @Test func everyGlanceDraws() throws {
	let sample = try #require(NSImage(systemSymbolName: "macwindow", accessibilityDescription: nil))
	let states: [(String, Desk.Film, Doing?, Bool)] = [
		("glance", .none, .init(verb: "click", name: "保存"), false),
		("glance-film", .filming(since: .now - 24, before: 0), .init(verb: "fill", name: "A field with a very long name that does not fit"), false),
		("glance-paused", .paused(84), nil, false), ("glance-large", .none, .init(verb: "type"), true),
	]
	for (name, film, doing, large) in states {
		let desk = Desk()
		desk.report(.init(id: one, name: "orders", agent: .claudeCode, window: 1, app: "Chromium", doing: doing))
		desk.change(one) { $0.film = film }
		let model = GlanceModel(desk)
		model.id = one
		model.size = CGSize(width: 1600, height: 900)
		model.large = large
		model.pointer = CGPoint(x: 0.6, y: 0.5)
		model.picture.contents = sample
		let panel = FloatingPanel()
		panel.contentView = Face(GlanceView(model: model, actions: .init()))
		panel.setContentSize(try #require(panel.contentView).fittingSize)
		#expect(panel.frame.width == model.width)
		try draw(panel, name)
	}
	let panel = FloatingPanel()
	let session = Desk.Session(id: one, name: "orders", agent: .codex, window: 1, app: "Notes")
	panel.contentView = Face(StripView(session: session, take: {}).background(Material(shape: 9)))
	panel.setContentSize(try #require(panel.contentView).fittingSize)
	try draw(panel, "strip")
}
