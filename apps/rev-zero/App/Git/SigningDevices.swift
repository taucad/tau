import Foundation
import Observation
import RevZeroCore

/// The devices whose signatures count as the person's, as their account lists them.
@Observable
final class SigningDevices {
    struct Device: Identifiable, Hashable {
        let id: String
        let name: String
        let added: Date?
        let isRemoved: Bool
    }

    /// The others. A removed one stays on the account's list, but there is nothing left to do with it here.
    private(set) var others: [Device] = []
    private(set) var keys: SigningKeys?
    private(set) var trial: SigningKeys.Trial?
    /// This device is on the account's list.
    private(set) var isListed = false
    private(set) var problem: String?

    @ObservationIgnored private let account: Account

    init(account: Account) { self.account = account }

    /// Make this device's keys if there are none, try them, and put the device on the account's list.
    func refresh() async {
        #if DEBUG
        if isShown { return }
        #endif
        problem = nil
        if account.isSignedIn, account.id == nil { await account.loadName() }
        let owner = account.isSignedIn ? account.id : nil
        // Without knowing whose they are, the keys would be made for nobody.
        guard owner != nil || !account.isSignedIn else {
            problem = message(for: AccountError.unreachable)
            return
        }
        do {
            var own = try await Self.work { try SigningKeys.own(for: owner) }
            keys = own
            let used = own
            trial = try await Self.work { try used.tryOut() }
            guard let owner else {
                (others, isListed) = ([], false)
                return
            }
            var devices = try await list()
            if devices.contains(where: { $0.id == own.device.id() && $0.isRemoved }) {
                // It was removed from another device and is in use again. The old keys never come back.
                own = try await Self.work { try SigningKeys.renew(for: owner) }
                keys = own
            }
            if !devices.contains(where: { $0.id == own.device.id() }) {
                let (new, label) = (own, ThisDevice.name)
                let body = try await Self.work { try new.joining(owner, as: label) }
                _ = try await account.answer(to: Self.path, sending: body)
                devices = try await list()
            }
            // Someone else may have signed in while this was on its way.
            guard account.id == owner else { return }
            isListed = devices.contains { $0.id == own.device.id() && !$0.isRemoved }
            others = devices.filter { $0.id != own.device.id() && !$0.isRemoved }
        } catch {
            if !Task.isCancelled { problem = message(for: error) }
        }
    }

    func remove(_ device: Device) async {
        problem = nil
        do {
            _ = try await account.answer(to: "\(Self.path)/\(device.id)", method: "DELETE")
            others.removeAll { $0.id == device.id }
        } catch {
            problem = message(for: error)
        }
    }

    /// The key for GitHub, with the name and address GitHub compares.
    func certificate() async throws -> String? {
        guard let keys, let email = account.email else { return nil }
        let name = (account.name ?? email).filter { !"<>".contains($0) && !$0.isNewline }
        return try await Self.work { try keys.certificate(for: "\(name) <\(email)>") }
    }

    #if DEBUG
    @ObservationIgnored private var isShown = false
    /// For a picture of the page.
    func show(_ keys: SigningKeys, _ trial: SigningKeys.Trial, others: [Device]) {
        (self.keys, self.trial, self.others, isShown) = (keys, trial, others, true)
    }
    #endif

    private static let path = "v1/account/signing-devices"

    private func list() async throws -> [Device] {
        try await account.answer(to: Self.path)["devices"]?.array?.compactMap { entry in
            guard let id = entry["id"]?.string, let name = entry["label"]?.string else { return nil }
            let added = entry["addedAt"]?.string.flatMap { try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse($0) }
            return Device(id: id, name: name, added: added, isRemoved: entry["removedAt"]?.string != nil)
        } ?? []
    }

    /// The chip takes its time, and the screen must not wait for it.
    @concurrent private static func work<Value: Sendable>(_ body: @Sendable () throws -> Value) async throws -> Value { try body() }
}
