import AVFoundation

/// A constant-frame-rate H.264 file. Slots go in order; one the encoder has no
/// room for in time is a hole, counted, never hidden.
final class VideoWriter {
	private let writer: AVAssetWriter
	private let input: AVAssetWriterInput
	private let adaptor: AVAssetWriterInputPixelBufferAdaptor
	private let fps: Int
	private(set) var written = 0
	private(set) var missed = 0

	init(url: URL, width: Int, height: Int, fps: Int) throws {
		self.fps = fps
		writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
		input = AVAssetWriterInput(
			mediaType: .video,
			outputSettings: [
				AVVideoCodecKey: AVVideoCodecType.h264,
				AVVideoWidthKey: width,
				AVVideoHeightKey: height,
				AVVideoColorPropertiesKey: [
					AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
					AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
					AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
				],
				AVVideoCompressionPropertiesKey: [
					AVVideoAverageBitRateKey: width * height * fps / 8,
					AVVideoExpectedSourceFrameRateKey: fps,
					AVVideoMaxKeyFrameIntervalKey: fps,
					AVVideoAllowFrameReorderingKey: false,
					AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
				],
			])
		input.expectsMediaDataInRealTime = true
		adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
		writer.add(input)
		guard writer.startWriting() else { throw failure("startWriting") }
		writer.startSession(atSourceTime: .zero)
	}

	private func failure(_ step: String) -> HostFailure {
		HostFailure("ENCODER", "\(step): \(writer.error.map { "\($0)" } ?? "unknown")")
	}

	func put(_ buffer: CVPixelBuffer, slot: Int) {
		// Waiting holds up the capture queue, whose own frames then merge into
		// the next slots; giving up leaves a hole in the file.
		var waited = 0
		while !input.isReadyForMoreMediaData && waited < 250 && writer.status == .writing {
			usleep(1000)
			waited += 1
		}
		let time = CMTime(value: CMTimeValue(slot), timescale: CMTimeScale(fps))
		if input.isReadyForMoreMediaData, adaptor.append(buffer, withPresentationTime: time) {
			written += 1
		} else {
			missed += 1
		}
	}

	var failed: Error? { writer.status == .failed ? failure("append") : nil }

	func finish(slots: Int) async throws {
		input.markAsFinished()
		// The last frame lasts its full slot, so duration is slots / fps.
		writer.endSession(atSourceTime: CMTime(value: CMTimeValue(slots), timescale: CMTimeScale(fps)))
		await writer.finishWriting()
		guard writer.status == .completed else { throw failure("finishWriting") }
	}
}
