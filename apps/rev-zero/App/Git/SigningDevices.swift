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
        do {
            if try await listed() == nil {
                keys = try await Self.work { try SigningKeys.own(for: nil) }
                (others, isListed) = ([], false)
            }
            if let used = keys { trial = try await Self.work { try used.tryOut() } }
        } catch {
            if !Task.isCancelled { problem = message(for: error) }
        }
    }

    /// This device's keys and whose they are, once it is on the account's list. Nothing while nobody is signed in.
    func listed() async throws -> (keys: SigningKeys, owner: String)? {
        guard account.isSignedIn else { return nil }
        if account.id == nil { await account.loadName() }
        // Without knowing whose they are, the keys would be made for nobody.
        guard let owner = account.id else { throw AccountError.unreachable }
        var own = try await Self.work { try SigningKeys.own(for: owner) }
        keys = own
        var devices = try await list()
        let join = deviceJoin(standing: Self.standing(of: own, among: devices))
        if join == .startOver {
            // It was removed from another device and is in use again.
            own = try await Self.work { try SigningKeys.renew(for: owner) }
            keys = own
        }
        if join != .stay {
            let (new, label) = (own, ThisDevice.name)
            let body = try await Self.work { try new.joining(owner, as: label) }
            _ = try await account.answer(to: Self.path, sending: body)
            devices = try await list()
        }
        // Someone else may have signed in while this was on its way.
        guard account.id == owner else { throw CancellationError() }
        isListed = Self.standing(of: own, among: devices) == .listed
        others = otherDevices(list: Self.lines(devices), own: own.device.id()).map { devices[Int($0)] }
        return isListed ? (own, owner) : nil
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

    private static func lines(_ devices: [Device]) -> [ListedDevice] { devices.map { ListedDevice(id: $0.id, isRemoved: $0.isRemoved) } }

    private static func standing(of own: SigningKeys, among devices: [Device]) -> DeviceStanding {
        deviceStanding(list: lines(devices), own: own.device.id())
    }

    /// The chip takes its time, and the screen must not wait for it.
    @concurrent static func work<Value: Sendable>(_ body: @Sendable () throws -> Value) async throws -> Value { try body() }
}
