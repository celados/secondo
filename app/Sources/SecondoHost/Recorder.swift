import AppKit
import AVFoundation
@preconcurrency import ScreenCaptureKit

/// Films one app's windows inside a fixed rectangle of one display.
///
/// An app that shows up later is caught before its first frame is written: a
/// frame is held while an app the filter does not know has a window in the
/// rectangle.
final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
	struct Start {
		let hostMs: Double
		let json: JSON
	}

	private let framing: Framing
	private var window: WindowInfo { framing.window }
	var windowId: CGWindowID { framing.window.id }
	private var crop: CGRect { framing.crop }
	private let fps: Int
	private let others: Exclusion
	private let emit: (String, JSON) -> Void
	/// The film broke off; this recorder has let go of everything.
	private let failed: (Recorder, HostFailure) -> Void

	private let queue = DispatchQueue(label: "secondo.recorder", qos: .userInteractive)
	// Everything below belongs to `queue`.
	private let writer: VideoWriter
	private var timeline: Timeline
	private var stream: SCStream?
	private var veil: Veil?
	private var last: CVPixelBuffer?
	/// The last picture before a pause, for where there is none of what came after it.
	private var before: CVPixelBuffer?
	private var geometry: CGRect
	private var fresh = 0
	private var held = 0
	private var firstFrame: CheckedContinuation<Double, Error>?
	private var ended = false
	private var closed = false
	private var frontObserver: NSObjectProtocol?
	private let path: String
	var folder: URL { URL(filePath: path).deletingLastPathComponent() }

	init(windowId: CGWindowID, path: String, fps: Int, emit: @escaping (String, JSON) -> Void,
		failed: @escaping (Recorder, HostFailure) -> Void
	) throws {
		framing = try Framing(of: windowId)
		self.path = path
		self.fps = fps
		self.emit = emit
		self.failed = failed
		others = Exclusion(framing, on: queue) {
			emit("capture.warning", ["code": "FOREIGN_WINDOW", "hostMs": hostMs(), "app": $0.app])
		}
		geometry = framing.window.frame
		timeline = Timeline(fps: fps)
		writer = try VideoWriter(
			url: URL(fileURLWithPath: path), width: framing.size.width, height: framing.size.height, fps: fps)
	}

	private func surface(_ frame: CGRect) -> JSON {
		[
			"windowId": Int(window.id), "app": window.app,
			"bundleId": NSRunningApplication(processIdentifier: window.pid)?.bundleIdentifier ?? "",
			"title": Windows.one(window.id)?.title ?? window.title,
			"frame": frame.json, "scale": framing.scale,
			// Where the window is in the picture, in points.
			"contentRect": frame.offsetBy(dx: -crop.minX, dy: -crop.minY).json,
		]
	}

	func start() async throws -> Start {
		do {
			return try await begin()
		} catch {
			abandon()
			throw error
		}
	}

	private func begin() async throws -> Start {
		let veil = await Veil(over: crop)
		queue.sync { self.veil = veil }
		let filter = try await others.filter()
		let config = framing.configuration()
		config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
		config.queueDepth = 8
		let stream = SCStream(filter: filter, configuration: config, delegate: self)
		try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
		queue.sync { self.stream = stream }
		let hostMs = try await withCheckedThrowingContinuation { continuation in
			queue.async { [self] in firstFrame = continuation }
			Task {
				do { try await stream.startCapture() } catch { queue.async { self.failFirst(error) } }
			}
			queue.asyncAfter(deadline: .now() + 8) { [self] in
				failFirst(HostFailure("NO_FRAME", "macOS delivered no frame in 8 s"))
			}
		}
		// The app in front draws its own title bar active; the film shows the change.
		let front = NSWorkspace.shared.notificationCenter.addObserver(
			forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil
		) { [emit] note in
			let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
			emit("capture.warning", [
				"code": "FRONT_CHANGED", "hostMs": SecondoHost.hostMs(), "app": app?.localizedName ?? "",
			])
		}
		queue.sync { frontObserver = front }
		return Start(
			hostMs: hostMs,
			json: [
				"hostMs": hostMs, "videoMs": 0, "width": framing.size.width, "height": framing.size.height,
				"fps": fps,
				"surface": surface(crop),
			])
	}

	private func failFirst(_ error: Error) {
		firstFrame?.resume(throwing: error)
		firstFrame = nil
	}

	// MARK: frames, on `queue`

	private func put(_ buffer: CVPixelBuffer) {
		writer.put(buffer, slot: timeline.next)
		timeline.advance()
	}

	/// Give every slot before `hostMs` the last frame, so a still window stays constant-rate.
	private func fill(until hostMs: Double) {
		guard let last = last ?? before, let target = timeline.slot(at: hostMs) else { return }
		while timeline.next < target { put(last) }
	}

	func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
		guard type == .screen, !ended, let pixels = sample.imageBuffer,
			let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
				as? [[SCStreamFrameInfo: Any]])?.first,
			let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete
		else { return }
		let at = sample.presentationTimeStamp.seconds * 1000
		guard trackWindow(at: at) else { return }
		guard others.clean(at: at, self.stream) else {
			if timeline.running { held += 1 } else { last = nil }
			return
		}
		if let firstFrame {
			timeline.resume(at: at)
			firstFrame.resume(returning: at)
			self.firstFrame = nil
		}
		guard timeline.running else {
			// While a person has the window elsewhere, what is left in its place is no picture of it.
			last = Windows.one(window.id)?.frame == geometry ? pixels : nil
			return
		}
		// What was on screen just before the film went on may be what it was paused for:
		// it is shown only if it is still there a moment later.
		if timeline.isBefore(at) {
			last = pixels
			return
		}
		if timeline.isFresh(at) { last = pixels }
		fill(until: at)
		last = pixels
		if let target = timeline.slot(at: at), timeline.next <= target {
			put(pixels)
			fresh += 1
		}
		if let error = writer.failed { end(error) }
	}

	/// False once the window is gone. What is filmed by then is whole: the session
	/// hears of it and stops, as for any window a person closes.
	private func trackWindow(at hostMs: Double) -> Bool {
		if closed { return false }
		guard let now = Windows.one(window.id) else {
			if firstFrame != nil {
				end(HostFailure("WINDOW_CLOSED", "the window closed as filming began"))
			} else {
				closed = true
				emit("window.closed", ["windowId": Int(window.id)])
			}
			return false
		}
		// While paused it may go anywhere, as to a person who takes it over.
		guard timeline.running, now.frame != geometry else { return true }
		geometry = now.frame
		emit("capture.geometry", ["hostMs": hostMs, "surface": surface(now.frame)])
		return true
	}

	func stream(_: SCStream, didStopWithError error: Error) {
		queue.async { [self] in
			failFirst(error)
			end(HostFailure("STREAM_STOPPED", "\(error.localizedDescription)"))
		}
	}

	private func end(_ error: Error) {
		guard !ended else { return }
		letGo()
		failed(self, error as? HostFailure ?? HostFailure("CAPTURE_FAILED", "\(error)"))
	}

	/// Finished, or broken off.
	var over: Bool { queue.sync { ended } }

	/// Stops filming. What is written so far is no film.
	func abandon() { queue.sync { letGo() } }

	private func letGo() {
		ended = true
		frontObserver.map(NSWorkspace.shared.notificationCenter.removeObserver)
		frontObserver = nil
		if let veil { Task { @MainActor in veil.lift() } }
		veil = nil
		guard let stream else { return }
		self.stream = nil
		Task { try? await stream.stopCapture() }
	}

	// MARK: control

	func pause() -> JSON {
		queue.sync {
			let now = hostMs()
			fill(until: now)
			timeline.pause()
			before = last ?? before
			return ["hostMs": now, "videoMs": timeline.videoMs(slot: timeline.next)]
		}
	}

	func resume() throws -> JSON {
		try queue.sync {
			guard Windows.one(window.id)?.frame == geometry else {
				throw HostFailure(
					"WINDOW_MOVED", "the window is not where it was when filming paused; stop this recording and film again")
			}
			let now = hostMs()
			timeline.resume(at: now)
			return [
				"hostMs": now, "videoMs": timeline.videoMs(slot: timeline.next), "surface": surface(geometry),
			]
		}
	}

	/// Finishes the file; once only. The caller still checks it: `missed` counts holes.
	func stop() async throws -> JSON {
		let broke = queue.sync {
			guard !ended else { return true }
			fill(until: hostMs())
			timeline.pause()
			letGo()
			return false
		}
		if broke { throw HostFailure("NOT_RECORDING", "this recording has already ended") }
		try await writer.finish(slots: timeline.next)
		return [
			"frames": writer.written, "missed": writer.missed, "fresh": fresh, "held": held,
			"file": try await VideoCheck.facts(of: URL(fileURLWithPath: path), fps: fps),
		]
	}
}
