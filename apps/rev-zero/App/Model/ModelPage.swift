import Foundation
import RevZeroCore

/// What can be told of a model in words: of the one on the screen, or of the one an agent works on.
protocol ModelInWords {
    var project: Project { get }
    var files: [String: String] { get }
    /// The text of the file it starts in. The document says it without reading `project`, which every step of a drag changes.
    var source: String { get }
    var items: [SceneItem] { get }
    var parameters: [Parameter] { get }
    var build: Build? { get }
    /// Why it does not build.
    var failure: String? { get }
    /// Whether an earlier shape of it is on the screen while it does not build.
    var showsOlder: Bool { get }
}

extension ModelInWords {
    var source: String { files[project.start] ?? "" }
    /// Something can stand beside a model that has no text yet. The text is asked first, because every step of a slider changes
    /// the items.
    var isEmpty: Bool { source.allSatisfy(\.isWhitespace) && items.count < 2 }
    /// The names of the values that choose a variant.
    var variants: [String] { parameters.filter(\.isVariant).map(\.name) }

    /// What a thing in the scene is called.
    func title(of item: SceneItem) -> String {
        if let name = item.name { return name }
        if item == items.first { return project.name }
        return Naming.words(URL(filePath: item.model).deletingPathExtension().lastPathComponent)
    }
}

/// One view of a project's scene as it is recorded, for the agents that work in it.
///
/// The screen can show another view meanwhile, or an earlier version, and what the person's hand holds is not in it. There
/// is one page for each view that an agent works in, and `ModelDocument` turns it with every landing, in their order.
final class ModelPage {
    /// What it says at one moment. An agent goes by one of these from what it is told to what it writes.
    struct Reading: ModelInWords {
        fileprivate(set) var project: Project
        fileprivate(set) var files: [String: String]
        fileprivate(set) var parameters: [Parameter]
        fileprivate(set) var plain: ScenePlain
        /// Counts the landings in this view, and which of them last changed each file, by its path, and each value, by its
        /// name after a `=`.
        fileprivate(set) var revision: UInt64
        fileprivate(set) var versions: [String: UInt64]
        /// Both are missing as long as nobody has waited for it: see `built`.
        fileprivate(set) var build: Build?
        fileprivate(set) var failure: String?

        var items: [SceneItem] { plain.items }
        var view: String { plain.view }
        var version: String { plain.version }
        var idea: String? { plain.name }
        var showsOlder: Bool { false }
        var snapshot: ModelDocument.Snapshot { .init(files: files, start: project.start, overrides: project.overrides) }

        /// What makes it into this, or `nil` when it is this already. What is left out stays as it is.
        func change(files: [String: String]? = nil, start: String? = nil, overrides: [String: String]? = nil) -> SceneChange? {
            let next = ModelDocument.Snapshot(files: files ?? self.files, start: start ?? project.start, overrides: overrides ?? project.overrides)
            guard next.files != self.files || next.start != project.start || next.overrides != project.overrides else { return nil }
            return ModelDocument.change(from: snapshot, to: next)
        }

        /// What takes a change of files, values and things back.
        func inverse(of change: SceneChange) -> SceneChange {
            SceneChange(
                files: change.files.map { ProjectFile(path: $0.path, bytes: files[$0.path].map { Data($0.utf8) }) }, start: change.start == nil ? nil : project.start,
                values: change.values.map { SceneValue(name: $0.name, literal: project.overrides[$0.name]) },
                items: change.items.map { said in SceneItemChange(item: said.item, change: former(of: said.change, items.first { $0.item == said.item })) }
            )
        }

        private func former(of trait: SceneTrait, _ item: SceneItem?) -> SceneTrait {
            switch trait {
            case .there: .there(is: item != nil)
            case .model: .model(path: item?.model)
            case .name: .name(name: item?.name)
            case .place: .place(rows: item?.place)
            case .finish: .finish(finish: item?.finish)
            case .value(let value): .value(value: SceneValue(name: value.name, literal: item?.values.first { $0.name == value.name }?.literal))
            }
        }

        /// The files there are that would be others, or gone.
        func changed(by files: [String: String]) -> [String] { self.files.keys.filter { files[$0] != self.files[$0] }.sorted() }

        /// Whether files, or values, can be written by somebody who read what `seen` says: nobody has changed any of them since.
        func takes(_ files: [String: String], seen: [String: UInt64]) -> Bool {
            takes(Set(files.keys).union(self.files.keys).filter { files[$0] != self.files[$0] }, seen: seen)
        }

        func takes(_ names: some Sequence<String>, seen: [String: UInt64]) -> Bool {
            changeLands(written: names.map { Written(base: seen[$0] ?? 0, current: versions[$0] ?? 0) })
        }

        /// The files with other text for a model that is one file, which may change the language it is in.
        func replaced(by source: String, startingIn start: String) -> (files: [String: String], start: String) {
            var files = files
            files[project.start] = nil
            files[start] = source
            return (files, start)
        }
    }

    let view: String
    private let stage: SceneKeeper
    private weak var document: ModelDocument?
    /// As it was called last, for whoever still reads when the project was closed.
    private var project: Project
    var id: UUID { project.id }
    private var plain: ScenePlain
    private var parameters: [Parameter]
    private(set) var revision: UInt64 = 1
    private var versions: [String: UInt64]
    /// The revision that each of the last versions was, the oldest first.
    private var passed: [(version: String, revision: UInt64)]
    /// What became of the last version that somebody waited for.
    private var made: (version: String, build: Build?, failure: String?)?
    private static let mostPassed = 64

    init(_ plain: ScenePlain, _ parameters: [Parameter], of document: ModelDocument, on stage: SceneKeeper) {
        (view, self.plain, self.parameters, self.document, self.stage) = (plain.view, plain, parameters, document, stage)
        project = document.project
        versions = Dictionary(uniqueKeysWithValues: (Array(plain.files.keys) + plain.overrides.keys.map { "=\($0)" }).map { ($0, 1) })
        passed = [(plain.version, 1)]
    }

    var version: String { plain.version }

    // MARK: - Reading

    /// What it says now, with the model as far as somebody has waited for it.
    var now: Reading {
        if let document { project = document.project }
        var project = project
        (project.start, project.overrides) = (plain.start, plain.overrides)
        let files = plain.files.merging([plain.start: ""]) { text, _ in text }
        let made = made?.version == plain.version ? made : nil
        return Reading(
            project: project, files: files, parameters: parameters, plain: plain, revision: revision, versions: versions,
            build: made == nil ? document?.finished(plain.version) : made?.build, failure: made?.failure
        )
    }

    /// The same once everything that was asked for before is in it.
    func read() async -> Reading {
        await document?.answered()
        return now
    }

    /// The same once its shapes are there, or it is known why one is not. What the person does meanwhile holds nothing up.
    func built() async -> Reading {
        var reading = await read()
        guard !reading.isEmpty, reading.build == nil, reading.failure == nil else { return reading }
        let still = await stage.still(of: reading.version)
        reading.build = still?.scene?.build
        reading.failure = still == nil ? "The model could not be finished. Try again." : still?.missing.first
        if still != nil { made = (reading.version, reading.build, reading.failure) }
        return reading
    }

    /// How long an agent waits for the shapes of a picture. A hard model takes minutes, and it can do something else then.
    static let patience = Duration.seconds(60)

    /// The version that it has now, to take a picture of.
    func still() async -> (still: SceneStill, version: String)? {
        let version = await read().version
        return await stage.still(of: version, within: Self.patience).map { ($0, version) }
    }

    /// Measure a version, with other values in place of its own, which nobody else sees.
    func measure(_ reading: Reading, with values: [ParameterOverride] = [], expected: Expectation? = nil) async throws -> Inspection {
        try await stage.measure(reading.version, with: values, expected: expected)
    }

    /// What can be changed in one thing of a version that is not the first.
    func controls(of item: SceneItem, in reading: Reading) async -> [Parameter] { await stage.controls(of: reading.version, item: item.item) }

    /// What takes the first thing out of a version, when there is another.
    func withoutFirst(_ reading: Reading) async -> SceneChange? { await stage.withoutFirst(reading.version, of: reading.items) }

    /// Which landing made a version, if it is one of the last.
    func revision(of version: String) -> UInt64? { passed.last { $0.version == version }?.revision }

    // MARK: - Changing

    /// Ask for something in this view: see `ModelDocument.askForAgent`.
    func ask(_ ask: SceneAsk, while isWanted: () -> Bool = { true }) async -> SceneAnswer? { await document?.askForAgent(ask, in: view, while: isWanted) }

    /// An agent's change, which was worked out from a reading. Without an author it is the person's.
    func write(_ change: SceneChange, at version: String, reads: [SceneThing] = [], by author: SceneAuthor?, while isWanted: () -> Bool = { true }) async -> SceneAnswer? {
        await ask(author.map { .write(change, at: version, reads: reads, by: $0) } ?? .change(change), while: isWanted)
    }

    /// Something was asked for that may have changed this view or ended it. Only the document calls it, after each answer
    /// and before the next, so that every landing is counted by itself.
    func turn() async {
        guard let next = await stage.recorded(view), next.version != plain.version || next.isFixed != plain.isFixed else { return }
        guard next.version != plain.version else { return plain = next }
        func snapshot(_ plain: ScenePlain) -> ModelDocument.Snapshot { .init(files: plain.files, start: plain.start, overrides: plain.overrides) }
        let things = ModelDocument.differences(snapshot(next), snapshot(plain))
        let isOther = !things.files.isEmpty || next.start != plain.start || !Set(things.values).isDisjoint(with: parameters.filter(\.isVariant).map(\.name))
        // Text that cannot be read leaves the last controls that could be.
        let controls = isOther ? await stage.controls(of: next.version) : nil
        revision += 1
        for name in things.files + things.values.map({ "=\($0)" }) { versions[name] = revision }
        passed = passed.suffix(Self.mostPassed - 1) + [(next.version, revision)]
        plain = next
        parameters = controls ?? parameters
    }

    /// Whether it belongs to a project that is open.
    func isOf(_ document: ModelDocument) -> Bool { self.document === document }
}

extension ModelDocument {
    /// What one agent among several changed at once, so that it can take back this and nothing else.
    struct OwnChange {
        private weak var page: ModelPage?
        let view: String
        /// The version it landed as. It is taken back while everything it wrote is as it was there.
        let version: String
        let inverse: SceneChange

        init(on page: ModelPage, at version: String, undoneBy inverse: SceneChange) {
            (self.page, view, self.version, self.inverse) = (page, page.view, version, inverse)
        }

        /// Whether it was made since this document was opened.
        func isOf(_ document: ModelDocument) -> Bool { page?.isOf(document) == true }
        /// The files and values it wrote, as `versions` names them.
        var names: [String] { inverse.files.map(\.path) + inverse.values.map { "=\($0.name)" } }
    }
}
