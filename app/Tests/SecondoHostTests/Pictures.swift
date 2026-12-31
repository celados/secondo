import AppKit
import Testing

@MainActor enum Pictures {
	/// The layers of a view, `scale` times as large, on white.
	static func of(_ view: NSView, _ name: String, scale: CGFloat) throws -> Data {
		let size = view.bounds.size
		let context = try #require(
			CGContext(
				data: nil, width: Int(size.width * scale), height: Int(size.height * scale), bitsPerComponent: 8,
				bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
				bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
		context.setFillColor(.white)
		context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
		context.translateBy(x: 0, y: CGFloat(context.height))
		context.scaleBy(x: scale, y: -scale)
		view.layer?.render(in: context)
		let image = try #require(context.makeImage())
		let png = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
		if let folder = ProcessInfo.processInfo.environment["SECONDO_PICTURES"] {
			try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
			try png.write(to: URL(filePath: "\(folder)/\(name).png"))
		}
		return png
	}
}
