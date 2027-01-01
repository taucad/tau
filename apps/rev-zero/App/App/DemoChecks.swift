#if DEBUG
import RevZeroCore
import UIKit

/// The checks of an assembly for CI to photograph: `--demo checks`, `checks-part`, `checks-test`, `checks-held`, `checks-parts`,
/// `checks-ran`, `checks-shown`, `checks-shared` and `checks-none`. The results are made up. Which of them stand, what is due
/// and what is complete is worked out by the core as for real ones. In `checks-real` nothing is made up.
enum DemoChecks {
    static func run(_ view: String, in app: AppModel) async throws {
        if view == "checks-real" { return try await runReal(in: app) }
        let hasField = view == "checks-shown" || view == "checks-shared"
        // Before a model is there, or the page follows the app's own tests.
        let source = try MadeUpChecks(isBracket: hasField, isEmpty: view == "checks-none")
        ChecksDesk.makeSource = { _ in source }
        if hasField {
            try await app.create(named: CheckedExample.bracket.name)
            _ = await app.document?.write(["main.scad": CheckedExample.bracket.source], start: "main.scad")?.value
        } else if let example = Example.with(id: "heat-exchanger") { try await app.open(example) }
        guard let document = app.document else { throw AppError.noExample }
        await document.settled()
        let desk = document.checks
        // The screen is there already, so it is not told that there is something to follow now.
        Task { await desk.follow() }
        try await DemoTrial.until { desk.isCurrent }
        say("\(desk.said.words). \(desk.answer?.list.count.openWords ?? "Nothing is open")")
        _ = await app.go(to: view == "checks-parts" ? .parts : .model)
        try await Task.sleep(for: .seconds(1))
        switch view {
        case "checks-parts":
            for part in document.scene?.build.parts ?? [] { say("\(part.title): \(desk.count(of: part.names).map { partSign(count: $0, isCurrent: true).words } ?? "nothing")") }
        case "checks-part":
            // From the list of parts, whose sheet the page opens over.
            _ = await app.go(to: .parts)
            try await Task.sleep(for: .seconds(1))
            desk.open(document.scene?.build.parts.first { $0.names.count == 8 }?.names)
        case "checks-test":
            desk.open()
            desk.path = [.test("bolts-hold")]
        case "checks-held":
            desk.open()
            try await Task.sleep(for: .seconds(2))
            // The first row, as a list makes only those that are on the screen.
            try await DemoHold.run(on: "Weighs at most 1 kg")
        case "checks-ran": try await runDue(desk, source, document)
        case "checks-shown":
            desk.open()
            try await Task.sleep(for: .seconds(1))
            desk.show("shelf", in: app)
            try await DemoTrial.until { document.check.isShown && document.check.paint != nil }
            say("on the model: \(document.check.outcome?.name ?? "nothing"), the page is \(desk.opened == nil ? "closed" : "open")")
        case "checks-shared":
            desk.open()
            try await Task.sleep(for: .seconds(1))
            for _ in 0..<2 {
                guard let test = desk.test("shelf") else { throw AppError.noExample }
                // The way back is over before the next page comes, as it is for a finger.
                desk.path = []
                try await Task.sleep(for: .seconds(1))
                desk.share(test, in: app)
                try await DemoTrial.until { desk.busy == nil }
            }
            let reports = await app.store.reports(of: document.id)
            if let report = reports.first { say("beside it: \(try DemoReports.record(of: report))") }
            say("reports: \(reports.map { "\($0.title), \($0.pictures.count) pictures" }.joined(separator: "; ")), open: \(desk.path.count == 1)")
        default: desk.open()
        }
        try await Task.sleep(for: .seconds(2))
        await Ruler.report()
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// The app's own tests of the parts, which run by themselves.
    private static func runReal(in app: AppModel) async throws {
        guard let example = Example.with(id: "heat-exchanger") else { throw AppError.noExample }
        try await app.open(example)
        guard let document = app.document else { throw AppError.noExample }
        await document.settled()
        let desk = document.checks
        Task { await desk.follow() }
        try await DemoTrial.until { desk.isCurrent && desk.answer?.list.count.notRun == 0 && desk.answer?.running.isEmpty == true }
        say("\(desk.said.words). \(desk.answer?.list.count.openWords ?? "Nothing is open")")
        let file = try await ExportedFile.checked(document)
        try Data(contentsOf: file.url).write(to: .documentsDirectory.appending(path: "checked.zip"))
        say("with the model: \(file.url.lastPathComponent)")
        desk.open()
        try await Task.sleep(for: .seconds(2))
        print("demo ready: checks-real") // lint: allow read by CI
    }

    /// Runs what is due and nothing else. Then a part changes, and only what reads it is due again.
    private static func runDue(_ desk: ChecksDesk, _ source: MadeUpChecks, _ document: ModelDocument) async throws {
        func due() -> [String] { Set(desk.groups.flatMap(\.tests).filter { desk.doings(of: $0).run != nil }.map(\.test.id)).sorted() }
        desk.open()
        let first = due()
        desk.run(first)
        try await DemoTrial.until { due().isEmpty && desk.answer?.running.isEmpty == true }
        say("ran \(await source.runs), \(desk.said.words)")
        await source.change("bolts")
        try await DemoTrial.until { !due().isEmpty }
        say("after a change of the bolts: \(due().joined(separator: ", ")), \(desk.said.words)")
        await source.change("bolts", back: true)
        try await DemoTrial.until { due().isEmpty }
        say("after an undo: \(desk.said.words), ran \(await source.runs)")
        // One that is under way, for the photograph.
        await source.change("housing")
        try await DemoTrial.until { !due().isEmpty }
        await source.linger()
        desk.run(due())
        try await DemoTrial.until { desk.answer?.running.isEmpty == false }
    }

    private static func say(_ words: String) { print("checks: \(words)") } // lint: allow read by CI
}

/// Stands in for the studies and claims of a project. The states come from the core's own record of results.
private actor MadeUpChecks: ChecksSource {
    private struct Test {
        var id: String
        var title: String
        /// The end of the part's name. `nil` for the whole.
        var part: String?
        /// What it reads, by a name of our own.
        var reads: [String]
        var result: TestResult?
        /// Its result is of an earlier model.
        var isOld = false
        var isBeyond = false
        /// A study without a limit, which the core lists as a question.
        var isQuestion = false
    }

    private let record: TestRecord
    private let tests: [Test]
    private let isBracket: Bool
    /// How often each thing that is read has changed.
    private var version: [String: Int] = [:]
    private var running: Set<String> = []
    private var lingers = false
    private var scene: ModelScene?
    private var listeners: [UUID: AsyncStream<ChecksAnswer>.Continuation] = [:]
    private(set) var runs = 0

    init(isBracket: Bool, isEmpty: Bool) throws {
        self.isBracket = isBracket
        record = try TestRecord(folder: URL.temporaryDirectory.appending(path: "DemoChecks/\(UUID().uuidString)").path(percentEncoded: false))
        tests = isEmpty ? [] : isBracket ? Self.bracket : Self.exchanger
        for test in tests {
            guard let result = test.result else { continue }
            try record.keep(id: test.id, read: test.isOld ? Data("before".utf8) : Self.name(of: test, [:]), result: result)
        }
        if !isEmpty, !isBracket { _ = try record.setAside(id: "cap-drop", isAside: true, by: .person) }
    }

    private static func name(of test: Test, _ version: [String: Int]) -> Data {
        Data(([test.id] + test.reads.map { "\($0) \(version[$0] ?? 0)" }).joined(separator: "\n").utf8)
    }

    nonisolated func answers(on scene: ModelScene) -> AsyncStream<ChecksAnswer> {
        AsyncStream { continuation in
            let id = UUID()
            continuation.onTermination = { _ in Task { await self.leave(id) } }
            Task { await self.listen(id, continuation, scene) }
        }
    }

    private func listen(_ id: UUID, _ continuation: AsyncStream<ChecksAnswer>.Continuation, _ scene: ModelScene) {
        self.scene = scene
        listeners[id] = continuation
        tell()
    }

    private func leave(_ id: UUID) { listeners[id] = nil }

    private func tell() {
        guard let scene else { return }
        let names = scene.build.parts.flatMap(\.names)
        let needed = tests.flatMap { test -> [NeededTest] in
            let now = test.isBeyond ? nil : Self.name(of: test, version)
            func need(_ part: String?) -> NeededTest { NeededTest(id: test.id, title: test.title, part: part, asks: test.isQuestion ? .study(file: "studies/\(test.id).json") : .claim(file: "checks/\(test.id).json"), limits: [], asked: nil, now: now, cost: .heavy) }
            guard let part = test.part else { return [need(nil)] }
            return names.filter { $0.contains(part) }.map(need)
        }
        let list = record.checklist(parts: isBracket || tests.isEmpty ? [] : names, tests: needed)
        let answer = ChecksAnswer(list: tests.isEmpty ? Checklist(parts: [], questions: [], count: list.count, standing: list.standing) : list, running: running, seen: isBracket ? ["shelf"] : [])
        for listener in listeners.values { listener.yield(answer) }
    }

    func change(_ what: String, back: Bool = false) {
        version[what, default: 0] += back ? -1 : 1
        tell()
    }

    func linger() { lingers = true }

    func run(_ ids: [String]) async {
        running.formUnion(ids)
        tell()
        if lingers { return }
        do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
        for test in tests where running.contains(test.id) {
            runs += 1
            let result = Self.result("It keeps its limit after the run.", Self.number("Stress", 21, "MPa", 19, 23, .below, 95), ago: 0)
            try? record.keep(id: test.id, read: Self.name(of: test, version), result: result)
        }
        running.subtract(ids)
        tell()
    }

    func stop(_ id: String) {
        running.remove(id)
        tell()
    }

    func setAside(_ id: String, _ isAside: Bool) throws {
        _ = try record.setAside(id: id, isAside: isAside, by: .person)
        tell()
    }

    func outcome(of id: String, on scene: ModelScene) async throws -> CheckOutcome { try await CheckedExample.bracket.check(scene) }
    func answer(to test: ListedTest, on scene: ModelScene) async -> StudyAnswer? { nil }

    // MARK: - What was found

    private static func number(_ name: String, _ value: Double, _ unit: String, _ least: Double?, _ most: Double?, _ side: LimitSide, _ limit: Double) -> TestNumber {
        TestNumber(name: name, value: value, unit: unit, least: least, most: most, limit: TestLimit(side: side, value: limit))
    }

    private static func result(_ words: String, _ numbers: TestNumber..., ago minutes: Double) -> TestResult {
        // The core's own rule says how each stands.
        let met = numbers.map { number in number.limit.map { within(least: number.least ?? -.infinity, most: number.most ?? .infinity, side: $0.side, limit: $0.value) } ?? .yes }
        let all: StudyMet = met.contains(.no) ? .no : met.contains(.tooClose) ? .tooClose : .yes
        return TestResult(met: all, words: words, numbers: numbers, when: UInt64(Date.now.timeIntervalSince1970 - minutes * 60), tookMilliseconds: 14_200)
    }

    private static let exchanger = [
        Test(id: "weight", title: "Weighs at most 1 kg", part: nil, reads: ["core", "housing", "cap", "bolts"], result: result("It weighs 846 g, of 1 kg allowed.", number("Weight", 846, "g", 844, 848, .below, 1000), ago: 4)),
        Test(id: "drop", title: "Survives a drop from 1 m", part: nil, reads: ["core", "housing", "cap", "bolts"], result: nil),
        Test(id: "core-closed", title: "Closed and in one piece", part: "Core", reads: ["core"], result: result("It is closed, and all of it is one piece.", ago: 4)),
        Test(id: "core-flow", title: "Lets 2 litres a minute through", part: "Core", reads: ["core"], result: result("The pressure falls by 0.31 bar, of 0.3 bar allowed.", number("Pressure lost", 0.31, "bar", 0.29, 0.33, .below, 0.3), ago: 130)),
        Test(id: "housing-holds", title: "Keeps 6 bar inside", part: "Housing", reads: ["housing"], result: result("The most stress is 41 MPa, of 95 MPa allowed.", number("Stress", 41, "MPa", 36, 46, .below, 95), number("Bending", 0.02, "mm", 0.019, 0.021, .below, 0.05), ago: 65)),
        Test(id: "housing-walls", title: "Walls of at least 2 mm", part: "Housing", reads: ["housing"], result: result("The thinnest wall is 2.4 mm, of 2 mm needed.", number("Thinnest wall", 2.4, "mm", 2.4, 2.4, .above, 2), ago: 65)),
        Test(id: "cap-fits", title: "Sits on the housing without a gap", part: "Cap", reads: ["cap", "housing"], result: result("The widest gap is 0.02 mm, of 0.05 mm allowed.", number("Widest gap", 0.02, "mm", 0.02, 0.02, .below, 0.05), ago: 65)),
        Test(id: "cap-drop", title: "Can be cast in one mould", part: "Cap", reads: ["cap"], result: nil),
        Test(id: "bolts-hold", title: "Hold the cap at 6 bar", part: "Bolt", reads: ["bolts"], result: result("The most stress is 712 MPa, of 640 MPa allowed.", number("Stress", 712, "MPa", 676, 748, .below, 640), number("Stretching", 0.011, "mm", nil, nil, .below, 0.05), ago: 12)),
        Test(id: "bolts-reach", title: "A key reaches every bolt", part: "Bolt", reads: ["bolts", "cap"], result: result("The key has 1.2 mm around it, of 1 mm needed.", number("Room for the key", 1.2, "mm", 1.2, 1.2, .above, 1), ago: 200), isOld: true),
        Test(id: "bolts-tire", title: "Lasts a million changes of pressure", part: "Bolt", reads: [], result: nil, isBeyond: true),
        Test(id: "bolts-stretch", title: "How far a bolt stretches at 6 bar", part: "Bolt", reads: ["bolts"], result: result("It stretches by 0.011 mm.", TestNumber(name: "Stretching", value: 0.011, unit: "mm", least: 0.0104, most: 0.0117, limit: nil), ago: 12), isQuestion: true),
        Test(id: "core-heat", title: "How warm the core gets", part: "Core", reads: ["core"], result: nil, isQuestion: true),
    ]

    private static let bracket = [
        Test(id: "shelf", title: "Holds 300 N on the shelf", part: nil, reads: ["bracket"], result: result("The most stress is 11.5 MPa, of 138 MPa allowed.", number("Stress", 11.5, "MPa", 9.8, 13.2, .below, 138), number("Bending", 0.0246, "mm", 0.0241, 0.0251, .below, 0.02), ago: 3)),
        Test(id: "closed", title: "Closed and in one piece", part: nil, reads: ["bracket"], result: result("It is closed, and all of it is one piece.", ago: 3)),
    ]
}
#endif
