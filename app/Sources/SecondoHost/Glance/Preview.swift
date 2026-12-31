import AppKit
@preconcurrency import ScreenCaptureKit

/// The living picture of a window, for the person to look at. Nothing of it is kept.
///
/// Starting a stream costs the system most of a core for some ten seconds, a
/// running one next to nothing: it is kept for a while after it was last looked at.
final class Preview: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
	let window: CGWindowID
	/// Of the window as it was framed.
	let frame: CGRect
	private let show: (IOSurface) -> Void
	private let queue = DispatchQueue(label: "secondo.preview", qos: .userInitiated)
	private let others: Exclusion
	private let framing: Framing
	private var stream: SCStream?
	private var veil: Veil?
	/// The stream broke off, as when its display went away.
	private(set) var over = false
	let begun = ContinuousClock.now

	/// `show` runs on the main thread.
	init(_ window: CGWindowID, show: @escaping (IOSurface) -> Void) throws {
		self.window = window
		self.show = show
		framing = try Framing(of: window)
		frame = framing.window.frame
		others = Exclusion(framing, on: queue)
	}

	@MainActor func start() async {
		do {
			let config = framing.configuration()
			// Enough for the large size; the small one is scaled on the screen.
			let shrink = min(1, 960 / Double(framing.size.width))
			config.width = Int(Double(framing.size.width) * shrink)
			config.height = Int(Double(framing.size.height) * shrink)
			config.minimumFrameInterval = CMTime(value: 1, timescale: 10)
			let stream = SCStream(filter: try await others.filter(), configuration: config, delegate: self)
			try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
			guard !over else { return }
			veil = Veil(over: framing.crop)
			queue.sync { self.stream = stream }
			try await stream.startCapture()
			// Told to stop while it started.
			if over { try? await stream.stopCapture() }
		} catch { stop() }
	}

	@MainActor func stop() {
		over = true
		veil?.lift()
		veil = nil
		let stream = queue.sync {
			defer { self.stream = nil }
			return self.stream
		}
		Task { try? await stream?.stopCapture() }
	}

	func stream(_: SCStream, didStopWithError _: Error) { Task { @MainActor in stop() } }

	func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
		guard type == .screen, let pixels = sample.imageBuffer,
			let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
				as? [[SCStreamFrameInfo: Any]])?.first,
			let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
			others.clean(at: sample.presentationTimeStamp.seconds * 1000, stream),
			let surface = CVPixelBufferGetIOSurface(pixels)?.takeUnretainedValue()
		else { return }
		let picture = unsafeBitCast(surface, to: IOSurface.self)
		DispatchQueue.main.async { [self] in if !over { show(picture) } }
	}
}
