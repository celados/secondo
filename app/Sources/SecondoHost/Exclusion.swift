import ScreenCaptureKit

/// Keeps every other app out of a stream's picture, also one that opens while it
/// runs: until the filter knows it, frames are not clean.
final class Exclusion: @unchecked Sendable {
	private let framing: Framing
	private let queue: DispatchQueue
	/// A window macOS will not leave out (the window server's own).
	private let foreign: (WindowInfo) -> Void

	// Everything below belongs to `queue`.
	private var leftOut = Framing.LeftOut()
	private var unexcludable: Set<CGWindowID> = []
	private var refreshing = false
	/// Frames composed before this host time may still show an app just left out.
	private var cleanAfterMs = 0.0

	init(_ framing: Framing, on queue: DispatchQueue, foreign: @escaping (WindowInfo) -> Void = { _ in }) {
		self.framing = framing
		self.queue = queue
		self.foreign = foreign
	}

	func filter() async throws -> SCContentFilter {
		let (filter, leftOut) = try await framing.filter()
		queue.sync { self.leftOut = leftOut }
		return filter
	}

	/// Whether a frame of `at` shows the pictured app alone. If not, the filter is
	/// made anew. On `queue`.
	func clean(at: Double, _ stream: SCStream?) -> Bool {
		guard at > cleanAfterMs else { return false }
		let strangers = Windows.onScreen().filter {
			$0.pid != framing.window.pid && !leftOut.covers($0) && !unexcludable.contains($0.id)
				&& $0.frame.intersects(framing.crop)
		}
		guard !strangers.isEmpty else { return true }
		guard !refreshing else { return false }
		refreshing = true
		Task { [self] in
			let next = try? await framing.filter()
			if let next { try? await stream?.updateContentFilter(next.0) }
			queue.async { [self] in
				refreshing = false
				// The update returns a frame or two before it shows.
				cleanAfterMs = hostMs() + 100
				guard let next else { return }
				leftOut = next.1
				for stranger in strangers where !leftOut.covers(stranger) {
					unexcludable.insert(stranger.id)
					foreign(stranger)
				}
			}
		}
		return false
	}
}
