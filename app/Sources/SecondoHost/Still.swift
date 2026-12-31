import CoreImage
import ScreenCaptureKit

/// One picture of a window, as it is now.
///
/// A covered window that nobody films stops drawing, and its last picture may be
/// an old one. A stream makes it draw again, so the picture is taken from one
/// that has run for a moment.
final class Still: NSObject, SCStreamOutput, @unchecked Sendable {
	private static let warmUp = Duration.milliseconds(300)

	private let queue = DispatchQueue(label: "secondo.still", qos: .userInitiated)
	private var last: CVPixelBuffer?

	/// Writes a PNG no longer than `maxSide` pixels on either side.
	static func write(_ windowId: CGWindowID, to path: String, maxSide: Int) async throws {
		let framing = try Framing(of: windowId)
		let veil = await Veil(over: framing.crop)
		defer { Task { @MainActor in veil.lift() } }
		let still = Still()
		let config = framing.configuration()
		let shrink = min(1, Double(maxSide) / Double(max(framing.size.width, framing.size.height)))
		config.width = Int(Double(framing.size.width) * shrink)
		config.height = Int(Double(framing.size.height) * shrink)
		let stream = SCStream(filter: try await framing.filter().0, configuration: config, delegate: nil)
		try stream.addStreamOutput(still, type: .screen, sampleHandlerQueue: still.queue)
		try await stream.startCapture()
		try? await Task.sleep(for: warmUp)
		let deadline = ContinuousClock.now + .seconds(5)
		var pixels = still.queue.sync { still.last }
		while pixels == nil, ContinuousClock.now < deadline {
			try? await Task.sleep(for: .milliseconds(50))
			pixels = still.queue.sync { still.last }
		}
		try? await stream.stopCapture()
		guard let pixels else { throw HostFailure("NO_FRAME", "macOS delivered no frame in 5 s") }
		try CIContext().writePNGRepresentation(
			of: CIImage(cvPixelBuffer: pixels), to: URL(fileURLWithPath: path), format: .BGRA8,
			colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!)
	}

	/// Small, for a list. May be a covered window's last picture, which will do there.
	static func thumbnail(of window: SCWindow) async throws -> CGImage {
		let config = SCStreamConfiguration()
		let scale = min(1, 240 / max(window.frame.width, 1))
		config.width = Int(window.frame.width * scale)
		config.height = Int(window.frame.height * scale)
		config.showsCursor = false
		config.ignoreShadowsSingleWindow = true
		return try await SCScreenshotManager.captureImage(
			contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
	}

	func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
		guard type == .screen, let pixels = sample.imageBuffer,
			let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
				as? [[SCStreamFrameInfo: Any]])?.first,
			let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete
		else { return }
		last = pixels
	}
}
