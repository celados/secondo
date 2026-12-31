import Foundation
import os

/// One client's connection, and the owner of what it started.
public final class Lease: @unchecked Sendable {
	private let fd: Int32
	private let writes = DispatchQueue(label: "secondo.lease.write")
	private var open = true
	/// Not on `writes`: a client that does not read must not hold up who asks.
	private let hungUp = OSAllocatedUnfairLock(initialState: false)

	init(fd: Int32) { self.fd = fd }

	/// The process at the other end.
	var pid: pid_t? {
		var pid: pid_t = 0
		var size = socklen_t(MemoryLayout<pid_t>.size)
		return getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0 && pid > 0 ? pid : nil
	}

	/// The client is no longer there, whether or not `ended` has run yet.
	var gone: Bool { hungUp.withLock { $0 } }

	func hangUp() { hungUp.withLock { $0 = true } }

	func send(_ value: JSON) {
		let line = encodeLine(value)
		writes.async { [self] in
			guard open else { return }
			line.withUnsafeBytes { bytes in
				var offset = 0
				while offset < bytes.count {
					let written = write(fd, bytes.baseAddress! + offset, bytes.count - offset)
					if written < 0 && errno == EINTR { continue }
					if written <= 0 { return }
					offset += written
				}
			}
		}
	}

	public func emit(_ event: String, _ fields: JSON = [:]) {
		send(fields.merging(["event": event]) { _, event in event })
	}

	func close() {
		writes.sync {
			guard open else { return }
			open = false
			Darwin.close(fd)
		}
	}
}

/// What a lease can ask for. `ended` runs once, when the connection is gone.
/// A lease's requests begin in the order it sent them; one that takes long does
/// not hold up the next.
@MainActor public protocol LeaseHandler: Sendable {
	func handle(_ request: Request, lease: Lease) async throws -> JSON
	func ended(_ lease: Lease) async
}

/// Listens on a socket only this user can open.
public final class Server: @unchecked Sendable {
	private let path: String
	private let handler: LeaseHandler
	private var listener: Int32 = -1

	public init(path: String, handler: LeaseHandler) {
		self.path = path
		self.handler = handler
	}

	/// False when another Secondo.app already answers on the socket.
	public func start() throws -> Bool {
		var address = sockaddr_un()
		address.sun_family = sa_family_t(AF_UNIX)
		let bytes = Array(path.utf8)
		guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else {
			throw HostFailure("SOCKET_PATH", "\(path) is too long for a socket")
		}
		withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
		let size = socklen_t(MemoryLayout<sockaddr_un>.size)
		func with<T>(_ call: (UnsafePointer<sockaddr>, socklen_t) -> T) -> T {
			withUnsafePointer(to: &address) {
				$0.withMemoryRebound(to: sockaddr.self, capacity: 1) { call($0, size) }
			}
		}

		let probe = socket(AF_UNIX, SOCK_STREAM, 0)
		let answered = with { connect(probe, $0, $1) } == 0
		close(probe)
		if answered { return false }
		unlink(path)

		listener = socket(AF_UNIX, SOCK_STREAM, 0)
		// The umask covers the moment between bind and chmod.
		let mask = umask(0o177)
		let bound = with { bind(listener, $0, $1) } == 0
		umask(mask)
		guard listener >= 0, bound, listen(listener, 16) == 0 else {
			throw HostFailure("SOCKET", "cannot listen on \(path): \(String(cString: strerror(errno)))")
		}
		Thread.detachNewThread { [self] in accept() }
		return true
	}

	private func accept() {
		while true {
			let fd = Darwin.accept(listener, nil, nil)
			if fd < 0 {
				if errno == EINTR || errno == ECONNABORTED { continue }
				return
			}
			var uid: uid_t = 0
			var gid: gid_t = 0
			var on: Int32 = 1
			setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
			guard getpeereid(fd, &uid, &gid) == 0, uid == getuid() else {
				close(fd)
				continue
			}
			Thread.detachNewThread { [self] in serve(fd) }
		}
	}

	private func serve(_ fd: Int32) {
		let lease = Lease(fd: fd)
		var buffer = LineBuffer()
		var chunk = [UInt8](repeating: 0, count: 64 * 1024)
		reading: while true {
			let count = read(fd, &chunk, chunk.count)
			if count < 0 && errno == EINTR { continue }
			guard count > 0, let lines = buffer.append(Data(chunk[0..<count])) else { break }
			for line in lines {
				guard let request = Request(line: line) else { break reading }
				Task { @MainActor [handler] in
					do {
						lease.send(["id": request.id, "ok": true, "result": try await handler.handle(request, lease: lease)])
					} catch {
						let failure = error as? HostFailure ?? HostFailure("FAILED", "\(error)")
						lease.send([
							"id": request.id, "ok": false,
							"error": ["code": failure.code, "message": failure.message],
						])
					}
				}
			}
		}
		lease.hangUp()
		Task { @MainActor [handler] in
			await handler.ended(lease)
			lease.close()
		}
	}
}
