import CoreMedia

/// Milliseconds on the host clock: `mach_absolute_time`, which ScreenCaptureKit
/// frames, `CGEvent` timestamps and cua-driver's `sent_at_us` share.
public func hostMs() -> Double { CMClockGetTime(CMClockGetHostTimeClock()).seconds * 1000 }

public struct HostFailure: Error, CustomStringConvertible {
	public let code: String
	public let message: String
	public init(_ code: String, _ message: String) {
		self.code = code
		self.message = message
	}
	public var description: String { "\(code): \(message)" }
}
