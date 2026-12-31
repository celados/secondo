import Foundation

// secondod and Secondo.app speak JSON lines on `$SECONDO_HOME/app.sock`. The connection is
// a lease: whatever a client started ends when its connection does.
//   → {"id": 1, "op": "capture.start", "windowId": 42, …}
//   ← {"id": 1, "ok": true, "result": {…}} | {"id": 1, "ok": false, "error": {"code", "message"}}
//   ← {"event": "capture.geometry", …}     whenever it happens

public typealias JSON = [String: Any]

public struct Request {
	public let id: Int
	public let op: String
	public let args: JSON

	public init?(line: Data) {
		guard let object = try? JSONSerialization.jsonObject(with: line) as? JSON,
			let id = object["id"] as? Int, let op = object["op"] as? String
		else { return nil }
		self.id = id
		self.op = op
		self.args = object
	}

	public func number(_ key: String) throws -> Double {
		guard let value = args[key] as? Double, value.isFinite else {
			throw HostFailure("INVALID_REQUEST", "\(op) needs the number `\(key)`")
		}
		return value
	}

	public func string(_ key: String) throws -> String {
		guard let value = args[key] as? String, !value.isEmpty else {
			throw HostFailure("INVALID_REQUEST", "\(op) needs the string `\(key)`")
		}
		return value
	}
}

/// Splits a byte stream into lines; a line longer than `limit` is an error.
public struct LineBuffer {
	private var pending = Data()
	private let limit: Int
	public init(limit: Int = 1 << 20) { self.limit = limit }

	/// The complete lines so far, or nil when the peer broke the limit.
	public mutating func append(_ chunk: Data) -> [Data]? {
		pending.append(chunk)
		var lines: [Data] = []
		while let end = pending.firstIndex(of: 0x0A) {
			lines.append(pending.subdata(in: pending.startIndex..<end))
			pending = pending.subdata(in: pending.index(after: end)..<pending.endIndex)
		}
		return pending.count > limit ? nil : lines
	}
}

func encodeLine(_ value: JSON) -> Data {
	let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
	return data + Data([0x0A])
}
