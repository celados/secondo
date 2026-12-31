import Foundation

/// The bundled cua-driver, as a direct child so macOS answers its permission
/// checks with this app's grants.
final class DriverProcess: @unchecked Sendable {
	private let process = Process()
	/// cua-driver exits when this closes, so it cannot outlive the app.
	private let liveness = Pipe()
	let socket: String

	init(executable: URL, socket: String, bundleId: String, log: URL, exited: @escaping (Int32) -> Void) throws {
		self.socket = socket
		unlink(socket)
		process.executableURL = executable
		process.arguments = [
			"serve", "--embedded", "--parent-liveness-stdio", "--no-permissions-gate",
			"--socket", socket, "--pid-file", socket + ".pid", "--host-bundle-id", bundleId,
			"--permission-mode", "standard", "--no-overlay",
		]
		let own = ProcessInfo.processInfo.environment
		var environment = own.filter { ["HOME", "USER", "TMPDIR", "LANG", "PATH"].contains($0.key) }
		environment["CUA_DRIVER_EMBEDDED"] = "1"
		environment["CUA_DRIVER_EMBEDDED_HOST_PID"] = "\(getpid())"
		environment["CUA_DRIVER_RS_TELEMETRY_ENABLED"] = "0"
		// secondod ends its own driver sessions; the driver must not end them first.
		environment["CUA_DRIVER_RS_SESSION_IDLE_TTL_SECS"] = "86400"
		// secondod looks at the result itself; the report only delays the return.
		environment["CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS"] = "0"
		process.environment = environment
		process.standardInput = liveness
		if !FileManager.default.fileExists(atPath: log.path) {
			FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600])
		}
		let output = try FileHandle(forWritingTo: log)
		try output.seekToEnd()
		process.standardOutput = output
		process.standardError = output
		process.terminationHandler = { exited($0.terminationStatus) }
		try process.run()
	}

	/// Returns once the daemon accepts connections.
	func ready() async throws {
		for _ in 0..<200 {
			guard process.isRunning else {
				throw HostFailure("DRIVER_EXITED", "cua-driver exited with \(process.terminationStatus)")
			}
			if FileManager.default.fileExists(atPath: socket) { return }
			try await Task.sleep(for: .milliseconds(50))
		}
		throw HostFailure("DRIVER_TIMEOUT", "cua-driver did not start in 10 s")
	}

	func stop() {
		try? liveness.fileHandleForWriting.close()
		if process.isRunning { process.terminate() }
	}
}
