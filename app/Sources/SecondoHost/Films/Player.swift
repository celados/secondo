import AVFoundation
import SwiftUI

/// Plays one film at a time.
@MainActor @Observable final class Player {
	private(set) var film: Film?
	private(set) var moments = Moments()
	private(set) var playing = false
	private(set) var now = 0.0
	var length: Double { film?.seconds ?? 0 }
	@ObservationIgnored let av = AVPlayer()
	@ObservationIgnored private var ticks: Any?
	@ObservationIgnored private var rate: NSKeyValueObservation?
	@ObservationIgnored private var reading: Task<Void, Never>?

	init() {
		av.actionAtItemEnd = .pause
		// Fine enough for the ring around a click.
		ticks = av.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 30), queue: .main) { [weak self] time in
			MainActor.assumeIsolated { self?.tick(time.seconds) }
		}
		// Its end, wherever the file has it, and one that cannot go on.
		rate = av.observe(\.rate) { [weak self] _, _ in
			Task { @MainActor in self?.halted() }
		}
	}

	/// One moment of it, for a picture.
	convenience init(_ film: Film, _ moments: Moments, at now: Double) {
		self.init()
		(self.film, self.moments, self.now) = (film, moments, now)
	}

	func show(_ film: Film?) {
		guard film?.id != self.film?.id || film?.seconds != self.film?.seconds else { return }
		pause()
		(self.film, moments, now) = (film, Moments(), 0)
		av.replaceCurrentItem(with: film?.seconds == nil ? nil : film.map { AVPlayerItem(url: $0.video) })
		reading?.cancel()
		guard let film else { return }
		reading = Task {
			let read = await Task.detached { Moments.read(film) }.value
			if !Task.isCancelled { moments = read }
		}
	}

	private func tick(_ at: Double) {
		guard playing else { return }
		now = min(at, length)
	}

	private func halted() {
		guard playing, av.rate == 0 else { return }
		playing = false
		if now > length - 0.1 { now = length }
	}

	func toggle() { playing ? pause() : play() }

	func play() {
		guard length > 0 else { return }
		if now >= length - 0.1 { seek(to: 0) }
		playing = true
		av.play()
	}

	func pause() {
		playing = false
		av.pause()
	}

	func seek(to at: Double) {
		now = min(max(at, 0), length)
		av.seek(to: CMTime(seconds: now, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
	}

	/// The clicks whose ring is still spreading, and how far it has.
	var rings: [(click: Moments.Click, part: Double)] {
		moments.clicks.compactMap {
			let part = (now - $0.at) / 0.5
			return part >= 0 && part < 1 ? ($0, part) : nil
		}
	}

	/// The click or mark nearest to a place on the time line, if it is meant.
	func snapped(_ at: Double, within reach: Double) -> Double {
		let near = (moments.clicks.map(\.at) + moments.marks.map(\.at)).min { abs($0 - at) < abs($1 - at) }
		return near.map { abs($0 - at) <= reach ? $0 : at } ?? at
	}
}
