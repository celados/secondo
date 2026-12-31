import AppKit
import ScreenCaptureKit

/// Everything a lease can ask of this app, and what is undone when it ends.
@MainActor public final class Host: LeaseHandler {
	private let version: String
	private let home: URL
	private let displays = Displays()
	private let ui: HostUI
	private var driver: DriverProcess?
	private var driverLeases: [ObjectIdentifier: Lease] = [:]
	/// Leases with a window open; a restart would take their input and display away.
	/// A driver alone holds nothing: the next window starts it again.
	private var sessions: [ObjectIdentifier: Lease] = [:]
	/// Sessions that heard they are to end, and are at it.
	private var stopping: Set<ObjectIdentifier> = []
	private let desk = Desk()
	private var bar: HandoverBar?
	private var glances: GlanceDesk?
	private var watch: Timer?
	/// The window a person has now.
	private var handover: (lease: ObjectIdentifier, window: Handover)?
	/// One taking over after the other.
	private var takeover: Task<Void, Never>?
	private var recording: (lease: Lease, recorder: Recorder)?
	private var awake: [CGWindowID: (lease: ObjectIdentifier, stream: Awake)] = [:]
	/// Set while a recorder is being set up, so a second start cannot slip in.
	private var starting = false
	private var asking = false
	/// Films being written to their end.
	private var finishing = 0
	/// Films from before their file is made until it is said how they ended.
	private var writing: Set<Film.ID> = []
	private var quitting = false
	private var looking = false
	/// Runs whenever the last use of this app ends.
	public var onIdle: () -> Void = {}
	/// Nothing would be interrupted by a restart.
	public var idle: Bool { recording == nil && !starting && finishing == 0 && sessions.isEmpty }

	public init(version: String, home: URL, ui: HostUI) {
		self.version = version
		self.home = home
		self.ui = ui
		ui.idle = { [weak self] in self?.idle ?? true }
	}

	/// Puts the icon in the menu bar. What it shows follows from what the leases ask.
	public func appear() {
		ui.menuBar(
			desk,
			DeskActions(
				look: { [weak self] in self?.glances?.pin($0) }, take: { [weak self] in self?.take($0) }, giveBack: { [weak self] in self?.giveBack($0) },
				stopFilming: { [weak self] in self?.stopFilming($0) }, end: { [weak self] in self?.end($0) },
				fix: { [weak self] in self?.ui.showOnboarding() }, recordings: { [weak self] in self?.ui.showFilms() },
				settings: { [weak self] in self.map { $0.ui.showSettings($0.desk, version: $0.version) } },
				quit: { [weak self] in self?.quit() }),
			photograph: { [weak self] in await self?.photograph() })
		glances = GlanceDesk(
			desk: desk, settings: ui.settings, outOfSight: { [weak self] in self?.displays.outOfSight($0) ?? false },
			icon: { [weak self] in self?.ui.icon }, take: { [weak self] in self?.take($0) },
			stopFilming: { [weak self] in self?.stopFilming($0) })
		ui.recordings { [weak self] in self?.writing ?? [] }
		bar = HandoverBar(desk: desk) { [weak self] in
			guard let self, let session = desk.sessions.first(where: { $0.control == .user }) else { return }
			giveBack(session.id)
		}
		if ui.wasSetUp { desk.missing = Permissions.own().missing }
		let watch = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
			MainActor.assumeIsolated { self?.look() }
		}
		watch.tolerance = 0.2
		RunLoop.main.add(watch, forMode: .common)
		self.watch = watch
	}

	public func handle(_ request: Request, lease: Lease) async throws -> JSON {
		// `ended` may already have run; what starts now would have no owner.
		if lease.gone { throw HostFailure("LEASE_GONE", "the connection is closed") }
		switch request.op {
		case "hello":
			return [
				"version": version, "pid": Int(getpid()), "permissions": Permissions.own().json,
				"recording": recording != nil,
				// For who checks a build on a real screen: nothing else says where it is.
				"icon": ui.icon.map { icon in icon.offsetBy(dx: 0, dy: NSScreen.screens[0].frame.height - icon.minY - icon.maxY).json } ?? [],
			]
		case "permissions":
			var answer = await Permissions.fresh().json
			answer["captures"] = await Permissions.captures()
			return answer
		case "rehearse":
			// The setup's proof, for whoever checks a build on a real screen.
			let (film, tookFront) = try await Rehearsal.run()
			return ["film": film.path, "tookFront": tookFront]
		case "session.begin":
			if quitting { throw HostFailure("APP_QUITTING", "The user is quitting Secondo. Ask them before going on.") }
			sessions[ObjectIdentifier(lease)] = lease
			return [:]
		case "session.report":
			try report(request, lease)
			return [:]
		case "session.pointer":
			glances?.point(
				ObjectIdentifier(lease), CGPoint(x: try request.number("x"), y: try request.number("y")))
			return [:]
		case "control.show":
			try await show(CGWindowID(try request.number("windowId")), for: lease)
			return [:]
		case "control.restore":
			guard let handover, handover.lease == ObjectIdentifier(lease) else { return ["exact": false] }
			self.handover = nil
			return ["exact": await handover.window.restore()]
		case "session.stopping":
			stopping.insert(ObjectIdentifier(lease))
			return [:]
		case "session.end":
			forget(ObjectIdentifier(lease))
			settle()
			return [:]
		case "display.main":
			return displays.main()
		case "display.acquire":
			let display = try await displays.acquire(for: ObjectIdentifier(lease), notice: ui.notice)
			// It ended meanwhile, and nobody else will let go of it.
			if lease.gone { displays.release(ObjectIdentifier(lease)) }
			return display
		case "windows":
			return ["windows": Windows.of(pid: pid_t(try request.number("pid"))).map(\.json)]
		case "window.awake":
			try requirePermissions()
			let id = CGWindowID(try request.number("windowId"))
			if let held = awake[id], !held.stream.over { return [:] }
			let stream = try await Awake(id)
			// Another request for it, or the lease's end, may have come in between.
			if lease.gone || awake[id]?.stream.over == false {
				stream.stop()
			} else {
				awake[id] = (ObjectIdentifier(lease), stream)
			}
			return [:]
		case "window.rest":
			awake.removeValue(forKey: CGWindowID(try request.number("windowId")))?.stream.stop()
			return [:]
		case "window.picture":
			try requirePermissions()
			try await Still.write(
				CGWindowID(try request.number("windowId")), to: try request.string("path"),
				maxSide: Int(try request.number("maxSide")))
			return [:]
		case "driver.start":
			return try await startDriver(lease)
		case "capture.start":
			return try await startCapture(request, lease)
		case "capture.pause":
			let paused = try mine(lease).pause()
			desk.change(ObjectIdentifier(lease)) { $0.film = $0.film.paused(at: .now) }
			return paused
		case "capture.resume":
			let resumed = try mine(lease).resume()
			desk.change(ObjectIdentifier(lease)) { $0.film = $0.film.resumed(at: .now) }
			return resumed
		case "capture.stop":
			let recorder = try mine(lease)
			endCapture()
			return try await finish(recorder)
		default:
			throw HostFailure("UNKNOWN_OP", "Secondo.app \(version) has no `\(request.op)`")
		}
	}

	public func ended(_ lease: Lease) async {
		// First: finishing a film takes a while, and nobody works there any more.
		forget(ObjectIdentifier(lease))
		if let recording, recording.lease === lease {
			endCapture()
			_ = try? await finish(recording.recorder)
		}
		displays.release(ObjectIdentifier(lease))
		for (id, held) in awake where held.lease == ObjectIdentifier(lease) {
			held.stream.stop()
			awake[id] = nil
		}
		driverLeases[ObjectIdentifier(lease)] = nil
		if driverLeases.isEmpty {
			driver?.stop()
			driver = nil
		}
		settle()
	}

	/// Not at once: what just ended still has its answer to send, and an idle app
	/// may restart itself.
	private func settle() {
		Task { [weak self] in
			try? await Task.sleep(for: .seconds(2))
			if let self, idle { onIdle() }
		}
	}

	// MARK: sessions

	private func report(_ request: Request, _ lease: Lease) throws {
		let window = CGWindowID(try request.number("windowId"))
		let doing = (request.args["doing"] as? JSON).map {
			Doing(verb: $0["verb"] as? String ?? "", name: $0["name"] as? String)
		}
		let id = ObjectIdentifier(lease)
		let known = desk.sessions.first { $0.id == id }
		desk.report(
			Desk.Session(
				id: id, name: try request.string("name"),
				agent: (request.args["agent"] as? String).flatMap(Agent.init), thread: request.args["thread"] as? String,
				window: window,
				app: known?.window == window ? known!.app : Windows.one(window)?.app ?? known?.app ?? "",
				doing: doing,
				control: (request.args["control"] as? String).flatMap { ["taking": .taking, "user": .user][$0] } ?? .agent))
	}

	private func forget(_ id: ObjectIdentifier) {
		sessions[id] = nil
		stopping.remove(id)
		if handover?.lease == id { handover = nil }
		desk.remove(id)
	}

	/// The session breaks off what runs, then asks for its window to be shown.
	private func take(_ id: ObjectIdentifier) {
		desk.refused = nil
		let before = takeover
		takeover = Task {
			await before?.value
			// One at a time; the other goes back first.
			for other in desk.sessions where other.id != id && other.control != .agent {
				giveBack(other.id)
				guard await desk.within(10, { $0.control(of: other.id) == .agent }) else { return refuse(id) }
			}
			guard let lease = sessions[id], desk.control(of: id) == .agent else { return }
			lease.emit("control.takeRequested", ["before": hostMs() + 3000])
			// A script that never yields does not hear it.
			guard await desk.within(3, { $0.control(of: id) != .agent }) else { return refuse(id) }
			_ = await desk.within(20) { $0.control(of: id) != .taking }
		}
	}

	private func refuse(_ id: ObjectIdentifier) { desk.refused = desk.sessions.first { $0.id == id } }

	private func giveBack(_ id: ObjectIdentifier) {
		desk.change(id) { if $0.control == .user { $0.control = .returning } }
		sessions[id]?.emit("control.returnRequested")
	}

	private func show(_ window: CGWindowID, for lease: Lease) async throws {
		let id = ObjectIdentifier(lease)
		do {
			let shown = try Handover(window)
			handover = (id, shown)
			let away = Windows.one(window).map { displays.outOfSight(CGPoint(x: $0.frame.midX, y: $0.frame.midY)) }
			do {
				try await shown.show(on: away == true ? NSScreen.pointed?.free : nil)
			} catch {
				await shown.restore()
				throw error
			}
		} catch {
			handover = nil
			refuse(id)
			throw error
		}
	}

	/// Once a second: windows a person has closed, and permissions they gave or took back.
	private func look() {
		if desk.missing.isEmpty, ui.wasSetUp { desk.missing = Permissions.own().missing }
		lookForWindows()
		if Permissions.own().screen { glances?.look() }
		if !desk.missing.isEmpty { lookForPermissions() }
	}

	/// Not on the main thread: an app that hangs is slow to say what windows it has.
	private func lookForWindows() {
		var windows = desk.sessions.map { ($0.window, sessions[$0.id]) }
		// It may not be the one worked in.
		if let recording { windows.append((recording.recorder.windowId, recording.lease)) }
		guard !looking, !windows.isEmpty else { return }
		looking = true
		Task {
			for (window, lease) in windows where await Task.detached(operation: { Windows.closed(window) }).value {
				lease?.emit("window.closed", ["windowId": Int(window)])
			}
			looking = false
		}
	}

	private func stopFilming(_ id: ObjectIdentifier) {
		guard let recording, ObjectIdentifier(recording.lease) == id else { return }
		recording.lease.emit("capture.stopRequested")
		// A script that never yields hears nothing; filming ends all the same.
		Task {
			try? await Task.sleep(for: .seconds(5))
			guard let now = self.recording, now.recorder === recording.recorder else { return }
			endCapture()
			_ = try? await finish(now.recorder)
			// In the session's place, which writes over it if it ever gets to.
			try? Data(#"{"state":"failed","code":"STOPPED_BY_USER"}"#.utf8).write(to: now.recorder.folder.appending(path: Film.result), options: .withoutOverwriting)
			now.lease.emit(
				"capture.failed",
				[
					"code": "STOPPED_BY_USER", "hostMs": hostMs(),
					"message": "The user stopped the recording while the script did not respond. The video is there, its events are not",
				])
		}
	}

	/// The session closes its windows and finishes its film itself. One that does not
	/// answer, or never gets done, is ended from here.
	private func end(_ id: ObjectIdentifier) {
		guard let lease = sessions[id] else { return }
		desk.change(id) { $0.ending = true }
		lease.emit("session.stopRequested")
		Task { [weak self] in
			try? await Task.sleep(for: .seconds(5))
			if self?.stopping.contains(id) == true { try? await Task.sleep(for: .seconds(20)) }
			guard self?.sessions[id] != nil, !lease.gone, let pid = lease.pid else { return }
			// `src/driver/sessions.ts` knows the person by this signal.
			kill(pid, SIGUSR2)
		}
	}

	private func quit() {
		guard sessions.isEmpty || ui.confirmsQuit(desk.sessions) else { return }
		quitting = true
		for id in sessions.keys { end(id) }
		Task {
			let deadline = ContinuousClock.now + .seconds(30)
			while !idle, ContinuousClock.now < deadline { try? await Task.sleep(for: .milliseconds(100)) }
			NSApp.terminate(nil)
		}
	}

	private func photograph() async {
		if ui.wasSetUp { lookForPermissions() }
		guard !desk.sessions.isEmpty, Permissions.own().screen,
			let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
		else { return }
		for session in desk.sessions {
			guard let window = content.windows.first(where: { $0.windowID == session.window }),
				let picture = try? await Still.thumbnail(of: window)
			else { continue }
			if desk.sessions.contains(where: { $0.id == session.id }) { desk.pictures[session.id] = picture }
		}
	}

	// MARK: permissions

	/// Never opens a window over what the person is doing: the icon says it.
	private func requirePermissions() throws {
		let missing = Permissions.own().missing
		desk.missing = missing
		guard missing.isEmpty else {
			throw HostFailure(
				"PERMISSION_MISSING",
				"Secondo has no permission for \(missing.map(\.english).joined(separator: " and ")). Ask the user to click the orange Secondo icon in the menu bar and choose “Turn on”; then run this again.")
		}
	}

	private func lookForPermissions() {
		guard !asking else { return }
		asking = true
		Task {
			let now = await Permissions.fresh()
			if !now.complete {
				desk.missing = now.missing
			} else if Permissions.own().complete {
				desk.missing = []
			} else if idle, !ui.settingUp, !Relaunch.done {
				// Given, but only a new process gets it.
				Relaunch.now(quietly: true)
			}
			try? await Task.sleep(for: .seconds(2))
			asking = false
		}
	}

	private func startDriver(_ lease: Lease) async throws -> JSON {
		try requirePermissions()
		driverLeases[ObjectIdentifier(lease)] = lease
		if driver == nil {
			let executable = Bundle.main.bundleURL.appending(path: "Contents/Helpers/cua-driver")
			let started = try DriverProcess(
				executable: executable, socket: home.appending(path: "driver.sock").path,
				bundleId: Bundle.main.bundleIdentifier ?? "", log: home.appending(path: "driver.log")
			) { [weak self] status in
				Task { @MainActor in self?.driverExited(status) }
			}
			driver = started
		}
		guard let driver else { throw HostFailure("DRIVER_EXITED", "cua-driver is gone") }
		try await driver.ready()
		return ["socket": driver.socket]
	}

	private func driverExited(_ status: Int32) {
		guard driver != nil else { return }
		driver = nil
		for lease in driverLeases.values { lease.emit("driver.exited", ["status": Int(status)]) }
		driverLeases = [:]
		settle()
	}

	private func mine(_ lease: Lease) throws -> Recorder {
		guard let recording, recording.lease === lease else {
			throw HostFailure("NOT_RECORDING", "this connection has no recording")
		}
		return recording.recorder
	}

	private func startCapture(_ request: Request, _ lease: Lease) async throws -> JSON {
		try requirePermissions()
		guard recording == nil, !starting else {
			throw HostFailure("CAPTURE_BUSY", "this Mac is already recording")
		}
		starting = true
		defer {
			starting = false
			settle()
		}
		let path = try request.string("path")
		let film = URL(filePath: path).deletingLastPathComponent().lastPathComponent
		writing.insert(film)
		defer { if recording == nil { writing.remove(film) } }
		let recorder = try Recorder(
			windowId: CGWindowID(try request.number("windowId")), path: path,
			fps: Int((try? request.number("fps")) ?? 60),
			emit: { event, fields in lease.emit(event, fields) },
			failed: { [weak self] recorder, failure in
				Task { @MainActor in self?.captureFailed(recorder, failure) }
			})
		let started = try await recorder.start()
		guard !lease.gone, !recorder.over else {
			recorder.abandon()
			throw HostFailure("STREAM_STOPPED", "filming broke off as it began")
		}
		recording = (lease, recorder)
		land(recorder, lease)
		desk.change(ObjectIdentifier(lease)) { $0.film = .filming(since: .now, before: 0) }
		return started.json
	}

	/// Shows the film once its session has written how it ended, or is gone, or takes
	/// longer over it than any film needs.
	private func land(_ recorder: Recorder, _ lease: Lease) {
		let id = recorder.folder.lastPathComponent
		Task {
			let told = recorder.folder.appending(path: Film.result).path
			var ended: ContinuousClock.Instant?
			while !FileManager.default.fileExists(atPath: told) {
				if recording?.recorder !== recorder, finishing == 0 {
					let since = ended ?? .now
					ended = since
					if lease.gone || since.duration(to: .now) > .seconds(60) { break }
				}
				try? await Task.sleep(for: .milliseconds(250))
			}
			writing.remove(id)
			await ui.landed(id)
		}
	}

	/// Told only once the next recording can start.
	private func captureFailed(_ recorder: Recorder, _ failure: HostFailure) {
		// One that failed as it started has said so in its answer.
		guard let recording, recording.recorder === recorder else { return }
		endCapture()
		recording.lease.emit(
			"capture.failed", ["code": failure.code, "message": failure.message, "hostMs": hostMs()])
	}

	private func finish(_ recorder: Recorder) async throws -> JSON {
		finishing += 1
		defer {
			finishing -= 1
			settle()
		}
		return try await recorder.stop()
	}

	private func endCapture() {
		if let recording { desk.change(ObjectIdentifier(recording.lease)) { $0.film = .none } }
		recording = nil
		settle()
	}
}
