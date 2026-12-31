import Foundation
import Testing

@testable import SecondoHost

@Test func pausedTimeTakesNoSlots() {
	var timeline = Timeline(fps: 60)
	#expect(timeline.slot(at: 1000) == nil)
	timeline.resume(at: 1000)
	#expect(timeline.slot(at: 1000) == 0)
	#expect(timeline.slot(at: 1500) == 30)
	for _ in 0..<30 { timeline.advance() }
	timeline.pause()
	#expect(timeline.slot(at: 1600) == nil)
	timeline.resume(at: 9000)
	#expect(timeline.slot(at: 9000) == 30)
	#expect(timeline.slot(at: 9100) == 36)
	#expect(timeline.segments == [.init(hostMs: 1000, slot: 0), .init(hostMs: 9000, slot: 30)])
	#expect(timeline.videoMs(slot: 30) == 500)
}

@Test func aFrameStampedBeforeItsSegmentStaysInIt() {
	var timeline = Timeline(fps: 60)
	timeline.resume(at: 1000)
	for _ in 0..<10 { timeline.advance() }
	timeline.pause()
	timeline.resume(at: 5000)
	#expect(timeline.slot(at: 4990) == 10)
}

@Test func linesSplitAcrossReads() {
	var buffer = LineBuffer(limit: 8)
	#expect(buffer.append(Data("ab".utf8)) == [])
	#expect(buffer.append(Data("c\nd\ne".utf8)) == [Data("abc".utf8), Data("d".utf8)])
	#expect(buffer.append(Data("123456789".utf8)) == nil)
}

@Test func requestsNeedAnIdAndAnOp() {
	#expect(Request(line: Data(#"{"id":1,"op":"hello"}"#.utf8))?.op == "hello")
	#expect(Request(line: Data(#"{"op":"hello"}"#.utf8)) == nil)
	#expect(Request(line: Data("[]".utf8)) == nil)
}

@Test func whatWasThereBeforeTheFilmWentOnIsKnown() {
	var timeline = Timeline(fps: 60)
	timeline.resume(at: 1000)
	#expect(!timeline.isBefore(1000) && timeline.isFresh(1010))
	timeline.advance()
	#expect(!timeline.isFresh(1020))
	timeline.pause()
	timeline.resume(at: 5000)
	#expect(timeline.isBefore(4985) && !timeline.isBefore(5001))
	// A window that has stood still for this long did show the older picture.
	#expect(timeline.isFresh(5050) && !timeline.isFresh(5200))
}
