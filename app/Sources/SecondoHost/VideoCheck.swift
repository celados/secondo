import AVFoundation

/// What a finished video file really holds, read back from the file: the
/// encoder's own count is not proof.
enum VideoCheck {
	static func facts(of url: URL, fps: Int) async throws -> JSON {
		let asset = AVURLAsset(url: url)
		guard let track = try await asset.loadTracks(withMediaType: .video).first else {
			throw HostFailure("ENCODER", "the finished file has no video")
		}
		let size = try await track.load(.naturalSize)
		let reader = try AVAssetReader(asset: asset)
		// Compressed samples: every frame's own time, without decoding.
		let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
		reader.add(output)
		guard reader.startReading() else {
			throw HostFailure("ENCODER", "cannot read the finished file: \(reader.error.map { "\($0)" } ?? "")")
		}
		var frames = 0
		var drift = 0.0
		while let sample = output.copyNextSampleBuffer() {
			for index in 0..<CMSampleBufferGetNumSamples(sample) {
				var timing = CMSampleTimingInfo()
				CMSampleBufferGetSampleTimingInfo(sample, at: index, timingInfoOut: &timing)
				let expected = Double(frames) * 1000 / Double(fps)
				drift = max(drift, abs(timing.presentationTimeStamp.seconds * 1000 - expected))
				frames += 1
			}
		}
		guard reader.status == .completed else {
			throw HostFailure("ENCODER", "the finished file ends early: \(reader.error.map { "\($0)" } ?? "")")
		}
		return [
			"width": Int(size.width), "height": Int(size.height), "fps": fps, "frames": frames, "maxDriftMs": drift,
		]
	}
}
