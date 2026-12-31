import Foundation
import Testing

@testable import SecondoHost

private let target = "/Applications/Secondo.app/Contents/Resources/secondo"

@Test func onlySecondosOwnCommandIsReplaced() {
	#expect(CommandLink.plan(.nothing, target: target) == .link)
	#expect(CommandLink.plan(.link(to: target), target: target) == .keep)
	#expect(CommandLink.plan(.link(to: "/Users/a/Applications/Secondo.app/Contents/Resources/secondo"), target: target) == .link)
	#expect(CommandLink.plan(.link(to: "/opt/homebrew/bin/secondo"), target: target) == .leave)
	#expect(CommandLink.plan(.file, target: target) == .leave)
}

@Test func aDiskImageOrBuildFolderIsNotInstalled() {
	let home = URL(fileURLWithPath: "/Users/a")
	#expect(CommandLink.isInstalled(URL(fileURLWithPath: "/Applications/Secondo.app"), home: home))
	#expect(CommandLink.isInstalled(URL(fileURLWithPath: "/Users/a/Applications/Secondo.app"), home: home))
	#expect(!CommandLink.isInstalled(URL(fileURLWithPath: "/Volumes/Secondo/Secondo.app"), home: home))
	#expect(!CommandLink.isInstalled(URL(fileURLWithPath: "/Users/a/src/secondo/dist/Secondo.app"), home: home))
}
