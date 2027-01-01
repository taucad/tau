import Foundation
import Metal
import os
import RevZeroCore

/// The tests of every project that is open or worked on: what a model needs, what stands, and what runs.
///
/// Which tests there are, how each stands and what is due is the core's (`core/src/verify`). This hands it the meshes, the
/// studies and the wishes of a project, one project at a time and off the main thread.
@MainActor
final class ProjectTests: TestBench {
    private weak var app: AppModel?
    private var rooms: [UUID: TestRoom] = [:]

    init(app: AppModel) { self.app = app }

    /// Fills the page of checks and the assistant's turns.
    static func open(in app: AppModel) {
        let tests = ProjectTests(app: app)
        app.tests = tests
        ChecksDesk.makeSource = { document in
            let id = document.id
            return OpenChecks(room: tests.room(of: id)) { [weak document] in
                guard let document else { return nil }
                return tests.asked(await document.studyTexts(), of: document.about, picked: document.picked)
            }
        }
    }

    /// Results are the app's own. They are no files of the project, because whoever can write a result can write a pass (D551).
    nonisolated static func folder(of id: UUID) -> URL {
        URL.applicationSupportDirectory.appending(path: "Tested/\(id.uuidString)", directoryHint: .isDirectory)
    }

    private func room(of id: UUID) -> TestRoom {
        if let room = rooms[id] { return room }
        let room = TestRoom(folder: Self.folder(of: id))
        rooms[id] = room
        return room
    }

    private func asked(_ studies: [String: String], of project: Project, picked: [String: PartWay]) -> AskedTests {
        AskedTests(
            ways: Ways(design: app?.rule(of: project) ?? (project.design ?? .realistic).rule, picked: picked), isAssembly: project.isAssembly,
            studies: studies.sorted { $0.key < $1.key }.map { AskedTests.File(path: $0.key, text: $0.value) }
        )
    }

    func forget(_ project: UUID) {
        rooms[project] = nil
        try? FileManager.default.removeItem(at: Self.folder(of: project))
    }

    // MARK: - For the assistant

    func checklist(of now: ModelPage.Reading, on page: ModelPage) async -> Checklist? {
        guard let scene = await page.still(of: now)?.scene else { return nil }
        let room = room(of: page.id)
        let list = await room.list(asked(await page.studies(in: now), of: now.project, picked: now.plain.picked), scene)
        // A study may have changed while the shapes stayed, and the page looks at the same project.
        await room.tellAll()
        return list
    }

    func run(_ tests: [NeededTest], of now: ModelPage.Reading, on page: ModelPage) async {
        guard let scene = await page.still(of: now)?.scene else { return }
        await room(of: page.id).run(tests, on: scene)
    }

    func file(_ told: StudyTold, took: Duration, for project: UUID) async { await room(of: project).file(told, took: took) }
}

/// What a project asks of its model, beside the shapes.
nonisolated struct AskedTests: Sendable {
    struct File: Hashable, Sendable {
        var path: String
        var text: String
    }

    var ways: Ways
    var isAssembly: Bool
    var studies: [File]
}

private nonisolated extension TestPiece {
    init(_ one: Instance, mesh: NamedMesh) {
        self.init(part: one.name, within: one.within, mesh: mesh, transform: one.transform, material: one.material, made: one.made)
    }
}

/// The checks of the project on the screen, for its page.
nonisolated struct OpenChecks: ChecksSource {
    let room: TestRoom
    let asked: @MainActor @Sendable () async -> AskedTests?

    func answers(on scene: ModelScene) -> AsyncStream<ChecksAnswer> {
        AsyncStream { continuation in
            let id = UUID()
            let work = Task {
                await room.listen(id, continuation, scene, asked)
                // A slider that is being dragged makes a scene for each step, and only the one it rests on is tested.
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                await room.runQuick(on: scene, asked)
            }
            continuation.onTermination = { _ in
                work.cancel()
                Task { await room.leave(id) }
            }
        }
    }

    func run(_ ids: [String]) async { await room.run(ids) }
    func stop(_ id: String) async { await room.stop(id) }
    func setAside(_ id: String, _ isAside: Bool) async throws { try await room.setAside(id, isAside) }
    func outcome(of id: String, on scene: ModelScene) async throws -> CheckOutcome { try await room.outcome(of: id, on: scene) }
    func answer(to test: ListedTest, on scene: ModelScene) async -> StudyAnswer? { await room.answer(to: test, on: scene) }
}

/// The tests of one project, one after another on a thread of their own: a comparison of two parts can take a second.
actor TestRoom {
    private struct Listener {
        var tell: AsyncStream<ChecksAnswer>.Continuation
        var scene: ModelScene
        var asked: @MainActor @Sendable () async -> AskedTests?
    }

    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.tests", qos: .utility)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    /// `nil` when the disk has no room for it. Then no test has a result, and none runs.
    private let record: TestRecord?
    private var names: [UInt64: NamedMesh] = [:]
    private var listeners: [UUID: Listener] = [:]
    /// Those that run or wait, by id.
    private var running: Set<String> = []
    private var stopped: Set<String> = []
    /// The study that is being worked out.
    private var underWay: String?

    /// Answers studies, and has what it worked out for the next one. The thread of the tests stays free while one runs.
    private let desk: StudyDesk
    /// The core waits on it for the graphics processor, so it is none that Swift's tasks share.
    private let answers = DispatchQueue(label: "com.taucad.revzero.tests.study", qos: .utility)
    /// What a study reads of a scene. To name it, all of the meshes are read.
    private var read: [Reading: AskedStudy] = [:]
    /// The last answers with their colours, which are too large to keep all of them.
    private var seen: [(id: String, read: Data, outcome: StudyOutcome, result: TestResult)] = []
    private static let mostSeen = 3

    private struct Reading: Hashable {
        var scene: UUID
        var file: AskedTests.File
    }

    init(folder: URL) {
        desk = .onDevice()
        do {
            var folder = folder
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            // They can be worked out again.
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try folder.setResourceValues(values)
            record = try TestRecord(folder: folder.path(percentEncoded: false))
        } catch {
            Logger(subsystem: "com.taucad.revzero", category: "tests").error("Results will not be kept: \(error, privacy: .public)")
            record = nil
        }
    }

    // MARK: - The list

    func list(_ asked: AskedTests, _ scene: ModelScene) -> Checklist? {
        guard let record else { return nil }
        let pieces = pieces(of: scene)
        var parts: [String] = []
        for case let name? in pieces.map(\.part) where parts.last != name && !parts.contains(name) { parts.append(name) }
        return record.checklist(parts: parts, tests: neededTests(pieces: pieces, isAssembly: asked.isAssembly, ways: asked.ways, studies: asked.studies.compactMap { study($0, scene) }, circuits: scene.build.circuits))
    }

    /// The project's own parts, without what stands beside them.
    private func own(_ scene: ModelScene) -> [Instance] { StudyPlacedPart.places(in: scene).map { scene.build.instances[$0] } }

    private func pieces(of scene: ModelScene) -> [TestPiece] {
        own(scene).compactMap { one in
            guard let name = names[one.meshKey] ?? scene.meshes[one.meshKey].map({ meshName(mesh: $0.read()) }) else { return nil }
            names[one.meshKey] = name
            return TestPiece(one, mesh: name)
        }
    }

    /// One that cannot be read is no test. Whoever wrote it was told so then.
    private func study(_ file: AskedTests.File, _ scene: ModelScene) -> AskedStudy? {
        let reading = Reading(scene: scene.id, file: file)
        if let known = read[reading] { return known }
        guard let study = try? studyFromJson(text: file.text), let parts = try? StudyPlacedPart.looked(at: scene).parts else { return nil }
        let asked = AskedStudy(file: file.path, study: study, reads: desk.reads(study: study, parts: parts))
        if read.count > 64 { read = [:] }
        read[reading] = asked
        return asked
    }

    // MARK: - Running

    /// Runs these once each, and says after each how all of them stand.
    func run(_ tests: [NeededTest], on scene: ModelScene) async {
        guard let record else { return }
        let pieces = pieces(of: scene)
        var once: Set<String> = []
        let tests = tests.filter { once.insert($0.id).inserted }
        running.formUnion(tests.map(\.id))
        await tellAll()
        for test in tests {
            defer {
                running.remove(test.id)
                stopped.remove(test.id)
            }
            // One study at a time: another one would stop the first.
            while underWay != nil, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
            if Task.isCancelled || stopped.contains(test.id) { continue }
            // The page and the assistant can ask for the same at once, and a copy may have been tested a moment ago.
            let anew = record.checklist(parts: [], tests: [test])
            guard (anew.parts.flatMap(\.tests) + anew.questions).contains(where: \.isDueWhenAsked) else { continue }
            if case .study(let file) = test.asks {
                await answer(test, file, scene, record)
                await tellAll()
                continue
            }
            guard test.asks == .rule else { continue }
            let looked = Set(testedParts(test: test, pieces: pieces))
            let drawn = own(scene).compactMap { one -> DrawnPiece? in
                guard looked.contains(one.name), let name = names[one.meshKey], let mesh = scene.meshes[one.meshKey] else { return nil }
                return DrawnPiece(piece: TestPiece(one, mesh: name), mesh: mesh.read())
            }
            do { _ = try record.runRule(test: test, drawn: drawn, circuits: scene.build.circuits, when: UInt64(Date.now.timeIntervalSince1970)) } catch {
                Logger(subsystem: "com.taucad.revzero", category: "tests").error("\(test.id, privacy: .private) did not run: \(error, privacy: .public)")
            }
            await Task.yield()
        }
        await tellAll()
    }

    /// Works a study out, which can take a minute. The core gives no answer when the parts are not those that the name is of.
    private func answer(_ test: NeededTest, _ file: String, _ scene: ModelScene, _ record: TestRecord) async {
        underWay = test.id
        defer { underWay = nil }
        guard let now = test.now, let study = read.values.first(where: { $0.file == file && $0.reads == now })?.study else { return }
        guard let parts = try? StudyPlacedPart.looked(at: scene).parts else { return }
        let desk = desk, answers = answers, start = ContinuousClock.now
        do {
            let outcome = try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { done in
                    answers.async { done.resume(with: Result { try desk.answerOf(study: study, parts: parts, read: now) }) }
                }
            } onCancel: { desk.stop() }
            let took = (ContinuousClock.now - start) / .milliseconds(1)
            try keep(outcome, of: test.id, read: now, took: took, in: record)
        } catch {
            // One that was stopped finds nothing.
            Logger(subsystem: "com.taucad.revzero", category: "tests").error("A study did not run: \(error, privacy: .private)")
        }
    }

    /// An answer that the assistant has, for the question that it put into the project. The list finds it by the name of what it
    /// read, so an answer of another model or another question stands for nothing (D571).
    func file(_ told: StudyTold, took: Duration) async {
        guard let record, let read = told.read, let outcome = told.outcome else { return }
        do { try keep(outcome, of: told.path, read: read, took: took / .milliseconds(1), in: record) } catch {
            // It is worked out again when somebody asks.
            Logger(subsystem: "com.taucad.revzero", category: "tests").error("An answer was not kept: \(error, privacy: .public)")
        }
        await tellAll()
    }

    private func keep(_ outcome: StudyOutcome, of id: String, read: Data, took: Double, in record: TestRecord) throws {
        let result = studyResult(outcome: outcome, when: UInt64(Date.now.timeIntervalSince1970), tookMilliseconds: UInt32(took))
        try record.keep(id: id, read: read, result: result)
        seen.removeAll { $0.id == id }
        seen = [(id, read, outcome, result)] + seen.prefix(Self.mostSeen - 1)
    }

    /// A study as the project asks it now. Its limits can change while everything else that it reads stays.
    private func asks(_ id: String, on scene: ModelScene) async -> AskedStudy? {
        guard let asked = await listeners.values.first?.asked(), let file = asked.studies.first(where: { $0.path == id }) else { return nil }
        return study(file, scene)
    }

    func outcome(of id: String, on scene: ModelScene) async throws -> CheckOutcome {
        guard let asked = await asks(id, on: scene), let one = seen.first(where: { $0.id == id }), asked.reads == one.read else { throw AppError.noColors }
        return CheckOutcome(one.outcome, name: asked.study.name, of: scene, looked: StudyPlacedPart.places(in: scene), answer: StudyAnswer(asked: asked, result: one.result))
    }

    /// Only for a result of the model as it is: the record names what was read.
    func answer(to test: ListedTest, on scene: ModelScene) async -> StudyAnswer? {
        guard case .study(let file) = test.test.asks, let result = test.result, let asked = await asks(file, on: scene), asked.reads == test.read else { return nil }
        return StudyAnswer(asked: asked, result: result)
    }

    /// Those that cost next to nothing, by themselves.
    func runQuick(on scene: ModelScene, _ asked: @MainActor @Sendable () async -> AskedTests?) async {
        guard !Task.isCancelled, let asked = await asked(), let list = list(asked, scene) else { return }
        await run(list.parts.flatMap(\.tests).filter(\.isDue).map(\.test), on: scene)
    }

    func run(_ ids: [String]) async {
        guard let listener = listeners.values.first, let asked = await listener.asked(), let list = list(asked, listener.scene) else { return }
        let tests = (list.parts.flatMap(\.tests) + list.questions).filter { ids.contains($0.test.id) && $0.isDueWhenAsked }
        await run(tests.map(\.test), on: listener.scene)
    }

    func stop(_ id: String) {
        guard running.contains(id) else { return }
        stopped.insert(id)
        if id == underWay { desk.stop() }
    }

    func setAside(_ id: String, _ isAside: Bool) async throws {
        _ = try record?.setAside(id: id, isAside: isAside, by: .person)
        await tellAll()
    }

    // MARK: - Who looks

    func listen(_ id: UUID, _ tell: AsyncStream<ChecksAnswer>.Continuation, _ scene: ModelScene, _ asked: @escaping @MainActor @Sendable () async -> AskedTests?) async {
        guard !Task.isCancelled else { return }
        listeners[id] = Listener(tell: tell, scene: scene, asked: asked)
        // Names of meshes that nobody shows any more.
        let shown = Set(listeners.values.flatMap { $0.scene.meshes.keys })
        if names.count > 2 * shown.count + 1_000 { names = names.filter { shown.contains($0.key) } }
        await tellAll()
    }

    func leave(_ id: UUID) { listeners[id] = nil }

    func tellAll() async {
        for listener in listeners.values {
            guard let asked = await listener.asked(), let list = list(asked, listener.scene) else { continue }
            let colored = (list.parts.flatMap(\.tests) + list.questions).filter { one in seen.contains { $0.id == one.test.id && $0.read == one.test.now } }
            listener.tell.yield(ChecksAnswer(list: list, running: running, seen: Set(colored.map(\.test.id))))
        }
    }
}

extension ExportedFile {
    /// The model as USDZ, and over it a layer with how each part's checks stand, zipped together with the files that ask them.
    static func checked(_ document: ModelDocument) async throws -> ExportedFile {
        let model = try await document.export(.usdz)
        // The model may have changed while it was written, and then these are the checks of another one.
        guard document.checks.isCurrent, let list = document.checks.answer?.list else { throw AppError.comparing }
        let report = checksReport(list: list)
        return try await write(model: model, report: document.about.isAssembly ? report : checksByName(file: report), files: await document.studyTexts(), name: safe(document.about.name))
    }

    @concurrent private static func write(model: Data, report: ChecksFile, files: [String: String], name: String) async throws -> ExportedFile {
        let disk = FileManager.default
        let place = URL.temporaryDirectory.appending(path: "Checked", directoryHint: .isDirectory)
        // The one made before goes, so there is never more than one.
        if disk.fileExists(atPath: place.path(percentEncoded: false)) { try disk.removeItem(at: place) }
        let folder = place.appending(path: name, directoryHint: .isDirectory)
        try disk.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? disk.removeItem(at: folder) }

        let layer = try checksOverModel(file: report, name: "model.usdz", model: model)
        try model.write(to: folder.appending(path: "model.usdz"))
        try Data(layer.utf8).write(to: folder.appending(path: "checks.usda"))
        for test in report.tests {
            let path: String
            switch test.asks {
            case .study(let file), .claim(let file): path = file
            case .rule: continue
            }
            guard let text = files[path] else { continue }
            let url = folder.appending(path: path)
            try disk.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(text.utf8).write(to: url)
        }
        let url = place.appending(path: "\(name) with checks.zip")
        try DebugZip.zip(folder, to: url)
        return ExportedFile(url: url)
    }
}
