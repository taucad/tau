import CryptoKit
import Foundation
import RevZeroCore

/// The keys this device signs with, for one account. They are made here, never leave the device and are in no backup.
///
/// Versions are signed by a key in the Secure Enclave. The seal over a history needs two more: ML-DSA-65, which holds
/// against quantum computers and is in the Secure Enclave as well, and Ed25519, which the Secure Enclave does not have,
/// so it is in the Keychain. A seal is right only if both are.
nonisolated struct SigningKeys: Sendable {
    let device: DeviceKeys
    /// Whether both main keys are in the Secure Enclave. The simulator and a chip without ML-DSA keep theirs in the Keychain.
    let isInChip: Bool
    private let version: VersionKey
    private let lattice: LatticeKey
    private let curve: Curve25519.Signing.PrivateKey

    private nonisolated enum LatticeKey: Sendable {
        case chip(SecureEnclave.MLDSA65.PrivateKey)
        case keychain(MLDSA65.PrivateKey)

        var publicKey: MLDSA65.PublicKey {
            switch self {
            case .chip(let key): key.publicKey
            case .keychain(let key): key.publicKey
            }
        }

        func sign(_ bytes: Data) throws -> Data {
            switch self {
            case .chip(let key): try key.signature(for: bytes)
            case .keychain(let key): try key.signature(for: bytes)
            }
        }
    }

    // MARK: - Signing

    /// A version's content with its signature.
    func sign(version content: Data) throws -> Data {
        let request = device.version(content: content, at: Self.now)
        return try request.finish(answer: version.sign(request.toSign()))
    }

    /// A seal over the version that Git calls `version`, and so over all before it.
    func seal(_ version: Data, covering sha256: Data, after before: Data?, who: String) throws -> Data {
        let salt = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let request = try device.seal(before: before, version: version, covers: sha256, who: who, at: Self.now, salt: salt)
        return try request.finish(answer: signSeal(request.toSign()))
    }

    /// Put a seal on a project's newest version, unless it has this device's. Returns the device's name.
    func seal(_ versions: Versions, who: String) throws -> String {
        let name = device.id()
        if let unsealed = try versions.unsealed(device: name) {
            try versions.seal(device: name, seal: seal(unsealed.version, covering: unsealed.covers, after: unsealed.before, who: who))
        }
        return name
    }

    private func signSeal(_ bytes: Data) throws -> Data { try curve.signature(for: bytes) + lattice.sign(bytes) }

    /// What the account's list needs to take this device.
    func joining(_ account: String, as label: String) throws -> JSONValue {
        let statement = device.statement(account: account)
        return [
            "label": .string(label), "keysMadeAt": .number(Double(made)),
            "versionKey": .string(version.publicKey.rawRepresentation.base64EncodedString()),
            "sealKey": .string((curve.publicKey.rawRepresentation + lattice.publicKey.rawRepresentation).base64EncodedString()),
            "proof": [
                "version": .string(try version.sign(statement).base64EncodedString()),
                "seal": .string(try signSeal(statement).base64EncodedString()),
            ],
        ]
    }

    /// This device's word that another of its keys signs for the person, too.
    func vouch(for statement: Data) throws -> Data { try version.sign(statement) }

    /// Whether the key with these public bytes made this signature. A key of seals has two halves, and both must hold.
    static func holds(_ answer: Data, over signed: Data, by key: Data) -> Bool {
        if key.count == 64 {
            guard let key = try? P256.Signing.PublicKey(rawRepresentation: key), let answer = try? P256.Signing.ECDSASignature(rawRepresentation: answer)
            else { return false }
            return key.isValidSignature(answer, for: signed)
        }
        guard let curve = try? Curve25519.Signing.PublicKey(rawRepresentation: key.prefix(32)),
              let lattice = try? MLDSA65.PublicKey(rawRepresentation: key.dropFirst(32))
        else { return false }
        return curve.isValidSignature(answer.prefix(64), for: signed) && lattice.isValidSignature(answer.dropFirst(64), for: signed)
    }

    private static var now: UInt32 { UInt32(clamping: Int(Date.now.timeIntervalSince1970)) }

    // MARK: - Keeping

    /// What the Keychain holds. A key of the Secure Enclave is there as a reference that only this device's chip can use.
    private nonisolated struct Kept: Codable {
        var made: UInt32
        var version: Data
        var isVersionInChip: Bool
        var lattice: Data
        var isLatticeInChip: Bool
        var curve: Data
    }

    private let made: UInt32

    private init(_ kept: Kept) throws {
        made = kept.made
        version = try VersionKey(kept.version, isInChip: kept.isVersionInChip)
        lattice = kept.isLatticeInChip
            ? .chip(try SecureEnclave.MLDSA65.PrivateKey(dataRepresentation: kept.lattice))
            : .keychain(try MLDSA65.PrivateKey(integrityCheckedRepresentation: kept.lattice))
        curve = try Curve25519.Signing.PrivateKey(rawRepresentation: kept.curve)
        isInChip = kept.isVersionInChip && kept.isLatticeInChip
        device = try DeviceKeys(
            made: kept.made, version: version.publicKey.rawRepresentation,
            seal: curve.publicKey.rawRepresentation + lattice.publicKey.rawRepresentation
        )
    }

    /// This device's keys for an account, made now if there are none. Those made before anybody signed in become the
    /// first account's: what they signed is this person's. Two accounts never share keys.
    static func own(for account: String?) throws -> SigningKeys {
        if let kept = try read(name(account)) { return try SigningKeys(kept) }
        if account != nil, let early = try read(name(nil)) {
            try Keychain.keep(JSONEncoder().encode(early), as: name(account))
            Keychain.erase(name(nil))
            return try SigningKeys(early)
        }
        return try renew(for: account)
    }

    /// New keys in place of those there are, for a device that was removed from the account.
    static func renew(for account: String?) throws -> SigningKeys {
        let kept = try make()
        // Checked before they are kept: keys that cannot sign would stay for good.
        let keys = try SigningKeys(kept)
        try Keychain.keep(JSONEncoder().encode(kept), as: name(account))
        return keys
    }

    #if DEBUG
    /// Keys that nobody keeps, for a simulator, whose unsigned apps have no Keychain.
    static func passing() throws -> SigningKeys { try SigningKeys(make()) }
    #endif

    private static func make() throws -> Kept {
        let curve = Curve25519.Signing.PrivateKey().rawRepresentation
        let version = VersionKey.make()
        var kept = Kept(made: now, version: version.kept, isVersionInChip: version.isInChip, lattice: Data(), isLatticeInChip: false, curve: curve)
        if let access = VersionKey.access(), let key = try? SecureEnclave.MLDSA65.PrivateKey(accessControl: access) {
            (kept.lattice, kept.isLatticeInChip) = (key.dataRepresentation, true)
        } else {
            kept.lattice = try MLDSA65.PrivateKey().integrityCheckedRepresentation
        }
        return kept
    }

    private static func read(_ name: String) throws -> Kept? {
        try Keychain.kept(name).map { try JSONDecoder().decode(Kept.self, from: $0) }
    }

    private static func name(_ account: String?) -> String { TauService.current.key("signing.\(account ?? "nobody")") }
}

/// A P-256 key that signs versions: in the Secure Enclave, or in the Keychain where there is none.
nonisolated enum VersionKey: Sendable {
    case chip(SecureEnclave.P256.Signing.PrivateKey)
    case keychain(P256.Signing.PrivateKey)

    static func make() -> VersionKey {
        if let access = access(), let key = try? SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: false, accessControl: access) { return .chip(key) }
        return .keychain(P256.Signing.PrivateKey(compactRepresentable: false))
    }

    /// From what `kept` gave.
    init(_ kept: Data, isInChip: Bool) throws {
        self = isInChip
            ? .chip(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: kept))
            : .keychain(try P256.Signing.PrivateKey(rawRepresentation: kept))
    }

    var isInChip: Bool { if case .chip = self { true } else { false } }

    /// What the Keychain holds of it. Of a key in the Secure Enclave that is a reference only this chip can use.
    var kept: Data {
        switch self {
        case .chip(let key): key.dataRepresentation
        case .keychain(let key): key.rawRepresentation
        }
    }

    var publicKey: P256.Signing.PublicKey {
        switch self {
        case .chip(let key): key.publicKey
        case .keychain(let key): key.publicKey
        }
    }

    func sign(_ bytes: Data) throws -> Data {
        switch self {
        case .chip(let key): try key.signature(for: bytes).rawRepresentation
        case .keychain(let key): try key.signature(for: bytes).rawRepresentation
        }
    }

    /// Without a face or a code, because saving happens by itself, also behind a locked screen. Not before the first
    /// unlock, and never on another device.
    static func access() -> SecAccessControl? {
        guard SecureEnclave.isAvailable else { return nil }
        return SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil)
    }
}

// MARK: - Trying them

nonisolated extension SigningKeys {
    /// How long this device takes.
    nonisolated struct Trial: Sendable {
        var version: Duration
        var seal: Duration
    }

    /// Sign a version and a seal that go nowhere, read them back and check them.
    func tryOut() throws -> Trial {
        let who = "Rev0 <rev0@localhost>"
        let content = Data("tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\nauthor \(who) 0 +0000\ncommitter \(who) 0 +0000\n\nTry the keys\n".utf8)
        let clock = ContinuousClock()
        var results: [Data] = []
        let version = try clock.measure { results.append(try sign(version: content)) }
        let (name, sha256) = (Data(repeating: 1, count: 20), Data(SHA256.hash(data: content)))
        let sealing = try clock.measure { results.append(try seal(name, covering: sha256, after: nil, who: who)) }
        let publicKeys = [self.version.publicKey.rawRepresentation, curve.publicKey.rawRepresentation + lattice.publicKey.rawRepresentation]
        for (commit, key) in zip(results, publicKeys) {
            guard case .claim(_, let signed, let answer) = findSignature(commit: commit), Self.holds(answer, over: signed, by: key)
            else { throw SigningError.Form }
        }
        return Trial(version: version, seal: sealing)
    }
}
