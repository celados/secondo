import Foundation

/// A recording as its folder tells it. `src/capture` writes the files; here they
/// are only read.
struct Film: Identifiable, Equatable, Sendable {
	enum State: Equatable, Sendable {
		case ready
		/// It broke off; what was filmed up to there may still play.
		case broken(Reason)
	}
	/// Why, by the codes of the recorder.
	enum Reason: Equatable, Sendable {
		case windowClosed, displayGone, appGone, sessionGone, stopped, tooSlow, encoder, noVideo, unknown

		init(code: String?) {
			self =
				switch code {
				case "WINDOW_CLOSED", "WINDOW_NOT_FOUND": .windowClosed
				case "STREAM_STOPPED", "DISPLAY_GONE", "WINDOW_OFF_SCREEN": .displayGone
				case "APP_GONE": .appGone
				case "STOPPED_BY_USER": .stopped
				case "FRAMES_LOST": .tooSlow
				case "ENCODER": .encoder
				default: .unknown
				}
		}

		var text: String {
			switch self {
			case .windowClosed: t("The window closed", "窗口关掉了")
			case .displayGone: t("The display went away", "显示器断开了")
			case .appGone: t("Secondo quit", "Secondo 退出了")
			case .sessionGone: t("The agent’s session ended", "Agent 的会话断了")
			case .stopped: t("You stopped it", "你停止了录制")
			case .tooSlow: t("This Mac could not keep up", "这台 Mac 来不及编码")
			case .encoder: t("The video could not be written", "视频没能写完")
			case .noVideo: t("The video is no longer there", "视频文件不在了")
			case .unknown: t("Recording broke off", "录制中断")
			}
		}
	}

	/// Written last, by the session.
	static let result = "secondo.json"

	let id: String
	let folder: URL
	let title: String
	let agent: Agent?
	let startedAt: Date
	/// Nothing if no part of it plays.
	let seconds: Double?
	let bytes: Int
	let state: State

	var video: URL { folder.appending(path: "viewport.mp4") }
	var broken: Reason? { if case .broken(let reason) = state { reason } else { nil } }

	private struct Origin: Decodable {
		var session: String?
		var agent: String?
		var label: String?
	}
	private struct Result: Decodable {
		var state: String?
		var code: String?
	}
	private struct Manifest: Decodable {
		struct Video: Decodable { var durationMs: Double }
		var label: String?
		var startedAt: String
		var video: Video
	}

	/// Nothing while it is still being filmed or written: `busy` says so.
	static func read(_ folder: URL, busy: Set<String> = [], length: (URL) async -> Double?) async -> Film? {
		let id = folder.lastPathComponent
		let files = FileManager.default
		guard id.hasPrefix("cap_"), !busy.contains(id),
			let names = try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey, .creationDateKey]),
			!names.isEmpty
		else { return nil }
		func json<T: Decodable>(_ name: String, _: T.Type) -> T? {
			(try? Data(contentsOf: folder.appending(path: name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
		}
		let origin = json("origin.json", Origin.self)
		let result = json(Film.result, Result.self)
		let manifest = json("manifest.json", Manifest.self)
		let video = folder.appending(path: "viewport.mp4")
		let made = (try? folder.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .distantPast
		let bytes = names.reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0) }
		let there = files.fileExists(atPath: video.path)
		let seconds: Double?
		if !there { seconds = nil } else if let manifest { seconds = manifest.video.durationMs / 1000 } else { seconds = await length(video) }
		return Film(
			id: id, folder: folder, title: origin?.label ?? manifest?.label ?? origin?.session ?? t("Untitled", "未命名"),
			agent: origin?.agent.flatMap(Agent.init),
			startedAt: manifest.flatMap { try? Date($0.startedAt, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) } ?? made,
			seconds: seconds, bytes: bytes,
			state: manifest != nil ? there ? .ready : .broken(.noVideo) : .broken(result == nil ? .sessionGone : Reason(code: result?.code)))
	}
}

/// What happened in a film and when, for its time line.
struct Moments: Equatable, Sendable {
	struct Click: Equatable, Sendable {
		let at: Double
		/// By fractions of the picture.
		let x: Double
		let y: Double
	}
	struct Mark: Equatable, Sendable {
		let at: Double
		let name: String
	}
	var clicks: [Click] = []
	var marks: [Mark] = []

	private struct Line: Decodable {
		struct Size: Decodable { var width: Double; var height: Double }
		struct Box: Decodable { var x: Double; var y: Double; var width: Double; var height: Double }
		struct Surface: Decodable { var contentRect: Box }
		struct Event: Decodable { var action: String; var x: Double?; var y: Double? }
		struct Message: Decodable { var type: String; var events: [Event]? }
		var kind: String
		var t: Double
		var type: String?
		var name: String?
		var videoGeometry: Size?
		var surface: Surface?
		var message: Message?
		var itemTimes: [Double]?
	}

	/// Tolerant: a line it does not know says nothing.
	init(events text: String) {
		var picture = Line.Size(width: 1, height: 1)
		var box = Line.Box(x: 0, y: 0, width: 1, height: 1)
		let decoder = JSONDecoder()
		for raw in text.split(separator: "\n") {
			// Mostly motion, which is of no use here and slow to read.
			guard !raw.contains("\"pointer_motion"), let line = try? decoder.decode(Line.self, from: Data(raw.utf8)) else { continue }
			if let size = line.videoGeometry { picture = size }
			if let surface = line.surface { box = surface.contentRect }
			if line.kind == "director", line.type == "mark", let name = line.name { marks.append(Mark(at: line.t / 1000, name: name)) }
			guard line.message?.type == "pointer_event", let events = line.message?.events else { continue }
			for (index, event) in events.enumerated() where event.action == "down" {
				guard let x = event.x, let y = event.y else { continue }
				let at = line.itemTimes.flatMap { $0.indices.contains(index) ? $0[index] : nil } ?? line.t
				clicks.append(
					Click(at: at / 1000, x: (box.x + x * box.width) / picture.width, y: (box.y + y * box.height) / picture.height))
			}
		}
	}

	init(clicks: [Click] = [], marks: [Mark] = []) { (self.clicks, self.marks) = (clicks, marks) }

	static func read(_ film: Film) -> Moments {
		(try? String(contentsOf: film.folder.appending(path: "events.jsonl"), encoding: .utf8)).map(Moments.init(events:)) ?? Moments()
	}
}
