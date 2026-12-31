import AVFoundation
import SwiftUI

struct FilmActions {
	var reveal: (Film) -> Void = { _ in }
	var copyPath: (Film) -> Void = { _ in }
	var discard: (Film) -> Void = { _ in }
}

/// The list on the left, the player on the right.
struct FilmsView: View {
	let library: Library
	let player: Player
	let actions: FilmActions
	static let size = CGSize(width: 960, height: 600)
	static let least = CGSize(width: 720, height: 440)

	var body: some View {
		Group {
			if let film = library.film {
				HStack(spacing: 0) {
					FilmList(library: library, chosen: film.id, actions: actions).frame(width: 236)
					Divider()
					FilmDetail(film: film, poster: library.pictures[film.id], player: player, actions: actions)
				}
			} else if library.read {
				NoFilms()
			} else {
				Color.clear
			}
		}
		.frame(maxWidth: .infinity, maxHeight: .infinity)
		.font(.system(size: 13))
		.onChange(of: library.film, initial: true) { player.show(library.film) }
	}
}

private struct FilmList: View {
	let library: Library
	let chosen: Film.ID
	let actions: FilmActions
	@FocusState private var focus: Film.ID?

	var body: some View {
		VStack(spacing: 0) {
			ScrollViewReader { scroll in
				ScrollView {
					LazyVStack(spacing: 2) {
						ForEach(library.films) { film in
							FilmRow(
								film: film, picture: library.pictures[film.id], chosen: film.id == chosen,
								choose: { library.chosen = film.id })
								.focused($focus, equals: film.id)
								.contextMenu { FilmMenu(film: film, actions: actions, reveal: true) }
						}
					}
					.padding(.horizontal, 8)
				}
				.onChange(of: chosen) {
					scroll.scrollTo(chosen)
					// The arrow keys take the ring along.
					if focus != nil { focus = chosen }
				}
			}
			// The window's own buttons are above.
			.padding(.top, 40)
			Text(
				t("\(library.films.count) recordings, ", "\(library.films.count) 段，")
					+ Int64(library.bytes).formatted(.byteCount(style: .file))
			)
			.font(.system(size: 12)).foregroundStyle(.secondary)
			.frame(maxWidth: .infinity, alignment: .leading)
			.padding(.horizontal, 16).padding(.vertical, 12)
		}
	}
}

private struct FilmRow: View {
	let film: Film
	let picture: CGImage?
	let chosen: Bool
	let choose: () -> Void
	@State private var hovering = false

	var body: some View {
		Button(action: choose) {
			HStack(spacing: 10) {
				FilmPicture(picture: picture, broken: film.seconds == nil).frame(width: 60, height: 36)
				VStack(alignment: .leading, spacing: 2) {
					Text(film.title).fontWeight(.medium).lineLimit(1)
					Group {
						if film.broken != nil {
							Text(t("Broke off", "录制中断")).foregroundStyle(Ink.fail)
						} else {
							Text(when(film.startedAt)).foregroundStyle(.secondary)
						}
					}
					.font(.system(size: 12)).lineLimit(1)
				}
				Spacer(minLength: 0)
			}
			.padding(7)
			.background(.primary.opacity(chosen ? 0.09 : hovering ? 0.045 : 0), in: .rect(cornerRadius: 8, style: .continuous))
			.contentShape(.rect)
		}
		.buttonStyle(PlainInk())
		.onHover { hovering = $0 }
		.accessibilityAddTraits(chosen ? .isSelected : [])
	}
}

struct FilmPicture: View {
	let picture: CGImage?
	let broken: Bool

	var body: some View {
		Color.clear
			.background {
				if let picture {
					Image(decorative: picture, scale: 2).resizable().scaledToFill()
				} else {
					Rectangle().fill(.primary.opacity(0.07))
				}
			}
			.overlay {
				if broken { Image(systemName: "exclamationmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Ink.fail) }
			}
			.clipShape(.rect(cornerRadius: 5, style: .continuous))
			.overlay { RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(.primary.opacity(0.14), lineWidth: 0.5) }
	}
}

private struct FilmMenu: View {
	let film: Film
	let actions: FilmActions
	var reveal = false

	var body: some View {
		if reveal { Button(t("Show in Finder", "在访达中显示")) { actions.reveal(film) } }
		Button(t("Copy path", "拷贝文件路径")) { actions.copyPath(film) }
		Divider()
		Button(t("Move to Trash", "移到废纸篓"), role: .destructive) { actions.discard(film) }
	}
}

private struct FilmDetail: View {
	let film: Film
	let poster: CGImage?
	let player: Player
	let actions: FilmActions

	var body: some View {
		VStack(spacing: 0) {
			HStack(spacing: 8) {
				AgentIcon(agent: film.agent).frame(width: 15, height: 15)
				Text(film.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
				if let broken = film.broken {
					Text(film.seconds.map { broken.text + t(", recorded up to \(clock($0))", "，录到 \(clock($0))") } ?? broken.text)
						.foregroundStyle(Ink.fail).lineLimit(1).layoutPriority(-1)
				}
				Spacer(minLength: 12)
				Button(t("Show in Finder", "在访达中显示")) { actions.reveal(film) }.buttonStyle(InkButton(kind: .quiet))
				Menu {
					FilmMenu(film: film, actions: actions)
				} label: {
					Image(systemName: "ellipsis").accessibilityLabel(t("More", "更多"))
				}
				.menuStyle(.button).buttonStyle(InkButton(kind: .quiet)).menuIndicator(.hidden).fixedSize()
			}
			.padding(.leading, 18).padding(.trailing, 12)
			.frame(height: 48)
			VStack(spacing: 0) {
				Screen(player: player, poster: poster)
					.padding(.horizontal, 24).padding(.top, 24).padding(.bottom, 10)
				if film.seconds != nil { Controls(player: player) }
			}
			.frame(maxWidth: .infinity, maxHeight: .infinity)
			// Dark in both appearances: a picture is looked at, not the room.
			.background(Color(red: 0.075, green: 0.09, blue: 0.095))
			.environment(\.colorScheme, .dark)
		}
	}
}

/// The film, as large as fits, with a ring where a click is.
private struct Screen: View {
	let player: Player
	/// There at once; the film's first frame takes a moment.
	let poster: CGImage?
	@State private var shaped: CGSize?
	private var shape: CGSize {
		shaped ?? poster.map { CGSize(width: $0.width, height: $0.height) } ?? CGSize(width: 16, height: 9)
	}

	var body: some View {
		if player.film?.seconds == nil {
			Text(t("Nothing of it can be played", "没有可以播放的画面"))
				.foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
		} else {
			FilmLayer(player: player.av) { shaped = $0 }
				.aspectRatio(shape, contentMode: .fit)
				.background { if let poster { Image(decorative: poster, scale: 2).resizable() } }
				.overlay {
					GeometryReader { place in
						ForEach(player.rings, id: \.click.at) { ring in
							Circle().stroke(.white, lineWidth: 2)
								.shadow(color: .black.opacity(0.5), radius: 2)
								.frame(width: 14 + 30 * ring.part, height: 14 + 30 * ring.part)
								.opacity(1 - ring.part)
								.position(x: ring.click.x * place.size.width, y: ring.click.y * place.size.height)
						}
					}
				}
				.clipShape(.rect(cornerRadius: 6, style: .continuous))
				.contentShape(.rect)
				.onTapGesture { player.toggle() }
				.frame(maxWidth: .infinity, maxHeight: .infinity)
		}
	}
}

private struct Controls: View {
	let player: Player

	var body: some View {
		HStack(spacing: 12) {
			Button(action: player.toggle) {
				Image(systemName: player.playing ? "pause.fill" : "play.fill")
					.font(.system(size: 14)).frame(width: 28, height: 28).contentShape(.rect)
			}
			.buttonStyle(PlainInk())
			.accessibilityLabel(player.playing ? t("Pause", "暂停") : t("Play", "播放"))
			Text(clock(player.now)).monospacedDigit()
			TimeLine(player: player)
			Text(clock(player.length)).monospacedDigit().foregroundStyle(.secondary)
		}
		.font(.system(size: 12))
		.padding(.leading, 16).padding(.trailing, 22)
		.frame(height: 48)
	}
}

/// Thin lines are clicks, diamonds what the agent marked.
private struct TimeLine: View {
	let player: Player

	var body: some View {
		GeometryReader { place in
			let width = place.size.width
			let length = max(player.length, 0.001)
			let middle = place.size.height / 2
			ZStack(alignment: .topLeading) {
				Capsule().fill(.primary.opacity(0.2)).frame(width: width, height: 3).position(x: width / 2, y: middle)
				ForEach(Array(player.moments.clicks.enumerated()), id: \.offset) { _, click in
					Capsule().fill(.primary.opacity(0.55)).frame(width: 1.5, height: 11)
						.position(x: click.at / length * width, y: middle)
				}
				ForEach(Array(player.moments.marks.enumerated()), id: \.offset) { _, mark in
					Rectangle().fill(Ink.agent).frame(width: 7, height: 7).rotationEffect(.degrees(45))
						.frame(width: 14, height: 22).contentShape(.rect)
						.help(mark.name)
						.position(x: mark.at / length * width, y: middle)
				}
				Capsule().fill(.white).frame(width: 3, height: 18).shadow(color: .black.opacity(0.4), radius: 1)
					.position(x: player.now / length * width, y: middle)
			}
			.contentShape(.rect)
			.gesture(
				DragGesture(minimumDistance: 0).onChanged { drag in
					let at = drag.location.x / width * length
					// Pressed near a mark, that mark is meant; dragged, the place itself.
					let still = abs(drag.translation.width) < 3
					player.seek(to: still ? player.snapped(at, within: 5 / width * length) : at)
				})
		}
		.frame(height: 24)
		.accessibilityElement()
		.accessibilityLabel(t("Time line", "时间轴"))
		.accessibilityValue(clock(player.now))
		.accessibilityAdjustableAction { player.seek(to: player.now + ($0 == .increment ? 5 : -5)) }
	}
}

private struct NoFilms: View {
	private let sentence = t(
		"Open our pricing page and record a demo of changing a price.", "打开我们的价格页，录一段改价格的演示。")

	var body: some View {
		VStack(spacing: 5) {
			Text(t("No recordings yet", "还没有录像")).font(.system(size: 17, weight: .semibold))
			Text(t("Ask an agent for one, for example:", "让 Agent 录一段，比如：")).foregroundStyle(.secondary)
			HStack(spacing: 12) {
				Text(sentence).textSelection(.enabled)
				CopyButton(text: sentence)
			}
			.padding(.leading, 16).padding(.trailing, 10).padding(.vertical, 10)
			.background(.primary.opacity(0.05), in: .rect(cornerRadius: 10, style: .continuous))
			.padding(.top, 14)
		}
	}
}

struct CopyButton: View {
	let text: String
	@State private var copied = false

	var body: some View {
		Button(copied ? t("Copied", "已拷贝") : t("Copy", "拷贝")) {
			NSPasteboard.general.clearContents()
			NSPasteboard.general.setString(text, forType: .string)
			copied = true
		}
		.buttonStyle(InkButton(kind: .quiet))
	}
}

/// “Today 14:32”, in the language of the rest.
func when(_ date: Date) -> String {
	let format = DateFormatter()
	format.locale = Locale(identifier: Locale.preferredLanguages.first ?? "en")
	format.doesRelativeDateFormatting = true
	format.dateStyle = .medium
	format.timeStyle = .short
	return format.string(from: date)
}

private struct FilmLayer: NSViewRepresentable {
	let player: AVPlayer
	let shaped: (CGSize) -> Void

	func makeNSView(context: Context) -> NSView {
		let layer = AVPlayerLayer(player: player)
		layer.videoGravity = .resizeAspect
		let view = NSView()
		view.layer = layer
		view.wantsLayer = true
		context.coordinator.watch = layer.observe(\.videoRect, options: [.new]) { [shaped] layer, _ in
			Task { @MainActor in
				if let size = layer.player?.currentItem?.presentationSize, size.width > 0 { shaped(size) }
			}
		}
		return view
	}

	func updateNSView(_: NSView, context _: Context) {}
	func makeCoordinator() -> Coordinator { Coordinator() }
	final class Coordinator { var watch: NSKeyValueObservation? }
}
