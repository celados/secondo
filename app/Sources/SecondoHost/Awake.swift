import AppKit
@preconcurrency import ScreenCaptureKit

/// Keeps a covered window drawing while someone works in it.
///
/// A few seconds after a window is covered, macOS stops asking for its frames,
/// and a web page in it stands still. A stream that looks at the window, however
/// small and slow, has it drawn at full rate again. Its frames go nowhere.
final class Awake: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
	private var stream: SCStream?
	/// The stream broke off, as when its display went away.
	private(set) var over = false

	init(_ windowId: CGWindowID) async throws {
		super.init()
		let config = SCStreamConfiguration()
		config.width = 16
		config.height = 16
		config.showsCursor = false
		config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
		let filter = try await Framing(of: windowId).filter().0
		let stream = SCStream(filter: filter, configuration: config, delegate: self)
		// Without somewhere to put them, ScreenCaptureKit logs every frame as an error.
		try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: nil)
		try await stream.startCapture()
		self.stream = stream
	}

	func stop() {
		over = true
		guard let stream else { return }
		self.stream = nil
		Task { try? await stream.stopCapture() }
	}

	func stream(_: SCStream, didStopWithError _: Error) { over = true }
	func stream(_: SCStream, didOutputSampleBuffer _: CMSampleBuffer, of _: SCStreamOutputType) {}
}
