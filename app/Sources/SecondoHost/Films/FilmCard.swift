import SwiftUI

/// Says that a film is there, or why it is not. In a corner, for six seconds.
struct FilmCardView: View {
	let film: Film
	let picture: CGImage?
	let open: () -> Void
	let close: () -> Void
	let hover: (Bool) -> Void
	@State private var hovering = false

	var body: some View {
		Button(action: open) {
			HStack(spacing: 11) {
				FilmPicture(picture: picture, broken: film.seconds == nil).frame(width: 76, height: 46)
				VStack(alignment: .leading, spacing: 2) {
					HStack(spacing: 6) {
						AgentIcon(agent: film.agent).frame(width: 13, height: 13)
						Text(film.title).fontWeight(.medium).lineLimit(1)
					}
					Text(line).font(.system(size: 12)).lineLimit(2)
						.foregroundStyle(film.broken == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Ink.fail))
				}
				Spacer(minLength: 0)
			}
			.font(.system(size: 13))
			.padding(9).frame(width: 300).contentShape(.rect)
		}
		.buttonStyle(PlainInk())
		.overlay(alignment: .topTrailing) {
			Button(action: close) {
				Image(systemName: "xmark").font(.system(size: 9, weight: .bold)).foregroundStyle(.secondary)
					.frame(width: 20, height: 20).background(.primary.opacity(0.08), in: .circle).contentShape(.circle)
			}
			.buttonStyle(PlainInk()).accessibilityLabel(t("Close", "关闭"))
			.opacity(hovering ? 1 : 0).padding(6)
		}
		.onHover {
			hovering = $0
			hover($0)
		}
	}

	private var line: String {
		guard let broken = film.broken else { return t("Recorded, ", "录好了，") + clock(film.seconds ?? 0) }
		return broken.text
			+ (film.seconds.map { t(". \(clock($0)) was kept", "，保留了 \(clock($0))") } ?? t(". Nothing was kept", "，没有录到画面"))
	}
}

@MainActor final class FilmCard {
	private var panel: FloatingPanel?
	private var leaving: Task<Void, Never>?
	static let stay = Duration.seconds(6)

	func show(_ film: Film, _ picture: CGImage?, open: @escaping () -> Void) {
		close()
		let panel = FloatingPanel()
		self.panel = panel
		let face = Face(
			FilmCardView(
				film: film, picture: picture,
				open: { [weak self] in
					self?.close()
					open()
				}, close: { [weak self] in self?.close() },
				hover: { [weak self] in $0 ? self?.leaving?.cancel() : self?.leave() }
			)
			.background(Material(shape: 12)))
		panel.contentView = face
		let free = NSScreen.pointed?.visibleFrame ?? .zero
		let size = face.fittingSize
		panel.setFrame(
			CGRect(x: free.maxX - size.width - 12, y: free.maxY - size.height - 12, width: size.width, height: size.height),
			display: true)
		panel.alphaValue = 0
		panel.orderFrontRegardless()
		NSAnimationContext.runAnimationGroup {
			$0.duration = 0.2
			panel.animator().alphaValue = 1
		}
		leave()
	}

	private func leave() {
		leaving?.cancel()
		leaving = Task { [weak self] in
			try? await Task.sleep(for: Self.stay)
			if !Task.isCancelled { self?.close() }
		}
	}

	private func close() {
		leaving?.cancel()
		guard let panel else { return }
		self.panel = nil
		NSAnimationContext.runAnimationGroup {
			$0.duration = 0.2
			panel.animator().alphaValue = 0
		} completionHandler: {
			MainActor.assumeIsolated { panel.orderOut(nil) }
		}
	}
}
