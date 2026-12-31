import Foundation
import Observation
import RevZeroCore
import os

/// Records the versions of an open project by itself, sends them, and brings in what other devices made. `Work` decides what
/// comes next, by rules that are proved (`libs/git-engine`). This does what it says and tells it how that went.
@Observable
final class VersionKeeper {
    /// Something only the person can do anything about.
    enum Trouble: Equatable {
        case full(String)
        case notAllowed(String)
        /// It is not this account's. The project stays as it is and is not sent.
        case apart

        /// For the project's settings.
        var words: String {
            switch self {
            case .full(let reason), .notAllowed(let reason): "What you change stays on this device for now. \(reason)"
            case .apart: "This project is not in the account you are signed in to. What you change stays on this device."
            }
        }
    }

    private(set) var trouble: Trouble?
    /// Two devices changed the same thing, and nobody has chosen yet. Nothing waits for the answer.
    private(set) var question: OtherVersion?

    /// Whoever is signed in, for the name in the versions.
    @ObservationIgnored var author: () -> VersionAuthor = { .nobody }
    /// Puts this device's signature on versions, and now and then its seal.
    @ObservationIgnored var signer: () -> VersionSigner = { VersionSigner() }
    /// Whether a finger is on a control or the assistant changes the model. A version then would be of something half done,
    /// and nothing may change under them.
    @ObservationIgnored var isBusy: () -> Bool = { false }
    /// Whether the model of a project can be built. What two devices changed can fit together as text and still make none.
    @ObservationIgnored var works: (Project, [ProjectFile]) async -> Bool = { _, _ in true }
    /// The files are those of another version now.
    @ObservationIgnored var onLanded: () async -> Void = {}
    /// The project was deleted on another device. `true` when something in it was never sent, so that it stays here as a
    /// project of its own.
    @ObservationIgnored var onDeleted: (Bool) -> Void = { _ in }

    private let project: UUID
    private let store: ProjectStore
    @ObservationIgnored private var work: Work?
    /// Kept because it knows which files it has read.
    @ObservationIgnored private var versions: Versions?
    @ObservationIgnored private var place: (any VersionPlace)?
    /// The cloud took no version of this device, most likely because it has a newer one.
    @ObservationIgnored private var wasRefused = false
    /// The project is not open any more. What it has is still sent, but its files are left alone: it may be open again.
    @ObservationIgnored private var isClosed = false
    @ObservationIgnored private var edits = 0
    @ObservationIgnored private var saved = 0
    /// The question that the next version answers.
    @ObservationIgnored private var answered: String?
    /// When the first and the newest version were made that have no seal yet.
    @ObservationIgnored private var unsealed: (first: ContinuousClock.Instant, newest: ContinuousClock.Instant)?
    /// This device's name on its seals, until a place does not take them.
    @ObservationIgnored private var seals: String?
    @ObservationIgnored private var sealing: Task<Void, Never>?
    @ObservationIgnored private var sendingSeals: Task<Void, Never>?
    /// How many wait for a version to show to others. The assistant can ask for one in the middle of its work, when nothing
    /// is recorded by itself. Nothing is brought in for it.
    @ObservationIgnored private var askers = 0
    /// Saves on their way to the disk.
    @ObservationIgnored private var saves = 0
    /// While files of another version are written and shown. A save then would undo them.
    @ObservationIgnored private var bringing: Task<Void, any Error>?
    @ObservationIgnored private var waiting: Task<Void, Never>?
    @ObservationIgnored private var trying: Task<Void, Never>?
    @ObservationIgnored private var running: Task<Void, Never>?
    private let log = Logger(subsystem: "com.taucad.revzero", category: "versions")

    init(of project: UUID, in store: ProjectStore) { (self.project, self.store) = (project, store) }

    // MARK: - What happens

    /// The project is not as its files have it.
    func edited() {
        edits += 1
        waiting?.cancel()
        _ = work?.after(event: .edited)
    }

    /// What the screen holds is about to be written. Returns the edit it is of, once the files may be touched.
    func willSave() async -> Int {
        while let bringing { _ = await bringing.result }
        saves += 1
        return edits
    }

    /// The files are as the project was at that edit, unless they could not be written.
    func didSave(_ edit: Int, _ isSaved: Bool) {
        saves -= 1
        guard isSaved else { return }
        saved = edit
        guard edit == edits else { return }
        _ = work?.after(event: .saved)
        recordSoon()
    }

    /// After a few quiet seconds, so that one thought is one version.
    func recordSoon() {
        waiting?.cancel()
        waiting = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            await self?.record()
        }
    }

    /// Record a version now, if there is anything to record and nobody is in the middle of something. What follows from it
    /// goes on by itself.
    func record() async {
        waiting?.cancel()
        await run(sends: false)
        if isClosed { await seal() }
        if place != nil { Task { await run(sends: true) } }
    }

    /// The person chose, and the files are as they chose. Every other device hears of it with the next version.
    func answer(_ question: OtherVersion) async {
        answered = question.version
        self.question = nil
        // There is a version to record even if they keep what is there.
        _ = work?.after(event: .edited)
        _ = work?.after(event: edits == saved ? .saved : .edited)
        await record()
    }

    /// The question as it is now, after everything that was changed since.
    func asked() async -> OtherVersion? {
        await record()
        guard let versions else { return nil }
        question = try? await Self.work { try versions.question() }
        return question
    }

    /// The files of a part as they were added, for putting it back where the scene does not remember them. This project may
    /// come from another device.
    func copies(of part: String) async -> [ProjectFile] {
        guard let versions else { return [] }
        return (try? await Self.work { try versions.copiesOf(part: part) }) ?? []
    }

    /// Send versions there from now on, and bring in what is new there. `nil` keeps them on this device.
    func use(_ place: (any VersionPlace)?) {
        self.place = place
        trouble = nil
        trying?.cancel()
        _ = work?.after(event: place == nil ? .paused : .resumed)
        if place != nil { Task { await run(sends: true) } }
    }

    /// Another device may have sent something.
    func look() async {
        guard place != nil else { return }
        _ = work?.after(event: .news)
        await run(sends: true)
    }

    /// What a link calls the project as it is now, once every change is sent. `nil` when some are not.
    func linkName() async -> String? {
        guard let versions = await sent() else { return nil }
        return try? await store.linkName(versions)
    }

    /// The version on this device that has the project as it is now. `nil` when it could not be recorded.
    func version() async -> String? {
        askers += 1
        defer { askers -= 1 }
        await record()
        guard edits == saved, let versions else { return nil }
        return try? await store.version(versions)
    }

    /// The version in Tau Cloud that has the project as it is now, once every change is sent. `nil` when some are not.
    func cloudVersion() async -> String? {
        askers += 1
        defer { askers -= 1 }
        guard let versions = await sent() else { return nil }
        return try? await store.cloudVersion(versions)
    }

    /// Send what there is to send. `nil` while something newer is not saved.
    private func sent() async -> Versions? {
        await record()
        await run(sends: true)
        return edits == saved ? versions : nil
    }

    /// Bring in what others changed in a repository elsewhere. Every device of the person hears of it like of any version.
    /// Returns whether both had changed the same, so that the person is asked.
    func bring(_ news: Elsewhere) async throws -> Bool {
        await record()
        let before = running
        let next = Task {
            await before?.value
            return try await take(news)
        }
        running = Task { _ = await next.result }
        let asks = try await next.value
        if place != nil { Task { await run(sends: true) } }
        return asks
    }

    /// The project is closed.
    func stop() {
        isClosed = true
        waiting?.cancel()
        trying?.cancel()
    }

    // MARK: - What is done about it

    private func run(sends: Bool) async {
        let before = running
        let next = Task {
            await before?.value
            do {
                try await open()
                while try await step(sends: sends) {}
            } catch {
                // The files are saved, and the next version has these changes too.
                log.error("Versions stopped: \(error, privacy: .public)")
            }
        }
        running = next
        await next.value
    }

    /// The app may have ended in the middle of something. That is finished first.
    private func open() async throws {
        guard work == nil else { return }
        // It may be deleted by now, and this would make its folder again.
        guard await store.has(project) else { throw CocoaError(.fileNoSuchFile) }
        let versions = try await store.versions(of: project)
        let work = try await beginning(versions)
        if place != nil { _ = work.after(event: .resumed) }
        (self.versions, self.work) = (versions, work)
        question = try await Self.work { try versions.question() }
    }

    /// How things stand, from what is on the disk and what is not there yet.
    private func beginning(_ versions: Versions) async throws -> Work {
        let work = Work(isLanding: try versions.isLanding(), isAhead: try versions.isAhead(), hasChanges: try await store.hasChanges(versions))
        if edits != saved { _ = work.after(event: .edited) }
        return work
    }

    /// Do the next thing. Returns whether there may be another.
    private func step(sends: Bool) async throws -> Bool {
        guard let work, let versions else { return false }
        let isBusy = isBusy()
        switch work.after(event: isBusy && askers == 0 ? .busyBegan : .busyEnded) {
        case .nothing: return false
        case .noteTarget where isBusy, .writeFiles where isBusy: return false
        case .record:
            let edit = edits
            if try await store.record(in: versions, by: author(), signing: signer(), answering: answered) { recorded() }
            answered = nil
            // Something newer may be in the files by now.
            if edit == edits { _ = work.after(event: .recorded) }
            return edit == edits
        case .noteTarget where isClosed, .writeFiles where isClosed, .fetch where isClosed: return false
        case .noteTarget, .writeFiles:
            var isWhole = false
            if let (project, files) = try await store.together(in: versions, by: author()) { isWhole = await !works(project, files) }
            // It goes on once that save is there, and a project that was closed meanwhile is left alone.
            guard saves == 0, !isClosed else { return false }
            let bringing = Task {
                defer { self.bringing = nil }
                guard let landed = try await store.bring(in: versions, by: author(), signing: signer(), whole: isWhole) else {
                    // Something is in the files that no version has yet. That comes first.
                    if edits == saved { _ = work.after(event: .edited) }
                    _ = work.after(event: edits == saved ? .saved : .edited)
                    return
                }
                _ = work.after(event: .targetNoted)
                await onLanded()
                _ = work.after(event: landed.isMerge ? .landedMerge : .landed)
            }
            self.bringing = bringing
            try await bringing.value
            // One that brings both together was made here.
            if try versions.isAhead() { recorded() }
            question = try await Self.work { try versions.question() }
            return true
        case .send, .fetch:
            guard sends, let place else { return false }
            return await exchange(with: place, versions, work)
        }
    }

    private func take(_ news: Elsewhere) async throws -> Bool {
        try await open()
        // What an earlier stop left is finished first, and what somebody is in the middle of is left alone.
        while try await step(sends: false) {}
        guard let versions, !isClosed, !isBusy(), saves == 0, edits == saved else { throw GitHubProjectError.busy }
        var isWhole = false
        if let (project, files) = try await store.together(news, in: versions, by: author()) { isWhole = await !works(project, files) }
        guard !isClosed, !isBusy(), saves == 0, edits == saved else { throw GitHubProjectError.busy }
        let bringing = Task {
            defer { self.bringing = nil }
            let clashes = try await store.bring(news, in: versions, by: author(), signing: signer(), whole: isWhole)
            await onLanded()
            return clashes
        }
        self.bringing = Task { _ = try await bringing.value }
        let clashes = try await bringing.value
        // What comes next follows from what is on the disk now, as when the project was opened.
        work = nil
        try await open()
        recorded()
        return clashes > 0 && question != nil
    }

    private func exchange(with place: any VersionPlace, _ versions: Versions, _ work: Work) async -> Bool {
        let isSending = work.now() == .send
        _ = work.after(event: isSending ? .sendStarted : .fetchStarted)
        do {
            _ = work.after(event: try await isSending ? send(to: place, versions) : fetch(from: place, versions))
            trouble = nil
            return true
        } catch {
            _ = work.after(event: isSending ? .sendLost : .fetchFailed)
            switch error as? PlaceError {
            case .later(let wait): tryAgain(after: wait)
            case .full(let words): pause(.full(words))
            case .notAllowed(let words): pause(.notAllowed(words))
            case .unknown: pause(.apart)
            case .deleted: await wasDeleted()
            // Only said of what is shown to others.
            case .refused: tryAgain(after: .seconds(30))
            // No connection, or an answer that makes no sense.
            case nil:
                log.notice("Not exchanged: \(error, privacy: .public)")
                tryAgain(after: .seconds(30))
            }
            return false
        }
    }

    private func send(to place: any VersionPlace, _ versions: Versions) async throws -> WorkEvent {
        guard let sending = try await Self.work({ try versions.send() }) else { return .sendDone }
        guard let answer = try await place.ask(.receive, sending.body) else { throw PlaceError.unknown }
        switch try readSent(answer: answer) {
        case .done:
            try versions.sent(version: sending.version)
            await sendSeals()
            return .sendDone
        case .refused(let words):
            log.notice("Not taken: \(words, privacy: .public)")
            wasRefused = true
            return .sendRefused
        }
    }

    private func fetch(from place: any VersionPlace, _ versions: Versions) async throws -> WorkEvent {
        let hasNews = wasRefused
        wasRefused = false
        guard try await versions.fetch(from: place, hasNews: hasNews) else { return .fetchedNothing }
        return try await Self.work { try versions.isBehind() } ? .fetchedNewer : .fetchedNothing
    }

    /// The project was deleted on another device.
    func wasDeleted() async {
        pause(.apart)
        do {
            guard await store.has(project) else { return }
            let versions = try await store.versions(of: project)
            // From the disk again: what was sent and what was only going to be are different things now.
            let stays = try await beginning(versions).staysAfterDeletion()
            if stays {
                try versions.leaveCloud()
                // It starts again as one that was never sent.
                (work, self.versions, place) = (nil, nil, nil)
            }
            onDeleted(stays)
        } catch {
            log.error("Kept, although it was deleted: \(error, privacy: .public)")
        }
    }

    // MARK: - Seals

    private func recorded() {
        unsealed = (unsealed?.first ?? .now, .now)
        sealing?.cancel()
        guard !isClosed else { return }
        sealing = Task { [weak self] in
            // Long work without a pause gets one with a version in between.
            await self?.seal()
            do { try await Task.sleep(for: .seconds(sealPause())) } catch { return }
            await self?.seal()
        }
    }

    /// Put a seal on the newest version, if it is time.
    private func seal() async {
        guard let unsealed, let versions, let make = signer().seal else { return }
        let ago = { (time: ContinuousClock.Instant) in UInt64(max(0, time.duration(to: .now).components.seconds)) }
        guard isSealDue(first: ago(unsealed.first), newest: ago(unsealed.newest), isClosing: isClosed) else { return }
        // Now, so that nobody makes a second one meanwhile, and a version recorded meanwhile still gets its own.
        self.unsealed = nil
        do {
            seals = try await Self.work { try make(versions) }
            await sendSeals()
        } catch {
            self.unsealed = (unsealed.first, self.unsealed?.newest ?? unsealed.newest)
            // The versions have signatures of their own, and the next seal is over all of them.
            log.error("Not sealed: \(error, privacy: .public)")
        }
    }

    /// Seals follow the versions they are on. A place that takes none has the versions all the same.
    /// One sending waits for the one before it, and then has nothing to do if that sent the newest.
    private func sendSeals() async {
        let before = sendingSeals
        let next = Task {
            await before?.value
            await sendNewestSeal()
        }
        sendingSeals = next
        await next.value
    }

    private func sendNewestSeal() async {
        guard let place, let versions, let device = seals else { return }
        do {
            guard let sending = try await Self.work({ try versions.sendSeal(device: device) }), let answer = try await place.ask(.receive, sending.body) else { return }
            switch try readSent(answer: answer) {
            case .done: try versions.sealSent(device: device, seal: sending.version)
            case .refused(let words):
                // It may have taken an earlier seal whose answer was lost. This one then goes after that.
                if let branches = try await place.ask(.upload, nil), try await Self.work({ try versions.sealFound(device: device, answer: branches) }) {
                    return await sendNewestSeal()
                }
                log.notice("No seals there: \(words, privacy: .public)")
                seals = nil
            }
        } catch { log.notice("Seal not sent: \(error, privacy: .public)") }
    }

    private func pause(_ trouble: Trouble) {
        self.trouble = trouble
        _ = work?.after(event: .paused)
    }

    private func tryAgain(after wait: Duration) {
        guard !isClosed else { return }
        trying?.cancel()
        trying = Task { [weak self] in
            do { try await Task.sleep(for: wait) } catch { return }
            await self?.run(sends: true)
        }
    }

    @concurrent private static func work<Value: Sendable>(_ body: @Sendable () throws -> Value) async throws -> Value { try body() }
}

/// This device's keys at work. Without them versions are as good, so a key that fails stops nothing.
nonisolated struct VersionSigner: Sendable {
    /// Takes a version's content and gives it back with a signature.
    var sign: @Sendable (Data) -> Data = { $0 }
    /// Puts a seal on the newest version and returns the name of the device.
    var seal: (@Sendable (Versions) throws -> String)?
}

extension VersionAuthor {
    /// For versions made before anybody signed in.
    static var nobody: VersionAuthor { VersionAuthor(name: "Rev0", mail: "rev0@localhost", zone: here) }

    /// A version goes wherever the project goes, so it never has the person's own address.
    init(_ account: Account) {
        guard account.isSignedIn, let id = account.id else {
            self = .nobody
            return
        }
        // Somebody without a name has their address in its place.
        let name = account.name == account.email ? nil : account.name
        self.init(name: name ?? "Rev0", mail: "\(id)@users.noreply.tau.new", zone: Self.here)
    }

    private static var here: Int16 { Int16(clamping: TimeZone.current.secondsFromGMT() / 60) }
}

nonisolated extension Versions {
    /// Get the cloud's newest version and what it needs with one request, which only Tau's own server knows.
    @concurrent private func fetchAtOnce(from place: any VersionPlace) async throws -> Bool {
        guard let answer = try await place.ask(.upload, askNewest()), let newest = try readNewest(answer: answer) else { return false }
        if try !has(version: newest) { try takeIn(newest: newest, answer: answer) }
        return true
    }

    /// Get the cloud's newest version and what it needs. Returns whether there is one.
    /// `hasNews` says that it is probably not here yet: it then comes with the first answer.
    @concurrent func fetch(from place: any VersionPlace, hasNews: Bool = false) async throws -> Bool {
        // A server that does not know this request answers with an error. It is asked in Git's way, as after any other failure.
        if hasNews, (try? await fetchAtOnce(from: place)) == true { return true }
        guard let answer = try await place.ask(.upload, nil), let newest = try readNewest(answer: answer) else { return false }
        if try !has(version: newest) {
            guard let pack = try await place.ask(.upload, ask(newest: newest)) else { return false }
            try takeIn(newest: newest, answer: pack)
        }
        return true
    }
}

/// Each of these is one step for the files of a project: nothing is saved in the middle of one.
extension ProjectStore {
    func versions(of id: UUID) throws -> Versions { try Versions(folder: folder(id).path(percentEncoded: false)) }

    /// Whether the disk has not taken the newest save of these files yet. Nothing is landed then: that save would write over it.
    private func lags(_ versions: Versions) -> Bool {
        let folder = URL(filePath: versions.folder(), directoryHint: .isDirectory)
        return UUID(uuidString: folder.lastPathComponent).map { isUnwritten(.project($0)) } ?? false
    }

    /// Make a version of a project's files, unless the newest is the same. Returns whether there was one to make.
    func record(in versions: Versions, by author: VersionAuthor, signing signer: VersionSigner, answering question: String? = nil) throws -> Bool {
        // A version has what the person sees, and not what the disk still has of before.
        guard !lags(versions), let prepared = try versions.prepare(author: author, now: Self.now, answers: question) else { return false }
        _ = try versions.finish(commit: signer.sign(prepared.content))
        return true
    }

    /// How many parts of its own a project has, in words, or `nil` without any.
    func ownParts(of id: UUID) -> String? { ownPartsSaid(folder: folder(id).path(percentEncoded: false)) }

    /// The project's own parts as its newest version has them, for another project.
    func partsSource(of id: UUID, named name: String, as project: String) throws -> PartsSource {
        try versions(of: id).partsSource(name: name, project: project)
    }

    /// Whether the files are not as the newest version has them. In the middle of a landing they are, as far as anybody made
    /// them.
    func hasChanges(_ versions: Versions) throws -> Bool {
        if lags(versions) { return true }
        if try versions.isLanding() { return false }
        return try versions.prepare(author: VersionAuthor(name: "", mail: "", zone: 0), now: Self.now, answers: nil) != nil
    }

    /// Bring together what this device and the others made, note it, and write its files. `nil` when some file is not in a
    /// version yet, which would be lost. `whole` takes the others' as it is and asks about everything of this device.
    func bring(in versions: Versions, by author: VersionAuthor, signing signer: VersionSigner, whole: Bool) throws -> Landed? {
        guard !lags(versions) else { return nil }
        if try !versions.isLanding() {
            guard try versions.prepare(author: author, now: Self.now, answers: nil) == nil else { return nil }
            switch try versions.meet(whole: whole, author: author, now: Self.now) {
            case .nothing, .take: try versions.note(merge: nil)
            case .merge(let content, _): try versions.note(merge: signer.sign(content))
            }
        }
        return try versions.land()
    }

    /// The same with what others changed in a repository elsewhere. Returns how many changes of this device are asked about.
    func bring(_ news: Elsewhere, in versions: Versions, by author: VersionAuthor, signing signer: VersionSigner, whole: Bool) throws -> Int {
        guard !lags(versions), try !versions.isLanding(), try versions.prepare(author: author, now: Self.now, answers: nil) == nil else { throw GitHubProjectError.busy }
        guard case .merge(let content, let clashes) = try versions.meetElsewhere(news: news, whole: whole, author: author, now: Self.now) else { return 0 }
        try versions.note(merge: signer.sign(content))
        _ = try versions.land()
        return clashes.count
    }

    /// The project as `bring` would make it, if that is something no device has seen yet.
    func together(_ news: Elsewhere? = nil, in versions: Versions, by author: VersionAuthor) throws -> (Project, [ProjectFile])? {
        guard try !versions.isLanding() else { return nil }
        let meeting = try news.map { try versions.meetElsewhere(news: $0, whole: false, author: author, now: Self.now) } ?? versions.meet(whole: false, author: author, now: Self.now)
        guard case .merge(let content, _) = meeting else { return nil }
        return try with(versions.wouldChange(content: content), in: URL(filePath: versions.folder(), directoryHint: .isDirectory))
    }

    /// The project as the other device would have it.
    func other(_ question: OtherVersion, of id: UUID) throws -> (Project, [ProjectFile]) { try with(question.files, in: folder(id)) }

    /// A project with other files, read as any project is, from a copy that is gone afterwards.
    private func with(_ others: [OtherFile], in folder: URL) throws -> (Project, [ProjectFile]) {
        let files = FileManager.default
        let copy = files.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try files.createDirectory(at: copy, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: copy) }
        for item in try files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) where ![".git", ProjectStore.scene].contains(item.lastPathComponent) {
            try files.copyItem(at: item, to: copy.appending(path: item.lastPathComponent))
        }
        try put(others, in: copy)
        return (try ProjectParts.read(copy), try Self.modelFiles(in: copy))
    }

    private func put(_ others: [OtherFile], in folder: URL) throws {
        for file in others {
            let place = folder.appending(path: file.path)
            if let bytes = file.bytes { try ProjectParts.write(bytes, to: place) } else { try ProjectParts.remove(place) }
        }
    }

    /// Write files of the other version that no text field can hold, such as a finished part.
    func put(_ others: [OtherFile], in id: UUID) throws {
        // What is still to be written would write over them later.
        if isUnwritten(.project(id)) { throw CocoaError(.fileWriteUnknown) }
        try put(others, in: folder(id))
    }

    /// The app ended while it wrote the files of another version. They are written now, before anything reads them.
    func finishLanding(_ folder: URL) {
        let folder = folder.path(percentEncoded: false)
        guard FileManager.default.fileExists(atPath: "\(folder)/.git/rev0-target") else { return }
        do { _ = try Versions(folder: folder).land() } catch { log.error("Not finished: \(error, privacy: .public)") }
    }

    /// What a link calls a project that is not open.
    func linkName(of id: UUID) throws -> String? { has(id) ? try linkName(versions(of: id)) : nil }

    /// `nil` as well while something is in the files that no version has.
    func linkName(_ versions: Versions) throws -> String? { try hasChanges(versions) ? nil : versions.linkName() }

    func version(_ versions: Versions) throws -> String? { try hasChanges(versions) ? nil : versions.newest() }

    func cloudVersion(_ versions: Versions) throws -> String? { try hasChanges(versions) ? nil : versions.cloudVersion() }

    /// The project and its files as they are on the disk.
    func again(_ id: UUID) throws -> (Project, [ProjectFile]) {
        let project = try unwrittenProject(id)?.project ?? ProjectParts.read(folder(id))
        return (project, try files(of: project))
    }

    /// Whether a project of this device is there, readable or not.
    func has(_ id: UUID) -> Bool {
        let folder = folder(id)
        return [ProjectParts.record, ProjectParts.former].contains { FileManager.default.fileExists(atPath: folder.appending(path: $0).path(percentEncoded: false)) }
    }

    /// The names in the cloud that projects of this device have, also of those that cannot be read.
    func names() -> Set<String> {
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        return Set(folders.compactMap { UUID(uuidString: $0.lastPathComponent) }.filter(has).map { TauPlace.id(of: $0) })
    }

    /// Bring a project here that another device made. It is one of this device's only once its record is there, so what
    /// stops before that is done again.
    nonisolated func download(_ project: CloudProject, from place: any VersionPlace, of account: String) async throws -> Project {
        guard await !has(project.here) else { return try await again(project.here).0 }
        let versions = try await versions(of: project.here)
        guard try await versions.fetch(from: place, hasNews: true) else { throw DownloadError.empty }
        return try await arrive(project, versions, of: account)
    }

    private func arrive(_ project: CloudProject, _ versions: Versions, of account: String) throws -> Project {
        let folder = folder(project.here)
        // The core writes the files before it says anything about them.
        var record: Project
        switch try versions.arrive() {
        case .opens(let name, let start): record = Project(name: name, entry: start)
        case .refused(let file, let fault): throw DownloadError.refused(file, fault)
        }
        record.id = project.here
        (record.createdAt, record.updatedAt) = (project.changed, project.changed)
        (record.cloudAccount, record.cloudProject) = (account, project.id)
        try ProjectParts(record, in: folder).write(.record)
        return try ProjectParts.read(folder)
    }

    private static var now: UInt64 { UInt64(max(0, Date.now.timeIntervalSince1970)) }
}

nonisolated enum DownloadError: LocalizedError {
    case empty, refused(String, ArrivalFault)

    var errorDescription: String? {
        switch self {
        case .empty: "Nothing of this project has been sent yet. Open it once on the device it was made on."
        case .refused(let file, .foreign): "This project now starts in “\(file)”, which is not a model that Rev0 can open. You can choose another start on tau.new."
        case .refused(let file, .missing): "This project was sent without a file that it needs: \(file)."
        case .refused(let file, .unreadable): "A file of this project cannot be read: \(file)."
        }
    }
}
