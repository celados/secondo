// Sparkle EdDSA (Ed25519) for the appcast (ADR-0011 §3), with CryptoKit instead of Sparkle's
// sign_update download. Key format matches Sparkle's generate_keys: the private key is the base64
// 32-byte seed, the public key (Info.plist SUPublicEDKey) the base64 32-byte public key.
//
//   swift scripts/sparkle-sign.swift sign <file>     SPARKLE_ED_PRIVATE_KEY in the environment;
//                                                    prints the base64 signature of the file
//   swift scripts/sparkle-sign.swift public          the public key of SPARKLE_ED_PRIVATE_KEY
//   swift scripts/sparkle-sign.swift generate <out>  a new private key into <out> (mode 0600)
import CryptoKit
import Foundation

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("sparkle-sign: \(message)\n".utf8))
    exit(1)
}

func privateKey() -> Curve25519.Signing.PrivateKey {
    guard let encoded = ProcessInfo.processInfo.environment["SPARKLE_ED_PRIVATE_KEY"],
        let seed = Data(base64Encoded: encoded.trimmingCharacters(in: .whitespacesAndNewlines)), seed.count == 32,
        let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: seed)
    else { fail("SPARKLE_ED_PRIVATE_KEY must be a base64 32-byte Ed25519 seed") }
    return key
}

let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "sign" where arguments.count == 2:
    guard let data = FileManager.default.contents(atPath: arguments[1]) else { fail("cannot read \(arguments[1])") }
    let key = privateKey()
    let signature = try key.signature(for: data)
    // Self-check before anything is published: a signature the public key rejects is a bad release.
    guard key.publicKey.isValidSignature(signature, for: data) else { fail("signature does not verify") }
    print(signature.base64EncodedString())
case "public" where arguments.count == 1:
    print(privateKey().publicKey.rawRepresentation.base64EncodedString())
case "generate" where arguments.count == 2:
    let key = Curve25519.Signing.PrivateKey()
    let path = arguments[1]
    guard FileManager.default.createFile(
        atPath: path, contents: Data(key.rawRepresentation.base64EncodedString().utf8), attributes: [.posixPermissions: 0o600]
    ) else { fail("cannot write \(path)") }
    print(key.publicKey.rawRepresentation.base64EncodedString())
default:
    fail("usage: sparkle-sign.swift sign <file> | public | generate <out>")
}
