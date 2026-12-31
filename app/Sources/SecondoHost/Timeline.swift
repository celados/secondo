import Foundation

/// Which constant-rate video slot a host time falls in, across pauses.
/// Paused time takes no slots: each resume starts a segment with its own
/// host-to-video correspondence.
struct Timeline {
	struct Segment: Equatable {
		let hostMs: Double
		let slot: Int
	}

	let fps: Int
	private(set) var segments: [Segment] = []
	/// The next slot to write.
	private(set) var next = 0
	private(set) var running = false

	init(fps: Int) { self.fps = fps }

	mutating func resume(at hostMs: Double) {
		guard !running else { return }
		running = true
		segments.append(Segment(hostMs: hostMs, slot: next))
	}

	/// The slot nearest to `hostMs`; nil while paused.
	func slot(at hostMs: Double) -> Int? {
		guard running, let segment = segments.last else { return nil }
		let elapsed = (hostMs - segment.hostMs) * Double(fps) / 1000
		return segment.slot + max(0, Int(elapsed.rounded()))
	}

	/// Whether a frame is from before the film went on.
	func isBefore(_ hostMs: Double) -> Bool { segments.last.map { hostMs < $0.hostMs } ?? false }

	/// Whether nothing of this segment is written, and hardly any of it is over.
	func isFresh(_ hostMs: Double) -> Bool {
		segments.last.map { next == $0.slot && hostMs - $0.hostMs < 100 } ?? false
	}

	mutating func advance() { next += 1 }
	mutating func pause() { running = false }

	func videoMs(slot: Int) -> Double { Double(slot) * 1000 / Double(fps) }

	var json: [JSON] {
		segments.map { ["hostMs": $0.hostMs, "videoMs": videoMs(slot: $0.slot)] }
	}
}
