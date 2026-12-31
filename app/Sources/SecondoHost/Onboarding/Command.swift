import Foundation

/// The CLI inside this app, for what it already knows how to do.
@MainActor enum Command {
	private static var cli: URL { Bundle.main.bundleURL.appending(path: "Contents/Resources/secondo") }

	/// Fetches the isolated browser. `progress` gets bytes received and expected;
	/// false when it failed, and the first use tries again.
	static func fetchBrowser(progress: @escaping @MainActor (Int, Int) -> Void) async -> Bool {
		let process = Process()
		let output = Pipe()
		process.executableURL = cli
		process.arguments = ["@browser"]
		process.standardOutput = output
		process.standardError = FileHandle.nullDevice
		do { try process.run() } catch { return false }
		do {
			for try await line in output.fileHandleForReading.bytes.lines {
				let numbers = line.split(separator: " ").compactMap { Int($0) }
				if numbers.count == 2 { progress(numbers[0], numbers[1]) }
			}
		} catch { return false }
		process.waitUntilExit()
		return process.terminationStatus == 0
	}

	/// What `secondo status` says, for the one place that knows which providers are here.
	static func status() async -> String {
		let cli = cli
		return await Task.detached { read(cli, ["status"], atMost: 15) }.value
	}

	nonisolated private static func read(_ program: URL, _ arguments: [String], atMost seconds: Double) -> String {
		let process = Process()
		let output = Pipe()
		process.executableURL = program
		process.arguments = arguments
		process.standardInput = FileHandle.nullDevice
		process.standardOutput = output
		process.standardError = FileHandle.nullDevice
		guard (try? process.run()) != nil else { return "" }
		// What waits for something must not leave this waiting.
		DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { if process.isRunning { process.terminate() } }
		return String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
	}

	/// How an agent's shell calls it: by name where that finds ours, else by path.
	static func name() async -> String {
		let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
		let link = FileManager.default.homeDirectoryForCurrentUser.appending(path: ".local/bin/secondo").path
		let found = await Task.detached { read(URL(filePath: shell), ["-lic", "command -v secondo"], atMost: 5) }.value
		return found.split(separator: "\n").last.map(String.init) == link ? "secondo" : "~/.local/bin/secondo"
	}
}
