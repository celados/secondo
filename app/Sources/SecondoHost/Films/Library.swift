import AVFoundation
import AppKit

/// Where films are kept, as `src/wire.ts` says.
enum Recordings {
	static let folder =
		ProcessInfo.processInfo.environment["SECONDO_HOME"].map { URL(filePath: $0).appending(path: "captures") }
		?? FileManager.default.homeDirectoryForCurrentUser.appending(path: "Movies/Secondo")
}

/// The person's recordings, newest first. The folder is the truth: what they move
/// or delete in Finder is gone here too.
@MainActor @Observable final class Library {
	private(set) var films: [Film] = []
	/// Read once; before that, an empty list says nothing.
	private(set) var read = false
	private(set) var pictures: [Film.ID: CGImage] = [:]
	var chosen: Film.ID?
	/// Until the folder is read, the first.
	var film: Film? { films.first { $0.id == chosen } ?? films.first }
	var bytes: Int { films.reduce(0) { $0 + $1.bytes } }

	@ObservationIgnored let folder: URL
	/// The one being filmed or written now.
	@ObservationIgnored var busy: () -> Set<String> = { [] }
	@ObservationIgnored private var watching: DispatchSourceFileSystemObject?
	@ObservationIgnored private var reading: Task<Void, Never>?

	init(folder: URL = Recordings.folder) { self.folder = folder }

	/// One moment of it, for a picture.
	init(_ films: [Film], pictures: [Film.ID: CGImage] = [:], chosen: Film.ID? = nil) {
		folder = Recordings.folder
		(self.films, self.pictures, self.chosen, read) = (films, pictures, chosen, true)
	}

	/// While its window is open.
	func watch() {
		refresh()
		guard watching == nil else { return }
		try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
		let descriptor = open(folder.path, O_EVTONLY)
		guard descriptor >= 0 else { return }
		let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: .write, queue: .main)
		source.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.refresh() } }
		source.setCancelHandler { close(descriptor) }
		source.resume()
		watching = source
	}

	func rest() {
		watching?.cancel()
		watching = nil
	}

	func refresh() {
		reading?.cancel()
		reading = Task {
			let found = await Self.films(in: folder, busy: busy())
			guard !Task.isCancelled else { return }
			take(found)
			// Nobody looks at them while the window is closed.
			for film in films where watching != nil && pictures[film.id] == nil && film.seconds != nil {
				let picture = await Self.picture(of: film)
				guard !Task.isCancelled else { return }
				pictures[film.id] = picture
			}
		}
	}

	/// One may have been begun while the folder was read.
	func take(_ found: [Film]) {
		let found = found.filter { !busy().contains($0.id) }
		let before = films.firstIndex { $0.id == chosen }
		if films != found { films = found }
		choose(near: before)
		let ids = Set(found.map(\.id))
		if pictures.keys.contains(where: { !ids.contains($0) }) { pictures = pictures.filter { ids.contains($0.key) } }
		read = true
	}

	/// What was chosen stays so as others come and go. Gone itself, the next one down
	/// is, as in any list.
	private func choose(near index: Int?) {
		guard !films.contains(where: { $0.id == chosen }) else { return }
		chosen = films.isEmpty ? nil : films[min(index ?? 0, films.count - 1)].id
	}

	nonisolated static func films(in folder: URL, busy: Set<String>) async -> [Film] {
		let folders = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
		var films: [Film] = []
		for folder in folders {
			if let film = await Film.read(folder, busy: busy, length: length) { films.append(film) }
		}
		return films.sorted { $0.startedAt > $1.startedAt }
	}

	nonisolated static func length(of video: URL) async -> Double? {
		guard let length = try? await AVURLAsset(url: video).load(.duration).seconds, length.isFinite, length > 0 else { return nil }
		return length
	}

	/// Not the very first frame: a page may still have been blank.
	nonisolated static func picture(of film: Film) async -> CGImage? {
		let maker = AVAssetImageGenerator(asset: AVURLAsset(url: film.video))
		maker.maximumSize = CGSize(width: 480, height: 480)
		return try? await maker.image(at: CMTime(seconds: min(1, (film.seconds ?? 0) / 2), preferredTimescale: 600)).image
	}

	/// To the Trash, from where it can come back.
	func discard(_ film: Film) {
		do { try FileManager.default.trashItem(at: film.folder, resultingItemURL: nil) } catch {
			NSAlert(error: error).runModal()
			return
		}
		take(films.filter { $0.id != film.id })
	}
}
