import DeviceModels
import Foundation
import Network
import Observation
import os
import RevZeroCore
#if os(iOS)
import UIKit
#endif

/// A model Tau offers for download, as `GET /v1/device-models` describes it.
nonisolated struct DeviceModelEntry: Codable, Identifiable, Sendable {
    struct File: Codable, Sendable {
        var path: String
        var bytes: Int64
        var sha256: String
    }
    struct Needs: Codable, Sendable {
        /// What it takes in memory while it answers.
        var memory: UInt64
        /// The lowest build of this app that can run it, and the lowest iOS.
        var build: Int
        var system: String
    }
    struct Licence: Codable, Sendable {
        var name: String
        /// One of `files`.
        var file: String
        var notice: String
    }

    var id: String
    var name: String
    var description: String?
    var maker: String
    /// Rises whenever the files change.
    var revision: Int
    var runtime, tokenizer: String
    /// Tokens of a request and its reply together.
    var context: Int
    var chat: ChatFormat
    /// In the order they are fetched.
    var files: [File]
    var needs: Needs
    var licence: Licence
    var source: String?
    /// Those who have it keep it when this is false. Nobody else sees it.
    var listed: Bool

    var place: ModelPlace { ModelPlace(id: id, revision: revision) }
    var bytes: Int64 { files.reduce(0) { $0 + $1.bytes } }

    /// Whether this build has what it takes to read and run it.
    var isSupported: Bool { runtime == "mlx" && tokenizer == "bpe" }

    /// Whether its names are safe to use as names of files. The list comes from outside.
    var isSound: Bool {
        id.wholeMatch(of: /device-[a-z0-9][a-z0-9.\-]*/) != nil && id != AppleProvider.id && revision >= 0
            && (1...16).contains(files.count) && Set(files.map(\.path)).count == files.count
            && files.allSatisfy {
                $0.path.wholeMatch(of: /[A-Za-z0-9_][A-Za-z0-9_.\-]*/) != nil && $0.path != "state.json"
                    && $0.sha256.wholeMatch(of: /[0-9a-f]{64}/) != nil && (1...1 << 40).contains($0.bytes)
            }
    }
}

/// A model on this device, as its folder keeps it: how far it is, and all that is needed to go on without the list.
nonisolated struct ModelRecord: Codable, Sendable {
    var entry: DeviceModelEntry
    var state: InstallState
    /// Bytes of the file in hand, as last heard.
    var received: Int64 = 0

    init(entry: DeviceModelEntry, state: InstallState, received: Int64 = 0) {
        (self.entry, self.state, self.received) = (entry, state, received)
    }

    var place: ModelPlace { entry.place }

    /// A damaged record could claim what no step leads to.
    var isSound: Bool {
        entry.isSound && state.kept <= state.files && (state.phase != .ready || state.kept == state.files)
            && (state.phase == .damaged || Int(state.files) == entry.files.count)
            && (state.phase == .paused) == (state.hold != .none)
    }

    private enum Key: String, CodingKey { case entry, phase, hold, files, kept, epoch, failures, mobileData, received }
    /// The core's own types cannot be written down.
    private static let phases: [String: InstallPhase] = [
        "fetching": .fetching, "checking": .checking, "paused": .paused, "ready": .ready, "damaged": .damaged, "removing": .removing,
    ]
    private static let holds: [String: Hold] = [
        "none": .none, "asked": .asked, "space": .space, "mobileData": .mobileData, "failed": .failed,
    ]

    init(from decoder: any Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        guard let phase = Self.phases[try values.decode(String.self, forKey: .phase)],
              let hold = Self.holds[try values.decode(String.self, forKey: .hold)]
        else { throw CocoaError(.coderInvalidValue) }
        entry = try values.decode(DeviceModelEntry.self, forKey: .entry)
        state = InstallState(
            phase: phase, hold: hold, files: try values.decode(UInt32.self, forKey: .files),
            kept: try values.decode(UInt32.self, forKey: .kept), epoch: try values.decode(UInt32.self, forKey: .epoch),
            failures: try values.decode(UInt8.self, forKey: .failures), mobileData: try values.decode(Bool.self, forKey: .mobileData)
        )
        received = try values.decodeIfPresent(Int64.self, forKey: .received) ?? 0
    }

    func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        try values.encode(entry, forKey: .entry)
        try values.encode(Self.phases.first { $0.value == state.phase }?.key, forKey: .phase)
        try values.encode(Self.holds.first { $0.value == state.hold }?.key, forKey: .hold)
        try values.encode(state.files, forKey: .files)
        try values.encode(state.kept, forKey: .kept)
        try values.encode(state.epoch, forKey: .epoch)
        try values.encode(state.failures, forKey: .failures)
        try values.encode(state.mobileData, forKey: .mobileData)
        try values.encode(received, forKey: .received)
    }
}

/// What a sentence calls the thing the person uses. A Mac runs the iPad app, and says that it is an iPad.
enum ThisDevice {
    #if os(macOS)
    nonisolated static let isMac = true
    static let name = "Mac"
    #else
    nonisolated static let isMac = ProcessInfo.processInfo.isiOSAppOnMac
    static let name = isMac ? "Mac" : UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
    #endif
    /// How a button is pressed there, at the start of a sentence.
    nonisolated static let tap = isMac ? "Click" : "Tap"
    /// How the menu of a thing opens there.
    nonisolated static let hold = isMac ? "Right-click" : "Hold"
}

/// How this device reaches the network.
nonisolated enum Connection: Sendable {
    case none
    /// Mobile data, someone's hotspot, or a network in Low Data Mode.
    case costly
    case wifi

    init(_ path: NWPath) {
        self = path.status != .satisfied ? .none : path.isExpensive || path.isConstrained ? .costly : .wifi
    }
}

/// The models a person can download: what Tau lists, what is on this device and what is arriving.
///
/// `install_step` in the core decides what happens next. Everything that happens to a model, from a tap to a finished
/// transfer, waits in one line, and each step is on the disk before it is carried out. Nothing downloads by itself.
@Observable
final class DeviceModels {
    nonisolated enum Action: String, Identifiable {
        case download = "Download", pause = "Pause", resume = "Resume", retry = "Try again", useMobileData = "Use mobile data"
        case waitForWifi = "Wait for Wi-Fi", update = "Update", again = "Download again", delete = "Delete"
        var id: String { rawValue }
    }

    /// A model as a list shows it.
    struct Row: Identifiable {
        var entry: DeviceModelEntry
        /// Its state, in a sentence.
        var words: String
        var actions: [Action] = []
        /// How much is here, while it downloads.
        var share: Double?
        /// It can answer.
        var isReady = false
        var id: String { entry.id }
    }

    private nonisolated enum Message: Sendable {
        case tapped(Action, String)
        case report(ModelDownloads.Report)
        case connection(Connection)
        case inspect(String)
    }

    private var listed: [DeviceModelEntry]
    /// Whether the list was ever read, so that an empty one is known to be empty.
    private(set) var hasList: Bool
    /// Every revision on this device, and those deleted since the app started, which are `absent`.
    private var records: [ModelRecord]
    private var connection = Connection.wifi
    /// Whether the device has any network now.
    var isConnected: Bool { connection != .none }
    /// It has one again, after it had none.
    @ObservationIgnored var onConnected: (() -> Void)?

    @ObservationIgnored private var checkedAt: Date?
    @ObservationIgnored private let store = ModelStore()
    @ObservationIgnored private let session: URLSession
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private let send: @Sendable (Message) -> Void
    /// Works through the line of messages, for as long as the app runs.
    @ObservationIgnored private var line: Task<Void, Never>?
    @ObservationIgnored private var checks: [ModelPlace: Task<Void, Never>] = [:]
    /// The system has told everything that happened while the app was away.
    @ObservationIgnored private var isCaughtUp = false
    @ObservationIgnored private var isBusy = false
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "device-models")
    private static let saved: URL = .applicationSupportDirectory.appending(path: "\(TauService.current.key("device-models")).json")

    init() {
        let last = try? Self.read(Data(contentsOf: Self.saved))
        (listed, hasList) = (last ?? [], last != nil)
        records = ModelStore.records()
        let (messages, message) = AsyncStream.makeStream(of: Message.self)
        send = { message.yield($0) }
        session = ModelDownloads { message.yield(.report($0)) }.session()
        monitor.pathUpdateHandler = { @Sendable path in message.yield(.connection(Connection(path))) }
        monitor.start(queue: .global(qos: .utility))
        line = Task { [weak self] in
            await self?.takeUp()
            for await message in messages { await self?.handle(message) }
        }
    }

    // MARK: - The list

    /// Look for a newer list, at most once an hour. A failure keeps the last one.
    func refresh() async {
        if let checkedAt, checkedAt.timeIntervalSinceNow > -3_600 { return }
        let before = checkedAt
        guard let (data, response) = try? await URLSession.shared.data(from: Configuration.api.appending(path: "v1/device-models")),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count < 1 << 20, let fresh = try? Self.read(data),
              // Another look may have ended first.
              checkedAt == before
        else { return }
        checkedAt = .now
        (listed, hasList) = (fresh, true)
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        try? data.write(to: Self.saved, options: .atomic)
    }

    private static func read(_ data: Data) throws -> [DeviceModelEntry] {
        /// An entry in a form of the future does not hide the others.
        struct Known: Decodable {
            var entry: DeviceModelEntry?
            init(from decoder: any Decoder) { entry = try? DeviceModelEntry(from: decoder) }
        }
        struct List: Decodable {
            var schema: Int
            var models: [Known]
        }
        let list = try JSONDecoder().decode(List.self, from: data)
        guard list.schema == 1 else { throw CocoaError(.coderInvalidValue) }
        return list.models.compactMap(\.entry).filter(\.isSound)
    }

    // MARK: - What there is

    /// The revision that is ready, else the listed one, else the one that is arriving.
    func entry(of id: String) -> DeviceModelEntry? {
        ready(id)?.entry ?? listed.first { $0.id == id } ?? present(id).last?.entry
    }

    /// What a list may show: every model this build can run that is offered or on this device.
    var offered: [DeviceModelEntry] {
        let missing = records.filter { record in record.state.phase != .absent && !listed.contains { $0.id == record.entry.id } }
        let ids = (listed.filter { $0.listed || !present($0.id).isEmpty }.map(\.id) + missing.map(\.entry.id))
            .reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        return ids.compactMap(entry(of:)).filter(\.isSupported)
    }

    /// The folder of the revision that is ready.
    func folder(of id: String) -> URL? { ready(id)?.place.folder }

    /// Models that take space here.
    var installed: [DeviceModelEntry] { offered.filter { !present($0.id).isEmpty } }

    /// Why the model cannot answer, or `nil`.
    func trouble(with id: String) -> String? {
        if let entry = ready(id)?.entry {
            #if targetEnvironment(simulator)
            return Self.simulatorWords(entry.name)
            #else
            return LanguageHost.shared.couldFit(entry) ? nil : Self.tooBig(entry.name)
            #endif
        }
        guard let entry = entry(of: id) else { return "That model is not on this \(ThisDevice.name) any more." }
        if let words = obstacle(entry) { return words }
        return switch present(id).last?.state.phase {
        case .fetching, .checking: "\(entry.name) is still downloading."
        case .paused: "The download of \(entry.name) is paused."
        case .damaged: "The files of \(entry.name) are damaged. Download it again to use it."
        default: "\(entry.name) is not on this \(ThisDevice.name) any more."
        }
    }

    static func simulatorWords(_ name: String) -> String { "\(name) cannot answer in the simulator. It needs an iPhone or an iPad." }
    static func updateWords(_ name: String) -> String { "\(name) needs a newer Rev0. Update the app to use it." }
    private static func tooBig(_ name: String) -> String { "This \(ThisDevice.name) does not have enough memory for \(name)." }

    /// Why it is of no use to download it here.
    private func obstacle(_ entry: DeviceModelEntry) -> String? {
        let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String).flatMap(Int.init) ?? 0
        if entry.needs.build > build { return Self.updateWords(entry.name) }
        let parts = entry.needs.system.split(separator: ".").compactMap { Int($0) }
        let system = OperatingSystemVersion(
            majorVersion: parts.first ?? 0, minorVersion: parts.dropFirst().first ?? 0, patchVersion: parts.dropFirst(2).first ?? 0
        )
        if !ProcessInfo.processInfo.isOperatingSystemAtLeast(system) {
            return "\(entry.name) needs a newer iOS. Update this \(ThisDevice.name) to use it."
        }
        return LanguageHost.shared.couldFit(entry) ? nil : Self.tooBig(entry.name)
    }

    private func present(_ id: String) -> [ModelRecord] {
        records.filter { $0.entry.id == id && $0.state.phase != .absent }.sorted { $0.entry.revision < $1.entry.revision }
    }

    private func ready(_ id: String) -> ModelRecord? { present(id).last { $0.state.phase == .ready } }

    // MARK: - Rows

    /// The state of a model and what can be done about it.
    /// - Parameter about: What it is good for, where the list does not say.
    func row(of id: String, about: String? = nil) -> Row? {
        guard let entry = entry(of: id) else { return nil }
        let isReady = ready(id) != nil
        // An update on its way is the news. The revision it replaces goes on answering.
        guard let record = present(id).last else {
            if let words = obstacle(entry) { return Row(entry: entry, words: words) }
            let good = entry.description ?? about ?? "For simple shapes and changing sizes."
            return Row(entry: entry, words: "\(good) \(Self.size(entry.bytes)) to download.", actions: [.download])
        }
        var row = Row(entry: record.entry, words: "", isReady: isReady)
        let (total, here) = (record.entry.bytes, self.here(record))
        let progress = "\(Self.size(here)) of \(Self.size(total))"
        switch record.state.phase {
        case .fetching:
            row.share = Double(here) / Double(max(1, total))
            switch connection {
            case .none: (row.words, row.actions) = ("Waiting for a connection. \(progress) so far.", [.pause])
            case .costly where !record.state.mobileData:
                (row.words, row.actions) = ("Waiting for Wi-Fi. \(progress) so far.", [.pause, .useMobileData])
            default: (row.words, row.actions) = ("Downloading, \(progress)", [.pause])
            }
        case .checking: row.words = "Checking the download"
        case .paused:
            switch record.state.hold {
            case .mobileData:
                row.words = "Download \(Self.size(total - here)) over mobile data? Your carrier may charge for it."
                row.actions = [.useMobileData, .waitForWifi]
            case .space:
                row.words = "Not enough space on this \(ThisDevice.name). \(row.entry.name) needs \(Self.size(total - here)) more. Free some space and try again."
                row.actions = [.retry, .delete]
            case .failed: (row.words, row.actions) = ("The download did not finish. What arrived is kept.", [.retry, .delete])
            case .asked, .none: (row.words, row.actions) = ("Paused at \(progress).", [.resume, .delete])
            }
        case .ready:
            if let newer = listed.first(where: { $0.id == id && $0.listed && $0.revision > record.entry.revision }), obstacle(newer) == nil {
                (row.words, row.actions) = ("Ready. A newer version is available, \(Self.size(newer.bytes)).", [.update, .delete])
            } else {
                (row.words, row.actions) = ("Ready. Uses \(Self.size(total)) on this \(ThisDevice.name).", [.delete])
            }
        case .damaged: (row.words, row.actions) = ("Its files are damaged. Download it again to use it.", [.again, .delete])
        case .removing, .absent: row.words = "Deleting"
        }
        return row
    }

    /// Bytes on this device: the files that were checked, and what there is of the one in hand.
    private func here(_ record: ModelRecord) -> Int64 {
        let kept = record.entry.files.prefix(Int(record.state.kept)).reduce(0) { $0 + $1.bytes }
        return min(record.entry.bytes, kept + record.received)
    }

    /// As the system's own storage list counts.
    static func size(_ bytes: Int64) -> String {
        // From where it would be rounded to 1000 MB.
        bytes >= 999_500_000
            ? "\((Double(bytes) / 1_000_000_000).formatted(.number.precision(.fractionLength(1)))) GB"
            : "\((Double(bytes) / 1_000_000).formatted(.number.precision(.fractionLength(0)))) MB"
    }

    // MARK: - What the person asks for

    func perform(_ action: Action, on id: String) { send(.tapped(action, id)) }

    /// A model would not load. Look whether its files are still there.
    func inspect(_ id: String) { send(.inspect(id)) }

    /// The text of a model's licence, from its folder or from where its files are.
    func licence(of entry: DeviceModelEntry) async -> String? {
        guard let file = entry.files.first(where: { $0.path == entry.licence.file }), file.bytes < 1 << 20 else { return nil }
        let local = entry.place.folder.appending(path: file.path)
        let isHere = records.contains { $0.place == entry.place && $0.state.phase == .ready }
        let address = isHere ? local : Configuration.files.appending(path: "blobs/sha256/\(file.sha256)")
        guard let (data, response) = try? await URLSession.shared.data(from: address),
              (response as? HTTPURLResponse).map({ $0.statusCode == 200 }) ?? isHere
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - The line

    /// Go on where the last run of the app ended.
    private func takeUp() async {
        // A transfer nobody waits for any more is ended here.
        var running: Set<TransferLabel> = []
        for task in await session.allTasks {
            guard let label = TransferLabel(task),
                  let index = records.firstIndex(where: { $0.place == label.place && $0.state.epoch == label.epoch && $0.state.phase == .fetching })
            else {
                task.cancel()
                continue
            }
            running.insert(label)
            records[index].received = task.countOfBytesReceived
        }
        for record in records {
            if record.state.phase == .ready, await !store.isWhole(record.entry) { await step(record.place, .spoiled) }
            let effect = installRunning(state: record.state)
            if case .fetch(let file, let epoch, _, _) = effect, running.contains(TransferLabel(place: record.place, file: file, epoch: epoch)) { continue }
            await carryOut(effect, for: record.place)
        }
        // An update that was cut short between its last file and the end of the old one.
        for id in Set(records.map(\.entry.id)) { await removeOlder(id) }
    }

    private func handle(_ message: Message) async {
        isBusy = true
        defer { isBusy = false }
        switch message {
        case .connection(let now):
            let wasConnected = isConnected
            connection = now
            if !wasConnected, isConnected { onConnected?() }
        case .report(.step(let place, let event)): await step(place, event)
        case .report(.progress(let label, let bytes)):
            // A megabyte at a time is often enough for the eye.
            guard let index = records.firstIndex(where: { $0.place == label.place }), records[index].state.epoch == label.epoch,
                  abs(bytes - records[index].received) >= 1_000_000
            else { return }
            records[index].received = bytes
        case .report(.caughtUp): isCaughtUp = true
        case .inspect(let id):
            if let record = ready(id), await !store.isWhole(record.entry) { await step(record.place, .spoiled) }
        case .tapped(let action, let id): await carryOut(action, on: id)
        }
    }

    private func carryOut(_ action: Action, on id: String) async {
        switch action {
        case .download, .update, .again:
            // Damaged files of a model that is not listed any more can still be fetched again.
            guard let entry = listed.first(where: { $0.id == id && $0.isSupported }) ?? present(id).last?.entry, obstacle(entry) == nil else { return }
            if let index = records.firstIndex(where: { $0.place == entry.place }) {
                records[index].entry = entry
            } else {
                records.append(ModelRecord(entry: entry, state: installInitial()))
            }
            await step(entry.place, .start(files: UInt32(entry.files.count), room: await hasRoom(entry.place), wifi: isFree))
            // Of a revision that never became ready nothing is worth keeping.
            for old in present(id) where old.place != entry.place && old.state.phase != .ready { await step(old.place, .remove) }
        case .resume, .retry, .waitForWifi, .useMobileData, .pause:
            guard let place = present(id).last?.place else { return }
            switch action {
            case .pause: await step(place, .pause)
            case .useMobileData: await step(place, .allowMobileData(room: await hasRoom(place)))
            // To wait for Wi-Fi, the transfer starts and the system holds it until there is some.
            default: await step(place, .resume(room: await hasRoom(place), wifi: action == .waitForWifi || isFree))
            }
        case .delete:
            LanguageHost.shared.forget(id)
            for record in present(id) { await step(record.place, .remove) }
        }
    }

    /// Whether a transfer may start without asking. Without any connection it waits for one, and mobile data stays off.
    private var isFree: Bool { connection != .costly }

    private func hasRoom(_ place: ModelPlace) async -> Bool {
        // Not knowing how much is free is no reason to refuse.
        guard let record = record(place), let free = await store.free() else { return true }
        return RevZeroCore.hasRoom(free: free, remaining: UInt64(max(0, record.entry.bytes - here(record))))
    }

    private func record(_ place: ModelPlace) -> ModelRecord? { records.first { $0.place == place } }

    /// Take one step, write it down, then do what it asks for.
    private func step(_ place: ModelPlace, _ event: InstallEvent) async {
        guard let index = records.firstIndex(where: { $0.place == place }) else { return }
        let before = records[index].state
        let step = installStep(state: before, event: event)
        guard step.state != before || step.effect != .none else { return }
        records[index].state = step.state
        if step.state.kept != before.kept { records[index].received = 0 }
        if step.state.phase != .absent {
            do { try await store.save(records[index]) } catch { log.error("Not written down: \(error, privacy: .public)") }
        }
        await carryOut(step.effect, for: place)
    }

    private func carryOut(_ effect: InstallEffect, for place: ModelPlace) async {
        guard let record = record(place) else { return }
        switch effect {
        case .none: break
        case .fetch(let file, let epoch, let mobileData, let fresh):
            await end(place, keeping: !fresh)
            guard record.entry.files.indices.contains(Int(file)) else { return }
            if fresh {
                await store.clear(file, of: place)
            } else if await store.hasArrived(file, of: place) {
                return send(.report(.step(place, .arrived(epoch: epoch))))
            }
            let rest = fresh ? nil : await store.takeRest(file, of: place)
            if rest == nil, let index = records.firstIndex(where: { $0.place == place }) { records[index].received = 0 }
            ModelDownloads.start(
                TransferLabel(place: place, file: file, epoch: epoch), hash: record.entry.files[Int(file)].sha256,
                mobileData: mobileData, rest: rest, in: session
            )
        case .check(let file, let epoch):
            await end(place, keeping: false)
            checks[place] = Task { [send, entry = record.entry] in
                let matches = await ModelStore.check(file, of: entry)
                send(.report(.step(place, .checked(epoch: epoch, matches: matches))))
            }
        case .stop: await end(place, keeping: true)
        case .finish:
            await store.tidy(place)
            checks[place] = nil
            log.info("\(place.id, privacy: .public) \(place.revision) is ready")
            await removeOlder(place.id)
        case .delete:
            await end(place, keeping: false)
            await store.delete(place)
            await step(place, .removed)
        }
    }

    /// End whatever is under way for a model.
    private func end(_ place: ModelPlace, keeping: Bool) async {
        checks[place]?.cancel()
        checks[place] = nil
        for task in await session.allTasks {
            guard let label = TransferLabel(task), label.place == place else { continue }
            guard keeping, let task = task as? URLSessionDownloadTask else {
                task.cancel()
                continue
            }
            if let rest = await task.cancelByProducingResumeData() { await store.keepRest(rest, label.file, of: place) }
        }
    }

    /// Once a revision is ready the ones before it go. A copy of one in memory answers until it is next unloaded.
    private func removeOlder(_ id: String) async {
        guard let newest = ready(id)?.entry.revision else { return }
        for old in present(id) where old.entry.revision < newest { await step(old.place, .remove) }
    }

    /// The system started the app because transfers ended. Returns once the next ones are on their way, so that a
    /// download of several files goes on while the app is away.
    func catchUp() async {
        for _ in 0..<200 {
            try? await Task.sleep(for: .milliseconds(100))
            if Task.isCancelled || isCaughtUp && !isBusy && !records.contains(where: { $0.state.phase == .checking }) { break }
        }
        isCaughtUp = false
    }

    #if DEBUG
    /// Show models in given states, for the photographs. Nothing is fetched or written.
    func pose(_ poses: [ModelRecord], listed: [DeviceModelEntry], connection: Connection = .wifi) async {
        monitor.cancel()
        line?.cancel()
        // What it began would go on with the posed models, and find no files.
        await line?.value
        checkedAt = .distantFuture
        (records, self.listed, self.connection, hasList) = (poses, listed, connection, true)
    }
    #endif
}
