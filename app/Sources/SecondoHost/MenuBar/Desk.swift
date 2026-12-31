import AppKit
import SwiftUI

/// Who is at work on this Mac, and what for. The menu bar and its panel are drawn
/// from this alone; sessions say what they do, recorders what they film.
@MainActor @Observable final class Desk {
	struct Session: Identifiable, Equatable {
		let id: ObjectIdentifier
		var name: String
		var agent: Agent?
		/// The agent's thread, by the title the person knows.
		var thread: String?
		var window: CGWindowID
		/// The app that window is of.
		var app: String
		/// Nil between scripts, while the agent thinks.
		var doing: Doing?
		var film = Film.none
		var control = Control.agent
		/// The person ended it, and it is finishing up.
		var ending = false

		/// Agents that name no session all call it `default`.
		var title: String { name == "default" ? thread ?? app : name }
	}

	/// Whose the window is, as the session says. `returning` is this app's own: asked
	/// for, and not yet done.
	enum Control { case agent, taking, user, returning }

	enum Film: Equatable {
		case none
		case filming(since: Date, before: TimeInterval)
		case paused(TimeInterval)

		func elapsed(at now: Date) -> TimeInterval {
			switch self {
			case .none: 0
			case .filming(let since, let before): before + max(0, now.timeIntervalSince(since))
			case .paused(let before): before
			}
		}
		var isFilming: Bool { if case .filming = self { true } else { false } }

		func paused(at now: Date) -> Film { self == .none ? .none : .paused(elapsed(at: now)) }
		func resumed(at now: Date) -> Film { self == .none ? .none : .filming(since: now, before: elapsed(at: now)) }
	}

	/// The six looks of the menu bar icon, the most pressing first.
	enum Look: Equatable {
		case needsYou
		case filming(Film)
		case yours
		case working
		/// An agent has a window and is between two steps.
		case holding
		case idle
	}

	/// In the order they came.
	private(set) var sessions: [Session] = []
	/// Permissions an agent waits for.
	var missing: [Permission] = []
	/// A session whose window would not come to the person, until they have read so.
	var refused: Session?
	/// Pictures of the windows, taken while the panel is open.
	var pictures: [ObjectIdentifier: CGImage] = [:]

	var look: Look {
		if !missing.isEmpty { return .needsYou }
		if let film = sessions.map(\.film).first(where: \.isFilming) { return .filming(film) }
		if sessions.contains(where: { $0.control != .agent }) { return .yours }
		if sessions.contains(where: { $0.doing != nil }) { return .working }
		return sessions.isEmpty ? .idle : .holding
	}

	/// What a session says of itself. What it films and that it is ending are not its to say.
	func report(_ told: Session) {
		guard let index = sessions.firstIndex(where: { $0.id == told.id }) else { return sessions.append(told) }
		var session = told
		session.film = sessions[index].film
		session.ending = sessions[index].ending
		if session.control == .user, sessions[index].control == .returning { session.control = .returning }
		if session != sessions[index] { sessions[index] = session }
	}

	func change(_ id: ObjectIdentifier, _ change: (inout Session) -> Void) {
		guard let index = sessions.firstIndex(where: { $0.id == id }) else { return }
		change(&sessions[index])
	}

	/// One that is gone has nothing to give back.
	func control(of id: ObjectIdentifier) -> Control { sessions.first { $0.id == id }?.control ?? .agent }

	/// Whether it came true in time.
	func within(_ seconds: Double, _ holds: (Desk) -> Bool) async -> Bool {
		let deadline = ContinuousClock.now + .seconds(seconds)
		while !holds(self) {
			guard ContinuousClock.now < deadline, !Task.isCancelled else { return false }
			try? await Task.sleep(for: .milliseconds(50))
		}
		return true
	}

	func remove(_ id: ObjectIdentifier) {
		sessions.removeAll { $0.id == id }
		pictures[id] = nil
	}
}

/// One action, as `src/driver/doing.ts` names it.
struct Doing: Equatable {
	/// Empty when a script runs and has not touched the window yet.
	var verb = ""
	var name: String?

	var sentence: String {
		let (english, chinese) = Self.verbs[verb] ?? ("Working", "操作中")
		guard let name else { return t(english, chinese) }
		return t("\(Self.onto[verb] ?? english) “\(name)”", "\(chinese)“\(name)”")
	}

	private static let verbs = [
		"click": ("Clicking", "点击"), "hover": ("Pointing", "指向"), "drag": ("Dragging", "拖动"),
		"type": ("Typing", "输入文字"), "press": ("Pressing keys", "按键"), "fill": ("Filling in a field", "填写"),
		"select": ("Choosing", "选择"), "scroll": ("Scrolling", "滚动"), "wait": ("Waiting for the app", "等待响应"),
		"open": ("Opening a page", "打开网页"), "answer": ("Answering a dialog", "回答对话框"),
		"look": ("Reading the window", "查看窗口"),
	]
	/// Where English needs another word before a name.
	private static let onto = ["hover": "Pointing at", "fill": "Filling in", "select": "Choosing in"]
}

/// An agent shows as its own icon; its name is for tooltips and VoiceOver.
enum Agent: String {
	case claudeCode = "claude-code"
	case codex, agy

	var name: String {
		switch self {
		case .claudeCode: "Claude Code"
		case .codex: "Codex"
		case .agy: "Antigravity"
		}
	}
}
