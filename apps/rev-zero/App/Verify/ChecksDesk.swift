import RevZeroCore
import SwiftUI

/// The checks of one project: the list that belongs to the model on the screen, and what a person does with it.
///
/// How each check stands, when a part is complete and what can be done with one is the core's (`protocol/verify.rs` and
/// `verify_page.rs`). What runs, and when, is the source's.
@Observable
final class ChecksDesk {
    /// Makes the source for a project. `nil` as long as the app has none, and then nobody sees anything of checks.
    static var makeSource: (@MainActor (ModelDocument) -> any ChecksSource)?

    /// What the page opens at.
    struct Place: Equatable {
        /// The part, with all its copies. `nil` for everything.
        var names: [String]?
    }

    /// What is open on top of the list.
    enum Step: Hashable {
        case test(String)
        case report(String)
    }

    private(set) var answer: ChecksAnswer?
    /// Whether the list speaks of the model on the screen.
    private(set) var isCurrent = false
    private(set) var opened: Place?
    var path: [Step] = []
    /// The check whose colours are being fetched, or whose report is being written.
    private(set) var busy: String?

    @ObservationIgnored weak var document: ModelDocument?
    @ObservationIgnored private var source: (any ChecksSource)?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var parts: [String: TestedPart] = [:]
    /// Reports that were written here, by check and by when it ran.
    @ObservationIgnored private var reports: [String: String] = [:]

    var isOffered: Bool { Self.makeSource != nil }
    var said: ChecksSaid { checksSaid(count: answer?.list.count ?? Self.none, isCurrent: isCurrent) }
    var sign: CheckSign { partSign(count: answer?.list.count ?? Self.none, isCurrent: isCurrent) }
    static let none = TestCount(passed: 0, failed: 0, unclear: 0, outdated: 0, notRun: 0, beyond: 0, setAside: 0, bare: 0)

    /// A part and its copies together. `nil` for one that the list does not have.
    func count(of names: [String]) -> TestCount? {
        guard answer != nil else { return nil }
        let found = names.compactMap { parts[$0] }
        return found.isEmpty ? nil : Self.count(found.flatMap(\.tests), bare: found.count { $0.tests.isEmpty })
    }

    /// Copies share the checks of their shape, and a check that several parts have is counted once.
    static func count(_ tests: [ListedTest], bare: Int) -> TestCount { countShared(states: once(tests).map(\.state), bare: UInt32(clamping: bare)) }

    func isRunning(_ test: ListedTest) -> Bool { answer?.running.contains(test.test.id) == true }

    func doings(of test: ListedTest) -> TestDoings {
        let hasField = answer?.seen.contains(test.test.id) == true
        return isQuestion(test)
            ? questionDoings(state: test.state, hasField: hasField, isRunning: isRunning(test), isCurrent: isCurrent)
            : testDoings(state: test.state, hasField: hasField, isRunning: isRunning(test), isCurrent: isCurrent)
    }

    /// A study without a limit: it has an answer and nothing to pass.
    func isQuestion(_ test: ListedTest) -> Bool { answer?.list.questions.contains { $0.test.id == test.test.id } == true }

    /// `nil` for an answer, whose numbers speak for themselves.
    func sign(of test: ListedTest, isCurrent: Bool) -> CheckSign? {
        isQuestion(test) ? questionSign(state: test.state, isCurrent: isCurrent) : testSign(state: test.state, isCurrent: isCurrent)
    }

    // MARK: - The list as it is read

    struct Group: Identifiable {
        let id: String
        let title: String
        let names: [String]
        let tests: [ListedTest]
        let count: TestCount
        var bare: Int { Int(count.bare) }
    }

    /// The whole first, then the parts as their own list has them.
    var groups: [Group] {
        guard let answer, let document else { return [] }
        var groups = answer.list.parts.filter { $0.part == nil }.map {
            Group(id: "", title: parts.isEmpty ? document.about.name : "Whole model", names: [], tests: Self.once($0.tests), count: $0.count)
        }
        var left = parts
        for part in document.scene?.build.parts ?? [] {
            guard let first = part.names.first else { continue }
            let found = part.names.compactMap { left.removeValue(forKey: $0) }
            guard !found.isEmpty else { continue }
            let title = part.names.count > 1 ? "\(nameWords(name: part.title)) × \(part.names.count)" : partPlace(name: first).title ?? document.about.name
            groups.append(Group(id: first, title: title, names: part.names, tests: Self.once(found.flatMap(\.tests)), count: count(of: part.names) ?? Self.none))
        }
        // What only the list knows, such as a part that is hidden.
        groups += answer.list.parts.compactMap { part in
            guard let name = part.part, left[name] != nil else { return nil }
            return Group(id: name, title: partPlace(name: name).title ?? name, names: [name], tests: part.tests, count: part.count)
        }
        return groups
    }

    /// Those of the part that is open, or all of them. They are in no count.
    var questions: [ListedTest] {
        let all = answer?.list.questions ?? []
        guard let names = opened?.names else { return all }
        return all.filter { $0.test.part.map(names.contains) == true }
    }

    private static func once(_ tests: [ListedTest]) -> [ListedTest] {
        var known: Set<String> = []
        return tests.filter { known.insert($0.test.id).inserted }
    }

    func test(_ id: String) -> ListedTest? { answer.flatMap { ($0.list.parts.flatMap(\.tests) + $0.list.questions).first { $0.test.id == id } } }

    // MARK: - What the person does

    func open(_ names: [String]? = nil) { (opened, path) = (Place(names: names), []) }
    func showAll() { opened = Place() }

    func close() {
        work?.cancel()
        (work, busy, opened, path) = (nil, nil, nil, [])
    }

    func run(_ ids: [String]) {
        guard let source, !ids.isEmpty else { return }
        Task { await source.run(ids) }
    }

    func stop(_ id: String) {
        guard let source else { return }
        Task { await source.stop(id) }
    }

    func setAside(_ id: String, _ isAside: Bool, in app: AppModel) {
        guard let source else { return }
        Task { do { try await source.setAside(id, isAside) } catch { app.problem = message(for: error) } }
    }

    /// Puts a result on the model, and the page out of the way.
    func show(_ id: String, in app: AppModel) {
        begin(id, in: app) { desk, document, scene, source in
            let outcome = try await source.outcome(of: id, on: scene)
            guard !Task.isCancelled, document.scene?.id == scene.id else { return }
            desk.close()
            if app.panel != nil { app.panel = nil }
            document.trial.stop()
            document.showWhole()
            document.check.show(outcome)
        }
    }

    /// Writes the result into a report, which has the ways to send it. A second time it opens the same one.
    func share(_ test: ListedTest, in app: AppModel) {
        let id = test.test.id, key = "\(id) \(test.result?.when ?? 0)"
        let hasField = doings(of: test).show
        begin(id, in: app) { desk, document, scene, source in
            if let name = desk.reports[key], await app.store.reports(of: document.id).contains(where: { $0.name == name }) {
                return desk.path.append(.report(name))
            }
            let draft: ReportDraft
            let version = await document.version(of: scene)
            if hasField, let renderer = app.renderer {
                let outcome = try await source.outcome(of: id, on: scene)
                var pictures: [CheckPicture] = []
                defer { if let file = pictures.first?.file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) } }
                try await CheckPictures.make(of: outcome, on: scene, renderer: renderer) { pictures.append($0) }
                draft = try outcome.report(with: pictures, version: version)
            } else {
                let answer = await source.answer(to: test, on: scene)
                // The study was edited a moment ago, and this is a result of what it was.
                if answer == nil, case .study = test.test.asks { throw AppError.comparing }
                draft = try test.report(answer, version: version)
            }
            // It says that it is of this version.
            guard !Task.isCancelled, document.scene?.id == scene.id else { return }
            let name = try await app.write(draft, in: document).report.name
            desk.reports[key] = name
            if !Task.isCancelled { desk.path.append(.report(name)) }
        }
    }

    private func begin(_ id: String, in app: AppModel, _ act: @escaping @MainActor (ChecksDesk, ModelDocument, ModelScene, any ChecksSource) async throws -> Void) {
        guard busy == nil, let document, let scene = document.scene, let source else { return }
        busy = id
        work = Task { [weak self, weak document] in
            guard let self, let document else { return }
            do { try await act(self, document, scene, source) } catch is CancellationError { return } catch {
                if !Task.isCancelled { app.problem = message(for: error) }
            }
            if !Task.isCancelled { busy = nil }
        }
    }

    // MARK: - The source

    /// Keeps the list for the model on the screen, until the task that asks is cancelled.
    func follow() async {
        guard let document, let scene = document.scene, let make = Self.makeSource else { return }
        let source = self.source ?? make(document)
        self.source = source
        for await next in source.answers(on: scene) {
            guard !Task.isCancelled else { return }
            parts = next.list.parts.reduce(into: [:]) { parts, part in if let name = part.part { parts[name] = part } }
            (answer, isCurrent) = (next, document.scene?.id == scene.id)
        }
    }

    /// The model on the screen is another one, so what the list says is about the one before.
    func drew() { if isCurrent { isCurrent = false } }

    /// The project goes.
    func leave() {
        close()
        (answer, isCurrent, source, parts, reports) = (nil, false, nil, [:], [:])
    }
}

/// The list and what is going on with it.
nonisolated struct ChecksAnswer: Sendable {
    var list: Checklist
    /// Those that run or wait for their turn, by id.
    var running: Set<String> = []
    /// Those whose result can be shown on the model.
    var seen: Set<String> = []
}

/// What knows the checks of a project, runs them and keeps their results.
nonisolated protocol ChecksSource: Sendable {
    /// The list for this scene, and again after each change of it. It ends when the one who listens is gone.
    func answers(on scene: ModelScene) -> AsyncStream<ChecksAnswer>
    /// Puts them in the queue. What comes of it is in the next answers.
    func run(_ ids: [String]) async
    func stop(_ id: String) async
    /// Only a person's tap calls it.
    func setAside(_ id: String, _ isAside: Bool) async throws
    /// The study behind a kept result, for its record. `nil` when none was asked.
    func answer(to test: ListedTest, on scene: ModelScene) async -> StudyAnswer?
    /// The colours of a kept result, for the scene that it was worked out on.
    func outcome(of id: String, on scene: ModelScene) async throws -> CheckOutcome
}

// MARK: - The ways in

/// What stands beside a check, a part or the whole. Its symbol says it without colour.
struct CheckMarkSign: View {
    /// `nil` for an answer without a limit.
    let sign: CheckSign?
    var role = TextRole.words

    var body: some View {
        Group {
            switch sign {
            case .fails, .unclear: Image(systemName: symbol).warningSign(beside: role)
            case .passes: Image(systemName: symbol).styled(role)
            default: Image(systemName: symbol).styled(role, .back)
            }
        }
        .accessibilityLabel(sign?.words ?? "Answer")
    }
}

private extension CheckMarkSign {
    var symbol: String { sign?.symbol ?? "equal.circle" }
}

/// At the end of a part's row. A tap opens the checks of that part.
struct PartChecksButton: View {
    let desk: ChecksDesk
    let names: [String]

    var body: some View {
        if desk.isOffered {
            // The place is there before its sign, so that the list does not move when it comes.
            Button { desk.open(names) } label: {
                ZStack { if let count = desk.count(of: names) { CheckMarkSign(sign: partSign(count: count, isCurrent: desk.isCurrent)) } }
                    .frame(minWidth: Theme.target, minHeight: Theme.target)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(desk.count(of: names) == nil)
        }
    }
}

/// How the whole stands, above its parts.
struct ChecksRow: View {
    let desk: ChecksDesk

    var body: some View {
        if desk.isOffered {
            Button { desk.open() } label: {
                HStack(spacing: Theme.gap) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Checks").styled(.name)
                        Text(desk.said.words).styled(.detail)
                    }
                    Spacer(minLength: 0)
                    CheckMarkSign(sign: desk.sign).frame(minWidth: Theme.target)
                    Image(systemName: "chevron.right").mark(beside: .name).accessibilityHidden(true)
                }
                .frame(minHeight: Theme.target)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .listRowBackground(Color.clear)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Checks")
            .accessibilityValue(desk.said.words)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { desk.open() }
        }
    }
}

extension View {
    /// The page of checks over this screen. `here` is false while another sheet is up, which then shows it itself.
    func showsChecks(of document: ModelDocument, here: Bool = true) -> some View { modifier(ChecksOnTop(desk: document.checks, isHere: here)) }

    /// Keeps the list for the model on the screen, for the signs, the menu and the page.
    func followsChecks(of document: ModelDocument) -> some View { modifier(ChecksFollowed(document: document)) }
}

/// It alone looks at the scene, which changes with every step of a slider, so that the screen around it is not laid out anew.
/// How a part is made says what is asked of it, so another way makes another list of the same scene.
private struct ChecksFollowed: ViewModifier {
    private struct Seen: Equatable {
        var scene: UUID?
        /// Questions of the project, which come and go while the shapes stay.
        var studies: [String: String]
        var ways: Ways
    }

    let document: ModelDocument
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.task(id: Seen(scene: document.scene?.id, studies: document.studies, ways: app.ways(in: document.about))) { await document.checks.follow() }
    }
}

private struct ChecksOnTop: ViewModifier {
    let desk: ChecksDesk
    let isHere: Bool
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { isHere && desk.opened != nil }, set: { if !$0, isHere { desk.close() } })) {
            ChecksPage(desk: desk).environment(app).preferredColorScheme(app.appearance.scheme)
        }
    }
}

// MARK: - Words

extension CheckSign {
    var symbol: String {
        switch self {
        case .passes: "checkmark.circle"
        case .soFar: "checkmark.circle.badge.questionmark"
        case .fails: "xmark.octagon"
        case .unclear: "questionmark.circle"
        case .outdated: "clock.arrow.circlepath"
        case .notRun, .open: "circle.dashed"
        case .beyond: "slash.circle"
        case .setAside: "minus.circle"
        case .unknown: "ellipsis.circle"
        }
    }

    var words: String {
        switch self {
        case .passes: "Passes"
        case .soFar: "Passes so far"
        case .fails: "Fails"
        case .unclear: "Not clear"
        case .outdated: "Out of date"
        case .notRun: "Not run yet"
        case .beyond: "Rev0 cannot tell"
        case .setAside: "Set aside"
        case .open: "Not complete"
        case .unknown: "Comparing with the changed model"
        }
    }
}

extension ChecksSaid {
    var words: String {
        switch self {
        case .looking: "Comparing with the changed model"
        case .nothing: "No checks yet"
        case .all(all: 1): "The check passes"
        case .all(let all): "All \(all) checks pass"
        case .some(let passed, all: 1): passed == 1 ? "The check passes" : "The check does not pass yet"
        case .some(let passed, let all): "\(passed) of \(all) checks pass"
        }
    }
}

extension TestCount {
    /// What stands between this and complete, the worst first. `nil` when nothing does.
    var openWords: String? {
        let said: [(UInt32, String, String)] = [
            (failed, "fails", "fail"), (unclear, "is not clear", "are not clear"), (outdated, "is out of date", "are out of date"),
            (notRun, "has not run", "have not run"), (beyond, "is beyond Rev0", "are beyond Rev0"), (setAside, "is set aside", "are set aside"),
        ]
        var words = said.filter { $0.0 > 0 }.map { "\($0.0) \($0.0 == 1 ? $0.1 : $0.2)" }
        if bare > 0 { words.append(bare == 1 ? "1 part has no checks" : "\(bare) parts have no checks") }
        return words.isEmpty ? nil : words.joined(separator: ", ")
    }
}
