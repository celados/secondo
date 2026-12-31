import CoreGraphics
import Foundation

/// Decides which session a person is shown without asking, and how. Nothing here
/// looks at a clock or a screen: both come in, so every path can be tested.
struct Glance: Equatable {
	/// What is known of one session now.
	struct Seen {
		let id: ObjectIdentifier
		/// An action is under way, not just a session open.
		let acting: Bool
		/// The person has its window, or is about to.
		let theirs: Bool
		/// Its window is on no screen of theirs, or mostly covered.
		let hidden: Bool
	}

	enum Shown: Equatable {
		/// The floating picture of a window they cannot see.
		case picture(ObjectIdentifier)
		/// A small mark on a window they can.
		case strip(ObjectIdentifier)

		var id: ObjectIdentifier {
			switch self {
			case .picture(let id), .strip(let id): id
			}
		}
	}

	/// Shorter work than this is over before anyone has looked.
	static let after: TimeInterval = 3
	/// Agents think between two scripts; this long is not the end of it.
	static let rest: TimeInterval = 8

	private struct Spell: Equatable {
		var since: Date
		var last: Date
	}

	private(set) var shown: Shown?
	private var spells: [ObjectIdentifier: Spell] = [:]
	private var dismissed: Set<ObjectIdentifier> = []
	/// Asked for by the person: stays until they close it.
	private var pinned: ObjectIdentifier?
	private var wasFullScreen = false

	/// `wanted` is the person's setting: turned off, only what they ask for shows.
	mutating func look(_ sessions: [Seen], fullScreen: Bool, wanted: Bool = true, at now: Date) {
		let here = Set(sessions.map(\.id))
		spells = spells.filter { here.contains($0.key) && now.timeIntervalSince($0.value.last) < Self.rest }
		dismissed.formIntersection(here)
		if let pinned, !here.contains(pinned) { self.pinned = nil }
		for session in sessions where session.acting {
			spells[session.id, default: Spell(since: now, last: now)].last = now
		}
		// It was not asked for over the talk that begins now.
		if fullScreen, !wasFullScreen { pinned = nil }
		wasFullScreen = fullScreen
		if let pinned, let session = sessions.first(where: { $0.id == pinned }) {
			shown = session.theirs ? nil : .picture(pinned)
		} else {
			shown = choose(sessions, quiet: fullScreen, wanted: wanted, at: now).map { $0.hidden ? .picture($0.id) : .strip($0.id) }
		}
	}

	private func choose(_ sessions: [Seen], quiet: Bool, wanted: Bool, at now: Date) -> Seen? {
		// A talk or a film is not to be disturbed.
		guard !quiet else { return nil }
		let ready = sessions.filter { session in
			guard !session.theirs, wanted || !session.hidden, !dismissed.contains(session.id), let spell = spells[session.id] else { return false }
			return shown?.id == session.id || spell.last.timeIntervalSince(spell.since) >= Self.after
		}
		// The one shown stays until it rests, or two at work would take turns.
		if let current = ready.first(where: { $0.id == shown?.id }), current.acting { return current }
		let latest = ready.max { spells[$0.id]!.last < spells[$1.id]!.last }
		if let latest, latest.acting { return latest }
		return ready.first { $0.id == shown?.id } ?? latest
	}

	/// Closed by the person: this session does not come up by itself again.
	mutating func dismiss() {
		guard let id = shown?.id else { return }
		dismissed.insert(id)
		if pinned == id { pinned = nil }
		shown = nil
	}

	mutating func pin(_ id: ObjectIdentifier) {
		dismissed.remove(id)
		pinned = id
	}

	/// How much of `window` is under `above`, by a grid of points.
	static func covered(_ window: CGRect, by above: [CGRect]) -> Double {
		let (columns, rows) = (12, 8)
		var under = 0
		for column in 0..<columns {
			for row in 0..<rows {
				let point = CGPoint(
					x: window.minX + (Double(column) + 0.5) / Double(columns) * window.width,
					y: window.minY + (Double(row) + 0.5) / Double(rows) * window.height)
				if above.contains(where: { $0.contains(point) }) { under += 1 }
			}
		}
		return Double(under) / Double(columns * rows)
	}
}
