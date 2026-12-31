import CoreGraphics
import Testing

@testable import SecondoHost

@Suite struct DisplaysTests {
	/// A laptop with monitors right, left, above, below, and on two sides.
	@Test(arguments: [
		[CGRect(x: 0, y: 0, width: 1728, height: 1117)],
		[CGRect(x: 0, y: 0, width: 1728, height: 1117), CGRect(x: 1728, y: -323, width: 2560, height: 1440)],
		[CGRect(x: 0, y: 0, width: 1728, height: 1117), CGRect(x: -2560, y: 0, width: 2560, height: 1440)],
		[CGRect(x: 0, y: 0, width: 1728, height: 1117), CGRect(x: -400, y: -1440, width: 2560, height: 1440)],
		[CGRect(x: 0, y: 0, width: 1728, height: 1117), CGRect(x: -900, y: 1117, width: 1920, height: 1080)],
		[
			CGRect(x: 0, y: 0, width: 1728, height: 1117), CGRect(x: 1728, y: -900, width: 1920, height: 1080),
			CGRect(x: -1080, y: -300, width: 1080, height: 1920),
		],
	]) func theVirtualDisplayTouchesOneCornerOnly(own: [CGRect]) {
		let added = CGRect(origin: Displays.corner(of: own), size: CGSize(width: 1920, height: 1080))
		// `intersection` of rectangles that share an edge has a length; of a corner, none.
		let touching = own.map { $0.intersection(added) }.filter { !$0.isNull }
		#expect(touching.allSatisfy { $0.width == 0 && $0.height == 0 })
		#expect(touching.count == 1)
	}
}
