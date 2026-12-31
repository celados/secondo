import CoreVideo
import Foundation
import Testing

@testable import SecondoHost

private func film(slots: [Int], of total: Int) async throws -> JSON {
	let url = FileManager.default.temporaryDirectory.appending(path: "secondo-\(UUID().uuidString).mp4")
	defer { try? FileManager.default.removeItem(at: url) }
	let writer = try VideoWriter(url: url, width: 320, height: 240, fps: 60)
	var buffer: CVPixelBuffer?
	CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_32BGRA, nil, &buffer)
	for slot in slots { writer.put(buffer!, slot: slot) }
	try await writer.finish(slots: total)
	#expect(writer.written == slots.count)
	return try await VideoCheck.facts(of: url, fps: 60)
}

@Test func aWholeFileReadsBackConstantRate() async throws {
	let facts = try await film(slots: Array(0..<45), of: 45)
	#expect(facts["frames"] as? Int == 45)
	#expect(facts["width"] as? Int == 320)
	#expect((facts["maxDriftMs"] as! Double) < 0.5)
}

@Test func aHoleInTheFileShows() async throws {
	let facts = try await film(slots: Array(0..<20) + Array(22..<45), of: 45)
	#expect(facts["frames"] as? Int == 43)
	#expect((facts["maxDriftMs"] as! Double) > 30)
}
