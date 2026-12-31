import AppKit
import SwiftUI
import Testing

@testable import SecondoHost

private final class Key {}

@MainActor private final class Scene {
	let desk = Desk()
	private var keys: [Key] = []

	@discardableResult func session(
		_ name: String, agent: Agent? = .claudeCode, thread: String? = nil, app: String = "Chromium", doing: Doing? = nil,
		film: Desk.Film = .none, control: Desk.Control = .agent, ending: Bool = false
	) -> ObjectIdentifier {
		let key = Key()
		keys.append(key)
		let id = ObjectIdentifier(key)
		desk.report(.init(id: id, name: name, agent: agent, thread: thread, window: 1, app: app, doing: doing, control: control))
		desk.change(id) {
			$0.film = film
			$0.ending = ending
		}
		return id
	}
}

@MainActor @Test func theIconSaysTheMostPressing() {
	let scene = Scene()
	let desk = scene.desk
	#expect(desk.look == .idle)
	let one = scene.session("orders")
	#expect(desk.look == .holding)
	let two = scene.session("prices", doing: .init(verb: "click", name: "Save"))
	#expect(desk.look == .working)
	let film = Desk.Film.filming(since: .now, before: 0)
	desk.change(one) { $0.film = film }
	#expect(desk.look == .filming(film))
	// Nothing is being filmed while it is paused.
	desk.change(one) { $0.film = $0.film.paused(at: .now) }
	#expect(desk.look == .working)
	desk.change(two) { $0.control = .user }
	#expect(desk.look == .yours)
	desk.missing = [.screen]
	#expect(desk.look == .needsYou)
	desk.missing = []
	desk.remove(one)
	desk.remove(two)
	#expect(desk.look == .idle)
}

@MainActor @Test func aReportLeavesTheFilmAndTheEndingAlone() throws {
	let scene = Scene()
	let id = scene.session("orders", film: .paused(12), ending: true)
	scene.desk.report(
		.init(id: id, name: "orders", agent: .codex, thread: nil, window: 2, app: "Notes", doing: .init(verb: "type")))
	let session = try #require(scene.desk.sessions.first)
	#expect(scene.desk.sessions.count == 1)
	#expect(session.film == .paused(12) && session.ending && session.window == 2)
}

@Test func filmedTimeStandsStillWhilePaused() {
	let start = Date(timeIntervalSince1970: 0)
	let paused = Desk.Film.filming(since: start, before: 0).paused(at: start + 10)
	#expect(paused.elapsed(at: start + 60) == 10)
	#expect(paused.resumed(at: start + 60).elapsed(at: start + 65) == 15)
	#expect(Desk.Film.none.paused(at: start) == .none)
	#expect([0, 9.9, 84, 3723].map(clock) == ["0:00", "0:09", "1:24", "1:02:03"])
}

/// Every state can be drawn. `SECONDO_PICTURES=<folder>` keeps the pictures, to look at.
@MainActor @Test func everyPanelDraws() throws {
	let film = Desk.Film.filming(since: .now - 24, before: 0)
	let states: [(String, (Scene) -> Void)] = [
		("panel-empty", { _ in }),
		("panel-one", { $0.session("default", thread: "把秋季价格表更新到后台", doing: .init(verb: "click", name: "保存")) }),
		(
			"panel-many",
			{
				let filmed = $0.session("改商品价格", doing: .init(verb: "fill", name: "Price"), film: film)
				$0.desk.pictures[filmed] = sample
				$0.session("release-notes", agent: .codex, app: "Notes")
				$0.session("default", agent: .agy, app: "Preview", film: .paused(84))
				$0.session("a session with a name much too long for one line", agent: nil, ending: true)
			}
		),
		(
			"panel-yours",
			{
				$0.session("秋季价格", film: .paused(84), control: .user)
				$0.session("release-notes", agent: .codex, app: "Notes")
			}
		),
		(
			"panel-permission",
			{
				$0.desk.missing = [.screen]
				$0.session("改商品价格")
			}
		),
		("panel-permissions", { $0.desk.missing = [.accessibility, .screen] }),
	]
	for (name, fill) in states {
		let scene = Scene()
		fill(scene)
		let panel = DeskPanel(PanelView(desk: scene.desk, actions: .init()))
		panel.anchor(under: CGRect(x: 1400, y: 876, width: 24, height: 24), on: nil)
		#expect(panel.frame.width == PanelView.width)
		try draw(panel, name)
	}
}

@MainActor @Test func theBarFollowsWhoHasTheWindow() {
	let scene = Scene()
	let desk = scene.desk
	let id = scene.session("orders", film: .filming(since: .now, before: 0))
	#expect(desk.handover == nil)
	desk.change(id) { $0.control = .taking }
	#expect(desk.handover == .taking)
	desk.change(id) {
		$0.control = .user
		$0.film = .paused(3)
	}
	#expect(desk.handover == .yours(agent: .claudeCode, paused: true))
	// Asked for, but the session has not done it: what it reports meanwhile changes nothing.
	desk.change(id) { $0.control = .returning }
	var told = desk.sessions[0]
	told.control = .user
	desk.report(told)
	#expect(desk.handover == .returning)
	told.control = .agent
	desk.report(told)
	#expect(desk.handover == nil)
	desk.refused = told
	#expect(desk.handover == .failed(agent: .claudeCode))
}

@Test func aWindowTakenOverFitsTheScreen() {
	let screen = CGRect(x: 0, y: 34, width: 1512, height: 900)
	#expect(Handover.place(CGSize(width: 1000, height: 600), on: screen) == CGRect(x: 256, y: 146, width: 1000, height: 600))
	#expect(Handover.place(CGSize(width: 1920, height: 1000), on: screen) == CGRect(x: 0, y: 34, width: 1512, height: 824))
}

@MainActor @Test func everyBarDraws() throws {
	let states: [(String, HandoverState)] = [
		("bar-taking", .taking), ("bar-yours", .yours(agent: .claudeCode, paused: false)),
		("bar-yours-paused", .yours(agent: .codex, paused: true)), ("bar-failed", .failed(agent: nil)),
	]
	for (name, state) in states {
		let panel = FloatingPanel()
		panel.contentView = Face(HandoverView(state: state).background(Material(shape: 14)))
		panel.setContentSize(try #require(panel.contentView).fittingSize)
		try draw(panel, name)
	}
}

@MainActor @Test func everyMarkDraws() throws {
	let film = Desk.Film.filming(since: .now, before: 0)
	var pictures: [Data] = []
	for (name, look) in [
		("mark-idle", Desk.Look.idle), ("mark-holding", .holding), ("mark-filming", .filming(film)),
		("mark-needs-you", .needsYou), ("mark-yours", .yours),
	] {
		let mark = Mark()
		// On white, whatever this Mac looks like now.
		mark.appearance = NSAppearance(named: .aqua)
		mark.look = look
		pictures.append(try Pictures.of(mark, name, scale: 8))
	}
	#expect(Set(pictures).count == pictures.count)
}

private let sample: CGImage = {
	let context = CGContext(
		data: nil, width: 320, height: 180, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
		bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
	context.setFillColor(CGColor(red: 0.93, green: 0.95, blue: 0.96, alpha: 1))
	context.fill(CGRect(x: 0, y: 0, width: 320, height: 180))
	context.setFillColor(CGColor(red: 0.2, green: 0.45, blue: 0.9, alpha: 1))
	context.fill(CGRect(x: 230, y: 20, width: 70, height: 26))
	return context.makeImage()!
}()
