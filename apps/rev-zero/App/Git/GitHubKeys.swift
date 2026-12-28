import Foundation
import Observation
import os
import RevZeroCore

/// Has GitHub mark what the person sends as Verified, with nothing for them to do.
///
/// Each GitHub account gets a key of its own on this device, because GitHub shows a person's public keys to everybody and
/// one key would tie two accounts together. Tau puts it on the account. A change is signed only once GitHub has the key
/// and knows the address in it: a signature it cannot place looks worse there than none.
@Observable
final class GitHubKeys {
    /// How GitHub shows what this device sends to an account.
    nonisolated enum Mark: String, Sendable {
        case on
        /// The person has not let Tau add keys, or connected before it asked.
        case permission
        /// The address in the key is not one of the person's.
        case address
        /// The person deleted the key on GitHub, and it stays away until they want it back.
        case deleted
    }

    /// Who a change says it is from, and the signature on it.
    nonisolated struct Signer: Sendable {
        var name: String
        var mail: String
        var sign: @Sendable (Data) throws -> Data
    }

    /// By connection. Nothing where it is not known yet.
    private(set) var marks: [GitHub.Connection.ID: Mark] = [:]
    /// The accounts where the person was asked once and did not allow it.
    private(set) var declined = Set(UserDefaults.standard.stringArray(forKey: GitHubKeys.declinedKey) ?? []) {
        didSet { UserDefaults.standard.set(declined.sorted(), forKey: Self.declinedKey) }
    }

    @ObservationIgnored private var keys: [GitHub.Connection.ID: AccountSigningKey] = [:]
    @ObservationIgnored private var asking: [GitHub.Connection.ID: Task<Void, Never>] = [:]
    @ObservationIgnored private let account: Account
    @ObservationIgnored private let devices: SigningDevices
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "github")
    private static let declinedKey = "github.unmarked"

    init(account: Account, devices: SigningDevices) { (self.account, self.devices) = (account, devices) }

    /// Make sure GitHub has this device's key. `again` puts back one that the person deleted there.
    func settle(_ connection: GitHub.Connection, again: Bool = false) async {
        if let running = asking[connection.id] { return await running.value }
        let task = Task { await ask(connection, again: again) }
        asking[connection.id] = task
        await task.value
        asking[connection.id] = nil
    }

    private func ask(_ connection: GitHub.Connection, again: Bool) async {
        guard let subject = connection.subject, !connection.hasEnded else { return }
        do {
            guard let (own, owner) = try await devices.listed() else { return }
            let label = "\(owner).\(subject)"
            let who = (name: connection.login, mail: gitHubMail(of: connection.login, subject: subject))
            let (key, request) = try await SigningDevices.work {
                let key = try AccountSigningKey.own(for: label, who: "\(who.name) <\(who.mail)>", on: own.device.id())
                return (key, try key.asking(own, owner: owner, subject: subject, again: again))
            }
            let answer = try await account.answer(to: "v1/github/connections/\(connection.id)/signing-key", sending: request, method: "PUT")
            guard account.id == owner else { return }
            keys[connection.id] = key
            marks[connection.id] = answer["state"]?.string.flatMap(Mark.init(rawValue:))
            if marks[connection.id] == .on { declined.remove(connection.id) }
        } catch {
            // It is tried again before the next change is sent.
            log.notice("GitHub's mark is not known: \(error, privacy: .public)")
            marks[connection.id] = nil
        }
    }

    /// What signs a change that goes to GitHub now, or nothing where the signature would not be recognized.
    func signer(for connection: GitHub.Connection) async -> Signer? {
        // Asked each time: the person may have deleted the key meanwhile.
        await settle(connection)
        guard marks[connection.id] == .on, let subject = connection.subject, let key = keys[connection.id] else { return nil }
        return Signer(name: connection.login, mail: gitHubMail(of: connection.login, subject: subject)) { try key.sign($0) }
    }

    /// The person came back from GitHub without having allowed it.
    func decline(_ connection: GitHub.Connection.ID) { if marks[connection] == .permission { declined.insert(connection) } }

    func forget() { (marks, keys) = ([:], [:]) }

    #if DEBUG
    /// For a picture of the page.
    func show(_ marks: [GitHub.Connection.ID: Mark]) { self.marks = marks }
    #endif
}

/// GitHub's own address for an account, which shows nothing private.
nonisolated func gitHubMail(of login: String, subject: Int?) -> String {
    "\(subject.map { "\($0)+" } ?? "")\(login)@users.noreply.github.com"
}

/// This device's key for one GitHub account, with the certificate GitHub was given.
nonisolated struct AccountSigningKey: Sendable {
    private let key: VersionKey
    private let form: AccountKey
    private let certificate: String

    private nonisolated struct Kept: Codable {
        var made: UInt32
        var key: Data
        var isInChip: Bool
        /// The name and address in the certificate. An account that is renamed gets another key.
        var who: String
        /// The device as the account's list has it. One that was removed starts over.
        var device: String
        var certificate: String
    }

    private init(_ kept: Kept) throws {
        key = try VersionKey(kept.key, isInChip: kept.isInChip)
        form = try AccountKey(made: kept.made, key: key.publicKey.rawRepresentation)
        certificate = kept.certificate
    }

    static func own(for label: String, who: String, on device: String) throws -> AccountSigningKey {
        let name = TauService.current.key("signing.github.\(label)")
        if let data = try Keychain.kept(name), let kept = try? JSONDecoder().decode(Kept.self, from: data), kept.who == who, kept.device == device {
            return try AccountSigningKey(kept)
        }
        let kept = try make(who: who, on: device)
        let key = try AccountSigningKey(kept)
        try Keychain.keep(JSONEncoder().encode(kept), as: name)
        return key
    }

    private static func make(who: String, on device: String) throws -> Kept {
        let (key, made) = (VersionKey.make(), now)
        let request = try AccountKey(made: made, key: key.publicKey.rawRepresentation).certificate(who: who, at: made)
        let certificate = String(decoding: try request.finish(answer: key.sign(request.toSign())), as: UTF8.self)
        return Kept(made: made, key: key.kept, isInChip: key.isInChip, who: who, device: device, certificate: certificate)
    }

    #if DEBUG
    /// A key that nobody keeps, and its certificate, for CI.
    static func passing(who: String) throws -> (key: AccountSigningKey, certificate: String) {
        let kept = try make(who: who, on: "")
        return (try AccountSigningKey(kept), kept.certificate)
    }
    #endif

    private static var now: UInt32 { UInt32(clamping: Int(Date.now.timeIntervalSince1970)) }

    /// What Tau needs to put the key on the account.
    func asking(_ device: SigningKeys, owner: String, subject: Int, again: Bool) throws -> JSONValue {
        let statement = form.statement(account: owner, github: UInt64(subject), certificate: certificate)
        return [
            "device": .string(device.device.id()), "fingerprint": .string(form.fingerprint()), "certificate": .string(certificate),
            "voucher": .string(try device.vouch(for: statement).base64EncodedString()), "again": .bool(again),
        ]
    }

    /// A version's content with its signature.
    func sign(_ content: Data) throws -> Data {
        let request = form.version(content: content, at: Self.now)
        return try request.finish(answer: key.sign(request.toSign()))
    }
}
