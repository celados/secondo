// swift-tools-version: 6.0
import PackageDescription

let package = Package(
	name: "Secondo",
	platforms: [.macOS(.v15)],
	dependencies: [
		.package(url: "https://github.com/sparkle-project/Sparkle", from: "2.10.1")
	],
	targets: [
		// The private CGVirtualDisplay classes, behind two C functions.
		.target(name: "CVirtualDisplay", linkerSettings: [.linkedFramework("CoreGraphics")]),
		.target(
			name: "SecondoHost", dependencies: ["CVirtualDisplay"],
			swiftSettings: [.swiftLanguageMode(.v5)]),
		.executableTarget(
			name: "Secondo", dependencies: ["SecondoHost", .product(name: "Sparkle", package: "Sparkle")],
			swiftSettings: [.swiftLanguageMode(.v5)]),
		.testTarget(
			name: "SecondoHostTests", dependencies: ["SecondoHost"], swiftSettings: [.swiftLanguageMode(.v5)]),
	]
)
