import AppKit
import CVirtualDisplay

/// The 2x display recordings are made on.
///
/// A Mac without a monitor has a 1x placeholder display, which disappears as
/// soon as any other display exists. There, one 2x display of the same size
/// takes its place on first use and stays until the app quits: switching back
/// and forth would flash the screen of whoever watches this Mac remotely, and
/// a second display would shrink it.
///
/// Next to monitors it is one more display, there while someone films on it.
/// macOS would put it between the person's own and push those aside, so it goes
/// where it touches them at one corner only: nothing moves, and the pointer
/// does not wander onto it.
@MainActor final class Displays {
	private var resident: UnsafeMutableRawPointer?
	private var extra: UnsafeMutableRawPointer?
	private var users: Set<ObjectIdentifier> = []
	/// Whoever asks while it comes up gets the same one.
	private var making: Task<CGDirectDisplayID, Error>?

	/// Whether the person has no screen that shows this place.
	func outOfSight(_ point: CGPoint) -> Bool {
		guard let extra else { return false }
		return CGDisplayBounds(secondo_display_id(extra)).contains(point)
	}

	private static func online() -> [CGDirectDisplayID] {
		var ids = [CGDirectDisplayID](repeating: 0, count: 16)
		var count: UInt32 = 0
		CGGetOnlineDisplayList(16, &ids, &count)
		return Array(ids.prefix(Int(count)))
	}

	/// macOS names its placeholder by four-character codes.
	private static func isPlaceholder(_ id: CGDirectDisplayID) -> Bool {
		CGDisplayVendorNumber(id) == 0x756E_6B6E /* unkn */ && CGDisplayModelNumber(id) == 0x7669_7274 /* virt */
	}

	/// The virtual display, made if need be, until `user` lets go of it.
	func acquire(for user: ObjectIdentifier, notice: @escaping (String) async -> Void) async throws -> JSON {
		users.insert(user)
		if let made = resident ?? extra { return json(secondo_display_id(made)) }
		let task = making ?? Task { try await make(notice: notice) }
		making = task
		defer { if making == task { making = nil } }
		return json(try await task.value)
	}

	/// Not at once: windows still closing on it would jump to the person's display.
	func release(_ user: ObjectIdentifier) {
		guard users.remove(user) != nil, users.isEmpty else { return }
		Task {
			try? await Task.sleep(for: .seconds(1))
			guard users.isEmpty, let extra else { return }
			self.extra = nil
			secondo_display_destroy(extra)
		}
	}

	private func make(notice: (String) async -> Void) async throws -> CGDirectDisplayID {
		let online = Self.online()
		guard let placeholder = online.first, online.allSatisfy(Self.isPlaceholder) else {
			return try await makeExtra(beside: online)
		}
		let size = CGDisplayBounds(placeholder).size
		await notice(
			t("The screen will flash once: Secondo is switching it to high resolution.",
				"屏幕会闪一下：Secondo 正在切换到高清分辨率。"))
		guard let made = secondo_display_create(UInt32(size.width), UInt32(size.height), "secondo") else {
			throw HostFailure("DISPLAY_FAILED", "macOS refused the virtual display")
		}
		let id = secondo_display_id(made)
		// Until the window server has it, coordinates still refer to the old layout.
		for _ in 0..<50 {
			if CGDisplayIsActive(id) != 0, CGDisplayBounds(id).size == size { break }
			try? await Task.sleep(for: .milliseconds(100))
		}
		guard CGDisplayIsActive(id) != 0 else {
			secondo_display_destroy(made)
			throw HostFailure("DISPLAY_FAILED", "the virtual display did not come up")
		}
		resident = made
		return id
	}

	private func makeExtra(beside own: [CGDirectDisplayID]) async throws -> CGDirectDisplayID {
		let places = own.map { ($0, CGDisplayBounds($0)) }
		guard let made = secondo_display_create(1920, 1080, "secondo") else {
			throw HostFailure("DISPLAY_FAILED", "macOS refused the virtual display")
		}
		let id = secondo_display_id(made)
		for _ in 0..<600 where CGDisplayIsActive(id) == 0 {
			try? await Task.sleep(for: .milliseconds(5))
		}
		let corner = Self.corner(of: places.map(\.1))
		let inPlace = {
			CGDisplayBounds(id).origin == corner && places.allSatisfy { CGDisplayBounds($0.0) == $0.1 }
		}
		// macOS may still be putting back what it remembers of these displays, over
		// what is asked of it meanwhile: right only counts when it stays right.
		var steady = 0
		for _ in 0..<20 where steady < 2 {
			if inPlace() {
				steady += 1
			} else {
				steady = 0
				Self.move(id, to: corner)
			}
			try? await Task.sleep(for: .milliseconds(200))
		}
		guard inPlace() else {
			secondo_display_destroy(made)
			throw HostFailure(
				"DISPLAY_FAILED", "macOS would not keep the virtual display clear of this Mac's own; it is gone again")
		}
		extra = made
		return id
	}

	/// The person's own go back by themselves once nothing is between them. It is
	/// remembered for these displays together: next time it comes up there.
	private static func move(_ id: CGDirectDisplayID, to origin: CGPoint) {
		var config: CGDisplayConfigRef?
		guard CGBeginDisplayConfiguration(&config) == .success else { return }
		CGConfigureDisplayMirrorOfDisplay(config, id, kCGNullDirectDisplay)
		CGConfigureDisplayOrigin(config, id, Int32(origin.x), Int32(origin.y))
		CGCompleteDisplayConfiguration(config, .permanently)
	}

	/// The lower right corner that reaches furthest: whatever lies right of it and
	/// below touches no other display along an edge.
	nonisolated static func corner(of displays: [CGRect]) -> CGPoint {
		let last = displays.max { $0.maxX + $0.maxY < $1.maxX + $1.maxY } ?? .zero
		return CGPoint(x: last.maxX, y: last.maxY)
	}

	/// The one with the menu bar.
	func main() -> JSON { json(CGMainDisplayID()) }

	private func json(_ id: CGDirectDisplayID) -> JSON {
		let mode = CGDisplayCopyDisplayMode(id)
		return [
			"displayId": Int(id), "frame": CGDisplayBounds(id).json,
			"scale": mode.map { Double($0.pixelWidth) / Double($0.width) } ?? 1,
		]
	}
}

/// English or Simplified Chinese, by the person's language.
func t(_ english: String, _ chinese: String) -> String {
	Locale.preferredLanguages.first?.hasPrefix("zh") == true ? chinese : english
}
