import CryptoKit
import Foundation
import Metal
import Observation
import RevZeroCore

/// What can be told of a model in words: of the one on the screen, or of the one an agent works on.
protocol ModelInWords {
    var project: Project { get }
    var files: [String: String] { get }
    /// The text of the file it starts in. The document says it without reading `project`, which every step of a drag changes.
    var source: String { get }
    var items: [SceneItem] { get }
    var parameters: [Parameter] { get }
    /// What the model says follows from its values, and the rules it has for them.
    var facts: ModelFacts { get }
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
        return nameWords(name: URL(filePath: item.model).deletingPathExtension().lastPathComponent)
    }
}

/// An open project, on the screen or off it: its files and values, and the newest geometry built from them.
///
/// Every change goes through `change`. It is here at once, and the project's scene (`SceneKeeper`) records it, draws it and
/// keeps the steps of Undo. What the scene says wins: when it could not keep a change, or took one back, its page is read.
@Observable
final class ModelDocument: Identifiable, ModelInWords {
    private(set) var project: Project {
        didSet {
            settleAbout()
            if project.name != oldValue.name { Task { await stage.call(project.name) } }
        }
    }
    /// The project without its values and the time of its last change, for whatever shows one of its other facts. A drag
    /// changes `project` with every step, and a view that reads it is laid out again each time.
    private(set) var about: Project
    /// The text of every file of the model, by path. Most models have one.
    private(set) var files: [String: String]
    /// While the newest text cannot be read these are the last that could be, like the geometry on screen.
    private(set) var parameters: [Parameter] = []
    /// What the model says follows from them, and the rules it has for them.
    private(set) var facts = ModelFacts(worked: [], rules: [], limits: [])
    /// What stands in the scene. The first is the model that the project starts with.
    private(set) var items: [SceneItem]
    private(set) var outline: [OutlineNode] = []
    private(set) var scene: ModelScene? {
        didSet { if scene?.id != oldValue?.id { check.drew(); checks.drew() } }
    }
    /// The questions that the project has about its model, each with the name of its content.
    private(set) var studies: [String: String] = [:] {
        didSet { check.find(studies, from: stage) }
    }
    /// How the project says that its parts are made, for `Ways`.
    private(set) var picked: [String: PartWay] = [:]
    /// What its parts weigh, as it last was at rest. `nil` until somebody asks.
    private(set) var weighing: Weighing?
    /// Whether there is one, for what need not follow each of them.
    private(set) var hasModel = false
    /// Whether some of it is sheet metal, which can be laid flat.
    private(set) var hasFlatPattern = false
    /// The view of the scene in front, what it is called when it is an idea, and the version on the screen.
    private(set) var view: String
    private(set) var idea: String?
    private(set) var version: String
    /// Whether an earlier version is on the screen, or an idea that was put away. Nothing can be changed there.
    private(set) var isFixed: Bool
    private(set) var isLook: Bool
    /// What a picture showed, while the viewer shows it again.
    private(set) var sight: Vantage?
    /// What the viewer and the room show: `scene`, or the parts of it that are shown alone.
    private(set) var shown: ModelScene? {
        didSet { if shown?.id != oldValue?.id { trial.drew(shown) } }
    }
    /// The model with gravity on. The scene knows nothing of it until it is kept.
    let trial = TrialDesk()
    /// What an analysis found, and its colours on the model.
    let check = CheckDesk()
    /// Every check of its parts, and how each stands.
    let checks = ChecksDesk()
    /// Its circuit beside a board on the person's desk.
    let bench = BenchDesk()
    /// The names of those parts. Empty while the whole model is shown.
    private(set) var isolated: Set<String> = []
    /// Why the newest text did not build. The last good geometry stays on screen.
    private(set) var failure: String?
    /// What `failure` says while the disk does not take the project.
    @ObservationIgnored private var unsaved: String?
    @ObservationIgnored private var later: Task<Void, Never>?
    /// Whether the newest change is not drawn yet.
    private(set) var isBuilding = false
    /// Counts every change, so an edit prepared against older text can be refused.
    private(set) var revision: UInt64 = 0 {
        // At once and whoever changed it: a board may not move for a circuit that is no longer open.
        didSet { bench.edited() }
    }
    /// Bytes of the statement the person tapped, in the model or in the tree.
    var selection: Range<UInt32>?
    /// The names of the parts the person tapped: one of them, or every copy of one. They say more than `selection`, which
    /// is the statement that made them if the model is written as steps.
    var parts: Set<String> = []
    /// Counts the requests to bring what is selected into view, or the whole model when nothing is.
    var look = 0
    /// The viewer shows the model, and nothing has to stand in for it any more.
    var isInSight = false

    @ObservationIgnored let engine: EngineHost
    @ObservationIgnored let measurements: Measurements
    @ObservationIgnored let keeper: VersionKeeper
    @ObservationIgnored private let store: ProjectStore
    @ObservationIgnored private let stage: SceneKeeper
    @ObservationIgnored private var gesture: String?
    /// How what a hand gives gets to the scene: the newest value, and never one behind another (`steer.rs`).
    @ObservationIgnored private var steer = steerInitial()
    @ObservationIgnored private var held: Held?
    /// How often the scene was asked for something, and the last of these, which waits for those before it.
    @ObservationIgnored private(set) var asks = 0
    @ObservationIgnored private var asking: Task<SceneAnswer?, Never>?
    /// The scene has to be read again when it has answered everything.
    @ObservationIgnored private var hasOtherPage = false
    /// What agents work on, by its view.
    @ObservationIgnored private var pages: [String: ModelPage] = [:]
    /// Counts what has landed in any view, for whatever shows more than the one in front.
    private(set) var landings = 0
    /// The things that show an older shape than their file has, or none.
    private(set) var older: Set<String> = []
    /// The parts that are not built, and those that the catalogue has newer. Read when the project opens and after each build.
    private(set) var partsState = PartsState()
    /// What was updated last, while nothing else was changed since.
    private var updated: (title: String, version: String)?
    @ObservationIgnored private var readingParts: Task<Void, Never>?
    /// Why the last part was not taken.
    @ObservationIgnored private var refusedPart: String?
    /// Versions that messages name and that the scene does not have.
    private var missing: Set<String> = []
    @ObservationIgnored private var isShown = false
    /// The project is being closed, and then it is. Its scene may be open again by then, so nothing asks for a change here.
    @ObservationIgnored private var isLeaving = false
    @ObservationIgnored private var hasLeft = false
    @ObservationIgnored private var began: ContinuousClock.Instant?
    @ObservationIgnored private var saving: Task<Void, Never>?
    /// The save that is under way, or the last one.
    @ObservationIgnored private var writing: Task<Void, Never>?
    @ObservationIgnored private var savingGeometry: Task<Void, Never>?
    @ObservationIgnored private var resting: Task<Void, Never>?
    /// Whether the turning picture in the project list shows the model as it is now.
    @ObservationIgnored var isPictured: Bool
    /// Whether the still picture of the project shows it as it is now.
    @ObservationIgnored var isPhotographed: Bool
    /// Called when the model has been left alone for a while and one of its pictures is of an earlier one.
    @ObservationIgnored var onRest: ((ModelDocument) async -> Void)?
    @ObservationIgnored private var waiting: [CheckedContinuation<Void, Never>] = []

    /// What the disk holds, so that only what changed is written.
    @ObservationIgnored private var written: (files: [String: String], others: [String: String], project: Project)
    /// What a save that failed may have written or removed. Nobody knows what the disk holds there.
    @ObservationIgnored private var unsure: Set<String> = []
    /// Whether some of the history could not be read when the project was opened.
    let hasLost: Bool

    struct Snapshot {
        var files: [String: String]
        var start: String
        var overrides: [String: String]
    }

    /// What a hand changes.
    private struct Held {
        /// The project as the scene has it, or is about to.
        var sent: Snapshot
        /// The newest for a thing beside the model, which is not in the project's values.
        var beside: SceneChange?
    }

    @ObservationIgnored let id: UUID
    /// The text of the file the model starts in.
    var source: String { files[about.start] ?? "" }
    var build: Build? { scene?.build }
    var showsOlder: Bool { scene != nil }
    private(set) var canUndo = false
    private(set) var canRedo = false

    /// Read a project's scene. The first time, that makes one from its plain files.
    /// - Parameters:
    ///   - engine: One that has these files already.
    ///   - scene: The model as it was when the project was left, to be shown until the scene has built it.
    static func load(
        _ project: Project, files: [ProjectFile], store: ProjectStore, measurements: Measurements, on device: any MTLDevice, engine: EngineHost,
        scene: ModelScene? = nil
    ) async throws -> ModelDocument {
        let stage = try await SceneKeeper.open(project, files: files, in: store.scene(of: project.id), device: device)
        return ModelDocument(
            project: project, files: files, others: await others(of: files, in: project), page: await stage.plain(), hasLost: await stage.hasLost(), stage: stage, store: store, measurements: measurements, engine: engine,
            scene: scene
        )
    }

    private init(
        project: Project, files: [ProjectFile], others: [String: String], page: ScenePlain, hasLost: Bool, stage: SceneKeeper, store: ProjectStore, measurements: Measurements,
        engine: EngineHost, scene: ModelScene?
    ) {
        id = project.id
        let texts = Self.texts(of: files, in: project)
        written = (texts, others, project)
        self.hasLost = hasLost
        keeper = VersionKeeper(of: project.id, in: store)
        self.engine = engine
        isPictured = store.isPictured(project)
        // Both are drawn from the same finished model.
        isPhotographed = isPictured && store.isPhotographed(project)
        var opened = project
        (opened.start, opened.overrides) = (page.start, page.overrides)
        self.project = opened
        about = Self.about(opened)
        self.store = store
        self.stage = stage
        self.measurements = measurements
        revision = 1
        let now = page.files.merging([page.start: ""]) { text, _ in text }
        self.files = now
        (view, idea, version, isFixed, isLook) = (page.view, page.name, page.version, page.isFixed, page.isLook)
        (items, picked) = (page.items, page.picked)
        (canUndo, canRedo) = (page.canUndo, page.canRedo)
        engine.setFiles(now, start: page.start, insteadOf: texts)
        readSource()
        keeper.onLanded = { [weak self] in await self?.takeLanded() }
        // It is of the main one, as the project's files say it.
        if let scene, isMain, now == texts, page.start == project.start, page.overrides == project.overrides { take(scene) }
        Task { await find(project.chat) }
        Task { [weak self, news = stage.news] in
            for await news in news { self?.hear(news) }
        }
        trial.document = self
        check.document = self
        checks.document = self
        bench.document = self
        bench.edited()
        settle(\.studies, at: page.others.filter { ProjectStudy.isStudy($0.key) })
    }

    /// Anything else in the folder is for the engine to read, and stays as it is.
    nonisolated static func texts(of files: [ProjectFile], in project: Project) -> [String: String] {
        files.reduce(into: [:]) { texts, file in
            guard SceneKeeper.isText(file.path, startingIn: project.start) else { return }
            texts[file.path] = file.bytes.flatMap { String(data: $0, encoding: .utf8) }
        }
    }

    /// What the scene calls the contents of those.
    @concurrent
    private nonisolated static func others(of files: [ProjectFile], in project: Project) async -> [String: String] {
        files.reduce(into: [:]) { others, file in
            guard !SceneKeeper.isText(file.path, startingIn: project.start) else { return }
            others[file.path] = file.bytes.map { SHA256.hash(data: $0).map { String(format: "%02x", $0) }.joined() }
        }
    }

    /// Show the model. The scene answers from disk when nothing changed since it was last built.
    private static func about(_ project: Project) -> Project {
        var about = project
        (about.overrides, about.updatedAt) = ([:], .distantPast)
        return about
    }

    private func settleAbout() {
        let new = Self.about(project)
        if new != about { about = new }
    }

    /// Show the model. The engine answers from disk when nothing changed since it was last built.
    func open() {
        // The app may have ended before it recorded the last changes, and a project from before versions has none.
        keeper.recordSoon()
        readParts()
        if !isEmpty { show() }
        if project.made != nil { Task { await movePicks() } }
    }

    private func show() {
        guard !isShown else { return }
        isShown = true
        beginBuilding()
        Task { [engine, stage] in
            // The scene draws the model. This one only reads, measures and exports it.
            await engine.releaseMemory()
            await stage.show()
        }
    }

    // MARK: - What another device has instead

    /// Take the other device's changes where both had changed something, or keep what is shown. Either is an answer, and
    /// the first can be undone like any change.
    func choose(_ asked: OtherVersion, takesOther: Bool) async throws {
        await saveNow()
        // As it is with everything that was changed since it was asked.
        guard let question = await keeper.asked(), question.version == asked.version else { return }
        if takesOther {
            let (other, all) = try await store.other(question, of: id)
            let texts = Self.texts(of: all, in: other), theirs = await Self.others(of: all, in: other)
            try await store.put(question.files.filter { modelPath(path: $0.path) != $0.path && isModelFile(path: $0.path) }, in: id)
            if other.name != project.name { project.name = other.name }
            await changeMain { _ in Snapshot(files: texts, start: other.start, overrides: other.overrides) } others: { mine in
                Self.differing(theirs, from: mine, in: all)
            }
            await saveNow()
        }
        await keeper.answer(question)
    }

    // MARK: - Selection

    /// Select what a tap met, or nothing.
    func select(_ instance: Instance?) {
        parts = instance?.name.map { [$0] } ?? []
        selection = instance.flatMap(Self.statement)
    }

    /// The statement that made a part.
    private static func statement(of instance: Instance) -> Range<UInt32>? {
        guard let start = instance.sourceStart, let end = instance.sourceEnd, start < end else { return nil }
        return start..<end
    }

    /// Whether this part is what is selected, all of it and nothing else.
    func selects(_ instance: Instance) -> Bool {
        if let name = instance.name { return parts.count == 1 && parts.contains(name) }
        return parts.isEmpty && selection != nil && selection == Self.statement(of: instance)
    }

    /// Select, and get what takes it back, for when the tap turns out to be the first of two.
    func selectForNow(_ instance: Instance?) -> () -> Void {
        let (oldParts, oldSelection) = (parts, selection)
        select(instance)
        return { [weak self] in
            self?.parts = oldParts
            self?.selection = oldSelection
        }
    }

    /// The selected part in plain words.
    var selectedTitle: String? {
        if !parts.isEmpty { return title(of: parts) }
        guard let selection else { return nil }
        return outline.last { $0.start <= selection.lowerBound && selection.upperBound <= $0.end }.map { operationTitle(name: $0.name) }
    }

    /// The same where nothing else is said about it: with the place it sits in when another part is called so too.
    var selectedLabel: String? {
        guard parts.count == 1, let name = parts.first, let scene else { return selectedTitle }
        return partLabel(name: name, all: scene.build.parts.flatMap(\.names)) ?? selectedTitle
    }

    private func title(of names: Set<String>) -> String? {
        // An edit can take the part away.
        guard let name = names.first, let line = scene?.build.parts.first(where: { $0.names.contains(name) }) else { return nil }
        return names.count == 1 ? partPlace(name: name).title ?? project.name : "\(nameWords(name: line.title)) × \(names.count)"
    }

    /// The parts list has rows that can be shown alone. A model written as steps lists its parts only if it repeats one.
    var listsSeveralParts: Bool {
        guard let parts = scene?.build.parts, parts.count > 1 else { return false }
        return project.isAssembly || !project.hasOutline || parts.contains { $0.names.count > 1 }
    }

    // MARK: - Parts shown alone

    /// What is shown alone, in plain words.
    var isolatedTitle: String? { title(of: isolated) }

    /// What to mark in the picture. Where nothing else is shown a mark says nothing, and hides how the part looks.
    var marked: (selection: Range<UInt32>?, parts: Set<String>) {
        !isolated.isEmpty && parts == isolated ? (nil, []) : (selection, parts)
    }

    /// What a tap on a part in the list does: show it alone, or go back when it is.
    func toggleAlone(_ names: Set<String>) {
        if parts == names, isolated == names || scene?.hasMore(than: names) != true { return showWhole() }
        selection = nil
        parts = names
        isolate(names)
    }

    /// The colours of a check belong to the model at rest.
    func turnOnGravity() {
        check.close()
        trial.start()
    }

    /// Back to the whole model. One of the parts that was tapped in the picture meanwhile stays selected.
    func showWhole() {
        if isolated.isEmpty || parts == isolated { (selection, parts) = (nil, []) }
        isolate([])
    }

    /// What the rows of the parts list are called.
    var listedTitles: [String] { (scene?.build.parts ?? []).map { nameWords(name: $0.title) } }

    /// The names of a part in that list, as a person or the assistant calls it.
    func names(titled title: String) -> [String]? {
        // It may say the number too, as in "Bolt × 8".
        let name = title.split(separator: " × ").first.map(String.init) ?? title
        guard let place = listedTitles.firstIndex(where: { $0.localizedCaseInsensitiveCompare(name) == .orderedSame }) else { return nil }
        return scene?.build.parts[place].names
    }

    /// The same as a tap in the list, for the assistant. No name is the whole model. False when there is no such part.
    func showAlone(partTitled title: String) -> Bool {
        if title.isEmpty {
            showWhole()
            return true
        }
        guard let names = names(titled: title).map(Set.init) else { return false }
        if isolated != names || parts != isolated { toggleAlone(names) }
        return true
    }

    private func isolate(_ names: Set<String>) {
        guard names != isolated, let scene else { return }
        isolated = scene.hasMore(than: names) ? names : []
        shown = scene.showing(isolated, after: shown)
    }

    /// A new build, with the same parts shown alone as long as it has them.
    private func take(_ scene: ModelScene) {
        if !isolated.isEmpty {
            let names = scene.names(for: isolated, in: self.scene)
            if parts == isolated { parts = names }
            isolated = scene.hasMore(than: names) ? names : []
        }
        self.scene = scene
        if !hasModel { hasModel = true }
        let isSheet = project.isExact && scene.build.readFiles.contains("workshop/sheet-metal.ts")
        if hasFlatPattern != isSheet { hasFlatPattern = isSheet }
        shown = scene.showing(isolated, after: shown)
    }

    // MARK: - Changes

    /// The value in force: the person's, or the model's own.
    func literal(of parameter: Parameter) -> String { project.overrides[parameter.name] ?? parameter.literal }

    func isChanged(_ parameter: Parameter) -> Bool { project.overrides[parameter.name] != nil }

    /// `gesture` names a continuous drag, which becomes one undo step however many values it passes through. `near` is where the
    /// finger has a joint, which is written down in round numbers.
    func set(_ parameter: Parameter, to literal: String, gesture: String? = nil, near: Double? = nil) {
        if gesture != nil, !isFixed, let goal = Double(literal) { trial.work(Joint(control: parameter.name), near: near ?? goal, goal: goal) }
        guard literal != self.literal(of: parameter) else { return }
        var overrides = project.overrides
        overrides[parameter.name] = literal == parameter.literal ? nil : literal
        change(overrides: overrides, gesture: gesture)
    }

    /// Several values at once. Returns the names the model does not have, and what comes of the others.
    @discardableResult
    func set(_ values: [String: String]) -> (unknown: [String], answer: Task<SceneAnswer?, Never>?) {
        var overrides = project.overrides
        var unknown: [String] = []
        for (name, literal) in values.sorted(by: { $0.key < $1.key }) {
            if let parameter = parameters.first(where: { $0.name == name }) {
                overrides[name] = literal == parameter.literal ? nil : literal
            } else {
                unknown.append(name)
            }
        }
        return (unknown, change(overrides: overrides))
    }

    // MARK: Of one thing in the scene

    /// What can be changed in one thing, when it is not the first.
    func controls(of item: SceneItem) async -> [Parameter] {
        await answered()
        return await stage.controls(item: item.item)
    }

    func literal(of parameter: Parameter, in item: SceneItem) -> String { item.values.first { $0.name == parameter.name }?.literal ?? parameter.literal }

    /// As `set(_:to:gesture:)`, for one thing alone, though others may show the same file.
    func set(_ parameter: Parameter, to literal: String, of item: SceneItem, gesture: String? = nil) {
        guard !isFixed, let place = items.firstIndex(where: { $0.item == item.item }), literal != self.literal(of: parameter, in: items[place]) else { return }
        let own = literal == parameter.literal ? nil : literal
        let joint = Joint(item: item.item, control: parameter.name)
        if gesture != nil, let goal = Double(literal) { trial.work(joint, near: goal, goal: goal) }
        trial.pose.changed(joint, to: Double(literal), isFromHand: gesture != nil)
        let change = SceneChange.of(item.item, [.value(value: SceneValue(name: parameter.name, literal: own))])
        if let gesture {
            hold([.item(item: item.item, part: .value(name: parameter.name))], for: gesture, onlyMoves: onlyMoves([parameter.name], of: item.item))
            held?.beside = change
        } else {
            endGesture()
            ask(.change(change))
        }
        items[place].values.removeAll { $0.name == parameter.name }
        if let own { items[place].values.append(ParameterOverride(name: parameter.name, literal: own)) }
        settle(\.canUndo, at: true)
        settle(\.canRedo, at: false)
        if gesture == nil { save() } else { go(.moved) }
    }

    func reset(_ parameter: Parameter) { set(parameter, to: parameter.literal) }

    var hasChangedParameters: Bool { parameters.contains(where: isChanged) }

    /// Every value as the model was written, in one undo step.
    func resetParameters() { change(overrides: [:]) }

    /// Change one value in the tree.
    func set(_ argument: OutlineArgument, to literal: String, gesture: String? = nil) throws {
        guard literal != argument.text else { return }
        let changed = try replaceLiteral(
            source: source, start: argument.start, end: argument.end, expected: argument.text, replacement: literal
        )
        var files = files
        files[project.start] = changed
        change(files: files, gesture: gesture)
    }

    /// Replace the text of the file the model starts in.
    func write(_ source: String) {
        var files = files
        files[project.start] = source
        write(files, start: project.start)
    }

    /// Replace the model's files, and say which one it starts in. A value whose parameter is gone does nothing, and counts
    /// again when that comes back.
    @discardableResult
    func write(_ files: [String: String], start: String) -> Task<SceneAnswer?, Never>? {
        guard !isFixed else { return closed }
        return change(files: files, start: start)
    }

    /// Take back the last step, whatever made it. The model is the earlier one when this returns. A press that the app makes
    /// for the person names the version it is for, and does nothing when somebody has changed the model since.
    @discardableResult
    func undo(at version: String? = nil) async -> SceneAnswer? { await step(.undo(at: version)) }
    @discardableResult
    func redo(at version: String? = nil) async -> SceneAnswer? { await step(.redo(at: version)) }

    @discardableResult
    private func step(_ step: SceneAsk, in view: String? = nil) async -> SceneAnswer? {
        settle(\.sight, at: nil)
        // What the person holds stays in their hand when an agent asks, and lifts when they ask for something else.
        if !step.isAgents, gesture != nil {
            save()
            letGo()
        }
        return await ask(step, in: view).value
    }

    // MARK: - History and ideas

    /// The steps are those of `view`, or of the one in front.
    func past(of view: String? = nil) async -> ScenePast {
        await answered()
        return await stage.past(of: view)
    }

    /// Show another version, or the newest one again.
    func look(at version: String?) async {
        settle(\.sight, at: nil)
        guard version != nil || isLook else { return }
        await step(.look(version))
    }

    /// Show the model as it was at a message. The screen turns to the idea that it was said in, so that the person can go back
    /// to it there.
    func look(like entry: ChatEntry) async {
        guard let version = entry.version else { return }
        if let place = entry.view, place != view, await past(of: place).views.contains(where: { $0.view == place && $0.end == nil }) { await show(place) }
        await look(at: version)
    }

    /// Look which versions that messages name are not in this scene. A conversation can come without its history.
    func find(_ entries: [ChatEntry]) async {
        let versions = Set(entries.compactMap(\.version))
        if !versions.isEmpty { missing.formUnion(await stage.missing(versions)) }
    }

    /// Whether the model can be shown as it was at a message.
    func canLook(like entry: ChatEntry) -> Bool { entry.version.map { !missing.contains($0) } ?? false }

    /// Show again what a picture showed: the version it was taken of, from the same side and cut open in the same place.
    func look(like sight: Vantage) async {
        guard case .done = await step(.look(sight.version)) else { return }
        showWhole()
        self.sight = sight
    }

    /// Make the model what it was at a version, as one step that Undo takes back.
    @discardableResult
    func goBack(to version: String) async -> SceneAnswer? {
        await step(.look(nil))
        return await step(.restore(version))
    }

    /// Start an idea from a version of what is in front, and go on in it.
    @discardableResult
    func startIdea(named name: String, from version: String?) async -> Bool {
        guard case .started(let view) = await step(.fork(name: name, at: version, by: nil)) else { return false }
        await step(.show, in: view)
        return true
    }

    /// Start an idea for an agent, from a version of `view` or from its newest. The screen stays where it is.
    func fork(_ view: String, named name: String, from version: String? = nil, by author: SceneAuthor?) async -> String? {
        guard case .started(let new) = await askForAgent(.fork(name: name, at: version, by: author), in: view) else { return nil }
        return new
    }

    func show(_ view: String) async { await step(.show, in: view) }

    /// Put an idea away. It can still be looked at, and used.
    @discardableResult
    func putAway(_ view: String) async -> SceneAnswer? { await step(.close(by: nil), in: view) }

    /// Take an idea into the one it was started from, and show that when the idea was in front. In a conflict nothing is done.
    @discardableResult
    func use(_ view: String, regardless: Bool = false, parts: [PartsChoice] = []) async -> SceneAnswer? {
        let answer = await step(.adopt(regardless: regardless, by: nil, parts: parts), in: view)
        if self.view == view, isFixed { await goOn() }
        return answer
    }

    /// What is said is about a model that can be changed: the newest version, and not of an idea that was put away.
    func goOn() async {
        await look(at: nil)
        if isFixed { await show(await stage.goesOn(in: view)) }
    }

    // MARK: - What agents work on

    /// The page of a view, once everything that was asked for before is in it. When the work there has ended it is the page
    /// of the view in which that goes on.
    func page(in view: String) async -> ModelPage? {
        // In its turn, so that nothing lands between reading it and keeping it.
        let task = Task { [weak self, stage, before = asking] () -> SceneAnswer? in
            let answer = await before?.value
            let view = await stage.goesOn(in: view)
            guard let self, !hasLeft, pages[view] == nil, let plain = await stage.recorded(view) else { return answer }
            pages[view] = ModelPage(plain, await stage.controls(of: plain.version) ?? [], of: self, on: stage)
            return answer
        }
        asking = task
        _ = await task.value
        return pages[await stage.goesOn(in: view)]
    }

    /// The same as it stands, if an agent works in the view.
    func openPage(in view: String?) -> ModelPage? { view.flatMap { pages[$0] } }

    /// How long an agent waits for the person's hand before it is told of it.
    private static let patience = Duration.seconds(20)

    /// What an agent asks for lands in its own view. The screen changes only when it shows that one. While the person has a
    /// hand on what it touches it waits for them, and is then asked again as it was. `nil` when it is not wanted any more, or
    /// the project is being closed.
    func askForAgent(_ ask: SceneAsk, in view: String, while isWanted: () -> Bool = { true }) async -> SceneAnswer? {
        let end = ContinuousClock.now + Self.patience
        while !isLeaving, isWanted() {
            let answer = await self.ask(ask, in: view, isForAgent: true).value
            guard case .held = answer, await handLifted(before: end) else { return answer }
        }
        return nil
    }

    /// An agent may change this view from now on and no other, or nothing any more: see `SceneKeeper.seat`.
    func seat(_ number: UInt32, named name: String, in view: String?) {
        asking = Task { [stage, before = asking] in
            let answer = await before?.value
            try? await stage.seat(number, named: name, in: view)
            return answer
        }
    }

    /// Wait until everything that was asked so far has its answer. What a finger asks for afterwards is not waited for.
    func answered() async { _ = await asking?.value }

    /// The model on the screen, when it is this version and finished.
    func finished(_ version: String) -> Build? { self.version == version && !isBuilding && !isHeld && failure == nil ? scene?.build : nil }

    /// The main one. Its picture stands for the project.
    var isMain: Bool { idea == nil && !isLook }

    /// The project as its files have it: with the start and the values of the main one, whatever is in front.
    var filed: Project {
        guard !isMain else { return project }
        var filed = project
        (filed.start, filed.overrides) = (written.project.start, written.project.overrides)
        return filed
    }

    /// Let something new, or something that is there, stand beside another thing. It is seen when it has its place.
    /// - Parameter isWanted: Asked before it lands, because whoever wants it may have been stopped while it was built.
    func place(_ placing: ScenePlacing, in view: String? = nil, by author: SceneAuthor? = nil, while isWanted: () -> Bool = { true }) async -> Placed {
        let view = view ?? self.view
        let end = ContinuousClock.now + Self.patience
        // Something can change while the thing is built. Its shape is kept, so to look again costs nothing.
        for _ in 0..<3 {
            // Whatever was asked before is in what it looks at.
            await answered()
            switch await stage.find(placing, in: view) {
            case .nowhere(let spot): return .nowhere(spot)
            case .taken: return .taken
            case .impossible: return .impossible
            case .refused(let words):
                refusedPart = words
                return .impossible
            case .found(let proposal):
                guard isWanted() else {
                    await stage.drop(proposal)
                    return .notWanted
                }
                let answer = await ask(.propose(proposal, by: author), in: view, isForAgent: author != nil).value
                switch answer {
                case .landed, .unchanged: return .done(proposal, answer)
                case .held: guard await handLifted(before: end) else { return .held }
                case .outOfDate, .untested: continue
                case .done, .started, .closed, .conflict, .refused, .worse, nil: return .impossible
                }
            }
        }
        return .held
    }

    enum Placed {
        case done(SceneProposal, SceneAnswer?)
        case nowhere(SceneSpot)
        case taken, held, impossible, notWanted
    }

    /// Give a thing in the scene another name or finish, or take it away, as one step. Its file stays, for another like it.
    @discardableResult
    func change(_ item: SceneItem, _ traits: [SceneTrait]) async -> SceneAnswer? {
        guard !isFixed, !traits.isEmpty else { return nil }
        endGesture()
        var change = SceneChange.of(item.item, traits)
        if item.item == items.first?.item, traits.contains(.there(is: false)) {
            await answered()
            guard let others = await stage.withoutFirst(version, of: items) else { return nil }
            change = others
        }
        // The files and values stay as they are here, and what stands in the scene is read from its page.
        hasOtherPage = true
        return await ask(.change(change)).value
    }

    /// What a trial starts from: the newest that is recorded, once it is drawn.
    func tried() async -> TrialModel {
        await settled()
        let page = await stage.plain()
        return await stage.trial(of: page, names: page.items.map(title))
    }

    /// Take over where a trial left things, as one step.
    func keep(_ changes: [SceneItemChange]) async -> Bool {
        guard !isFixed else { return false }
        guard !changes.isEmpty else { return true }
        endGesture()
        hasOtherPage = true
        return switch await ask(.change(SceneChange(files: [], start: nil, values: [], items: changes))).value {
        case .landed, .unchanged: true
        case .done, .started, .closed, .conflict, .outOfDate, .held, .refused, .untested, .worse, nil: false
        }
    }

    /// Another thing like one that is there, with the same values and finish.
    func add(another item: SceneItem) async -> String? {
        let traits: [SceneTrait] = item.values.map { .value(value: SceneValue(name: $0.name, literal: $0.literal)) } + (item.finish.map { [.finish(finish: $0)] } ?? [])
        return await add(named: title(of: item), path: item.model, files: [], traits: traits)
    }

    /// A model file of this project that nothing in the scene shows yet.
    func add(file path: String) async -> String? {
        await add(named: nameWords(name: URL(filePath: path).deletingPathExtension().lastPathComponent), path: path, files: [], traits: [])
    }

    /// The model that another project starts with. Its files are copied into this one, so neither changes with the other.
    func add(_ other: Project) async -> String? {
        do {
            let files = try await store.files(of: other).filter { isModelFile(path: $0.path) }
            let values: [SceneTrait] = other.overrides.sorted { $0.key < $1.key }.map { .value(value: SceneValue(name: $0.key, literal: $0.value)) }
            let words = other.name.lowercased().map { $0.isASCII && ($0.isLetter || $0.isNumber) ? $0 : "-" }
            let slug = String(words).split(separator: "-").joined(separator: "-").prefix(40)
            for number in 1..<10 {
                let folder = (slug.isEmpty ? "thing" : String(slug)) + (number == 1 ? "" : "-\(number)")
                // One file goes by the name itself. More stay together, because they name each other.
                let isOne = files.count == 1
                func path(_ path: String) -> String { isOne ? "\(folder).\(URL(filePath: path).pathExtension)" : "\(folder)/\(path)" }
                let copies = files.map { ProjectFile(path: path($0.path), bytes: $0.bytes) }
                guard let answer = await add(named: other.name, path: path(other.start), files: copies, traits: values) else { return nil }
                if answer != Self.taken { return answer }
            }
            return Self.taken
        } catch { return message(for: error) }
    }

    private static let taken = "Files with these names are here already."

    /// It stands right of the last thing, or behind it when there is no room. Returns why it does not.
    private func add(named name: String, path: String, files: [ProjectFile], traits: [SceneTrait]) async -> String? {
        await add(named: name) { .new(name: $0, path: path, files: files, traits: traits) }
    }

    /// `thing` gets the name that nothing here has yet.
    private func add(named name: String, _ thing: (String) -> ScenePlacing.Thing) async -> String? {
        guard !isFixed, let last = items.last else { return "There is nothing here yet. Say what you want to make." }
        endGesture()
        let names = Set(items.map { title(of: $0).lowercased() })
        let own = ([name] + (2..<100).map { "\(name) \($0)" }).first { !names.contains($0.lowercased()) } ?? name
        refusedPart = nil
        for side in [SceneSide.right, .behind, .left, .front] {
            switch await place(ScenePlacing(thing: thing(own), beside: last.item, side: side, gap: 20)) {
            case .done:
                save()
                return nil
            case .nowhere(.tooNarrow): continue
            case .nowhere(.noBox(_, let trouble)): return trouble ?? "There is nothing solid in it."
            case .taken: return Self.taken
            case .nowhere, .held, .impossible, .notWanted: return refusedPart ?? "It could not be added. Try again."
            }
        }
        return "There is no room beside “\(title(of: last))”."
    }

    /// A real thing at its own size. Its files are copied into the project, once for however many of it stand there.
    func add(_ thing: RealThing) async -> String? {
        guard let copies = await thing.copies(for: files) else { return "“\(thing.name)” could not be read." }
        if let problem = await add(named: thing.name, path: copies.path, files: copies.files, traits: []) { return problem }
        await showAll()
        return nil
    }

    // MARK: - Parts of the catalogue

    /// One of a part with what was chosen for it. Returns why it does not stand there.
    func add(_ part: PartsPick) async -> String? {
        if let problem = await add(named: part.title, { .part(name: $0, part: part.part, values: part.values) }) { return problem }
        await showAll()
        return nil
    }

    // MARK: - Parts of other projects

    func goods(of source: PartsSource) async -> PartsGoods? {
        await answered()
        return await stage.goods(of: source, in: view)
    }

    /// Take a part from another project and place it. Returns what stands in the way.
    func add(_ theirs: PartsBringing, named name: String) async -> PartsClash? {
        await answered()
        if let clash = await stage.clash(theirs, in: view) { return clash }
        return await added(await add(named: name) { .part(name: $0, part: theirs.part, values: [], theirs: theirs) })
    }

    /// One more of a part that is here already, as it is here.
    func add(held part: String, named name: String) async -> PartsClash? {
        await added(await add(named: name, path: partsPlace(part: part), files: [], traits: []))
    }

    private func added(_ problem: String?) async -> PartsClash? {
        if let problem { return PartsClash(words: problem, ways: []) }
        await showAll()
        return nil
    }

    /// Take a part that is here as the other project has it now, and place nothing. Returns what stands in the way.
    func update(_ theirs: PartsBringing) async -> PartsClash? {
        await answered()
        if let clash = await stage.clash(theirs, in: view) { return clash }
        return await change { [stage, view] in await stage.plan(theirs, in: view) }.map { PartsClash(words: $0, ways: []) }
    }

    private func readParts() {
        readingParts?.cancel()
        readingParts = Task { [weak self, stage] in
            let found = await stage.parts()
            if !Task.isCancelled { self?.settle(\.partsState, at: found) }
        }
    }

    /// What was updated last, while Undo takes back just that.
    var updatedPart: String? { updated.flatMap { $0.version == version && canUndo && !isFixed ? $0.title : nil } }

    /// Take the newer state of a part that the catalogue offers. Returns why it was not taken.
    func update(_ offer: PartsOffer) async -> String? {
        if let problem = await change(.take(parts: offer.parts)) { return problem }
        await caughtUp()
        updated = (offer.title, version)
        return nil
    }

    /// Do what the person chose about a part that is not built. Returns why it was not done.
    func putRight(_ trouble: PartsTrouble, by remedy: PartRemedy) async -> String? {
        switch remedy {
        case .putBack: return await change(.putBack(part: trouble.part, saved: await keeper.copies(of: trouble.part)))
        case .makeYours: return await change(.makeYours(part: trouble.part, things: trouble.things, prims: trouble.prims))
        case .take: return await change(.take(parts: trouble.takes))
        case .takeAway:
            guard let item = thing(of: trouble) else { return nil }
            await change(item, [.there(is: false)])
            return nil
        // It is set on a page of its own.
        case .set: return nil
        }
    }

    /// The thing in the scene that is this part.
    func thing(of trouble: PartsTrouble) -> SceneItem? { items.first { trouble.things.contains($0.item) } }

    /// Set a thing that is a part to what was chosen for it, and to nothing else.
    func set(_ item: SceneItem, to part: PartsPick) async -> String? {
        let gone = item.values.filter { old in !part.values.contains { $0.name == old.name } }
        let traits = part.values.map { SceneValue(name: $0.name, literal: $0.literal) } + gone.map { SceneValue(name: $0.name, literal: nil) }
        switch await change(item, traits.map { .value(value: $0) }) {
        case .landed, .unchanged: return nil
        case .done, .started, .closed, .conflict, .outOfDate, .held, .refused, .untested, .worse, nil: return Self.notDone
        }
    }

    private static let notDone = "That could not be done. Try again."

    /// Change the parts of the project as one step, once it was built with that and nothing lost its shape.
    private func change(_ wish: PartsWish) async -> String? { await change { [stage, view] in await stage.plan(wish, in: view) } }

    private func change(by plan: () async -> PartsPlan) async -> String? {
        guard !isFixed else { return Self.notDone }
        endGesture()
        // Something can land while it is built.
        for _ in 0..<3 {
            await answered()
            switch await plan() {
            case .refused(let words): return words
            case .ready(let proposal):
                switch await ask(.propose(proposal, by: nil)).value {
                case .landed, .unchanged:
                    save()
                    return nil
                case .outOfDate, .untested: continue
                case .done, .started, .closed, .conflict, .held, .refused, .worse, nil: return Self.notDone
                }
            }
        }
        return Self.notDone
    }

    /// What the person has to choose about parts before an idea can be used.
    func partQuestions(in view: String) async -> [PartsAsked] {
        await answered()
        return await stage.partQuestions(in: view)
    }

    /// What another device's version asks about parts, in words.
    func partQuestions(of question: OtherVersion) async -> [PartsAsked] { await stage.said(question.parts) }

    /// What the project says of its parts.
    func facts() async -> Data? {
        await answered()
        guard let file = await stage.main()?.others[PartFacts.file] else { return nil }
        return await stage.content(file)
    }

    // MARK: - What to buy and to make

    /// The list for the model as it is now. `nil` when it could not be made.
    func bill(designedFor design: Design) async -> BomList? {
        await caughtUp()
        return await stage.bill(version, designedFor: design)
    }

    /// Say something of the model's parts, or of who makes and sells them, as one step. What comes back is why not.
    @discardableResult
    func say(_ edits: [BomEdit], designedFor design: Design) async -> String? {
        switch await said(edits, designedFor: design) {
        case .done: nil
        case .refused(let why): why.words
        case .notDone: Self.notDone
        }
    }

    private enum Said {
        case done, notDone
        case refused(BomRefusal)
    }

    private func said(_ edits: [BomEdit], designedFor design: Design) async -> Said {
        guard !isFixed else { return .notDone }
        endGesture()
        while !hasLeft {
            await caughtUp()
            let number = asks
            guard let said = await stage.say(edits, of: version, designedFor: design) else { return .notDone }
            // Something was asked for meanwhile, which has to be in it.
            guard number == asks else { continue }
            switch said {
            case .same: return .done
            case .refused(let why): return .refused(why)
            case .file(let bytes): return await writeFacts(bytes) ? .done : .notDone
            }
        }
        return .notDone
    }

    /// Without `bytes` the project says nothing of its parts any more.
    private func writeFacts(_ bytes: Data?) async -> Bool {
        hasOtherPage = true
        let answer = await ask(.change(SceneChange(files: [ProjectFile(path: PartFacts.file, bytes: bytes)], start: nil, values: [], items: []))).value
        save()
        switch answer {
        case .landed, .unchanged: return true
        case .done, .started, .closed, .conflict, .outOfDate, .held, .refused, .untested, .worse, nil: return false
        }
    }

    /// For facts that nobody can read. Undo brings them back.
    func forgetFacts() async -> String? {
        guard !isFixed else { return Self.notDone }
        endGesture()
        await caughtUp()
        return await writeFacts(nil) ? nil : Self.notDone
    }

    /// An older app kept how parts are made beside the model. Here the model says it, so that it is undone, shared and brought
    /// together like the rest. What the model has no part for any more goes, and what it says already stays.
    private func movePicks() async {
        await caughtUp()
        guard isMain, !isFixed, let made = project.made else { return }
        let ways = Ways(design: .realistic, picked: picked)
        var names = made.filter { partWayNamed(word: $0.value) != nil && partPick(ways: ways, name: $0.key, within: nil) == nil }
        while !names.isEmpty {
            let edits = names.sorted { $0.key < $1.key }.map { BomEdit(of: .pieces(names: [$0.key]), word: "way", value: $0.value) }
            switch await said(edits, designedFor: project.design?.rule ?? .realistic) {
            case .done: names = [:]
            case .refused(.noPiece(let gone, isSure: true)) where !Set(gone).isDisjoint(with: names.keys): gone.forEach { names[$0] = nil }
            // Such as a model that cannot be read. The next time it is opened it may.
            case .refused, .notDone: return
            }
        }
        note { $0.made = nil }
    }

    /// The view moves back until everything in the scene can be seen, because something new stands at its edge.
    func showAll() async {
        await settled()
        showWhole()
        select(nil)
        look += 1
    }

    func rename(_ name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        project.name = name
        save()
    }

    /// Change what is written down about the project, not its model.
    func note(_ change: (inout Project) -> Void) {
        change(&project)
        save()
    }

    /// An answer that is word for word the one just above it is not said twice. What was done for it goes to that one.
    /// - Parameter view: The one it was at work in, where that need not be the one in front.
    func say(_ entry: ChatEntry, in view: String? = nil) {
        let entry = placed(entry, in: view)
        if entry.role == .assistant, entry.question == nil, entry.asks == nil, let last = project.chat.last,
           last.role == .assistant, last.question == nil, last.asks == nil, last.text == entry.text {
            (project.chat[project.chat.count - 1].version, project.chat[project.chat.count - 1].view) = (entry.version, entry.view)
            if let work = entry.work { project.chat[project.chat.count - 1].work = last.work?.joined(with: work) ?? work }
        } else {
            project.chat.append(entry)
        }
        save()
    }

    /// A message with the version and the view that it is about: those on the screen, unless it is said of another view.
    func placed(_ entry: ChatEntry, in view: String? = nil) -> ChatEntry {
        guard entry.role != .problem else { return entry }
        var entry = entry
        let page = openPage(in: view)
        (entry.version, entry.view) = (page?.version ?? version, page?.view ?? self.view)
        return entry
    }

    /// The person's last message, which what is done now is done for.
    var newestRequest: UUID? { project.chat.last { $0.role == .person }?.id }

    /// The number of a message or a choice of the person's that is made now.
    func nextNumber() -> UInt64 {
        let now = choiceSaid(project: ProjectChoice(usual: "", usualSince: 0, started: nil, startedSince: 0, only: "", onlySince: 0, said: project.said ?? 0)).said
        note { $0.said = now }
        return now
    }

    /// What was read from an older app is put right: numbers of the person's messages by their place, and the choices.
    func mend(_ choices: ProjectChoice, numbers: [Int: UInt64]) {
        let (model, said) = (choices.only.isEmpty ? nil : choices.only, choices.said == 0 ? nil : choices.said)
        let isSame = project.modelSince ?? 0 == choices.usualSince && project.threadsSince ?? 0 == choices.startedSince && project.onlyModel == model && project.onlySince ?? 0 == choices.onlySince && project.said == said
        guard !isSame || !numbers.isEmpty else { return }
        for (place, number) in numbers { project.chat[place].number = number }
        note { $0.threadsSince = choices.startedSince == 0 ? nil : choices.startedSince }
        note { ($0.modelSince, $0.onlyModel, $0.onlySince, $0.said) = (choices.usualSince == 0 ? nil : choices.usualSince, model, choices.onlySince == 0 ? nil : choices.onlySince, said) }
    }

    /// The person interrupted the work that the newest words began.
    func markInterrupted() {
        guard let place = project.chat.lastIndex(where: { $0.modelLine == nil }) else { return }
        project.chat[place].interrupted = true
        save()
    }

    /// Nothing was said at the end of this work, so it stays with the request it was for.
    func keep(_ work: WorkLog) {
        guard let place = project.chat.lastIndex(where: { $0.role == .person }) else { return }
        project.chat[place].work = work
        save()
    }

    /// What became of the assistant's own question.
    @discardableResult
    func settle(_ id: ChatEntry.ID, _ event: QuestionEvent, answer: String? = nil) -> QuestionEffect {
        guard let place = project.chat.firstIndex(where: { $0.id == id }), let effect = project.chat[place].question?.take(event) else { return .refuse }
        guard effect != .refuse else { return effect }
        if let answer {
            project.chat[place].question?.answer = answer
            project.chat[place].question?.answeredAt = .now
        }
        save()
        return effect
    }

    /// The assistant's newest question that nobody has answered.
    var openQuestion: ChatEntry? { project.chat.last { $0.question?.isOpen == true } }

    /// The newest request goes to a model on this device after all.
    func keepRequestHere() {
        guard let place = project.chat.lastIndex(where: { $0.role == .person }) else { return }
        project.chat[place].staysHere = true
        save()
    }

    /// The end of a drag: the next change starts a new undo step.
    func endGesture() {
        trial.pose.lift()
        guard gesture != nil else { return }
        letGo()
        // What a finger holds is recorded when it lifts, and no save before that has it.
        save()
    }

    /// A hand takes these, unless it has them already.
    private func hold(_ things: [SceneThing], for gesture: String, onlyMoves: Bool) {
        guard gesture != self.gesture else { return }
        letGo()
        (self.gesture, held) = (gesture, Held(sent: snapshot))
        ask(.hold(things))
        go(.took(onlyMoves: onlyMoves))
    }

    private func letGo() {
        guard gesture != nil else { return }
        gesture = nil
        trial.pose.lift()
        go(.lifted)
    }

    /// The rule says when the scene gets the newest value.
    private func go(_ event: SteerEvent) {
        let step = steerStep(steer: steer, event: event)
        steer = step.steer
        if step.sends, let held {
            let change = held.beside ?? Self.change(from: held.sent, to: snapshot)
            self.held?.sent = snapshot
            if change.files.isEmpty, change.start == nil, change.values.isEmpty, change.items.isEmpty {
                // It was brought back to where it was.
                go(.answered)
            } else {
                let answer = ask(.drag(change))
                Task { [weak self] in
                    _ = await answer.value
                    self?.go(.answered)
                }
            }
        }
        if step.lifts {
            held = nil
            ask(.lift)
        }
    }

    /// Whether these values do nothing else than move parts that are in the picture, so that nothing waits for a build.
    private func onlyMoves(_ values: [String], of item: String? = nil) -> Bool {
        guard let poses = scene?.poses(of: item), poses.onlyMoves(), !values.isEmpty else { return false }
        return values.allSatisfy { poses.works(control: $0) }
    }

    /// Whether a finger is on a control.
    var isHeld: Bool { gesture != nil }

    /// Wait until no finger is on a control, and say whether that came in time.
    func handLifted(before end: ContinuousClock.Instant) async -> Bool {
        while isHeld, !isLeaving, !Task.isCancelled {
            guard ContinuousClock.now < end else { return false }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return !isHeld && !isLeaving
    }

    /// Wait until what is recorded has been tried, so that what is on the screen is measured and no value under a finger.
    func atRest() async {
        repeat {
            while isHeld, !isLeaving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
            await settled()
        } while isHeld && !isLeaving && !Task.isCancelled
    }

    /// Weigh the model as it is once nothing moves. An answer that nobody waits for any more is thrown away, since the model
    /// may have changed since.
    func weigh(for ways: Ways) async {
        await atRest()
        guard !Task.isCancelled else { return }
        let asked = revision
        let found = isEmpty || failure != nil ? nil : try? await engine.weigh(source: source, overrides: overrideList, ways: ways)
        if !Task.isCancelled, revision == asked { weighing = found }
    }

    var snapshot: Snapshot { Snapshot(files: files, start: project.start, overrides: project.overrides) }

    /// The files and values that are not the same in both.
    static func differences(_ one: Snapshot, _ other: Snapshot) -> (files: [String], values: [String]) {
        let files = Set(one.files.keys).union(other.files.keys).filter { one.files[$0] != other.files[$0] }
        let values = Set(one.overrides.keys).union(other.overrides.keys).filter { one.overrides[$0] != other.overrides[$0] }
        return (files.sorted(), values.sorted())
    }

    static func change(from old: Snapshot, to new: Snapshot) -> SceneChange {
        let things = differences(new, old)
        return SceneChange(
            files: things.files.map { ProjectFile(path: $0, bytes: new.files[$0].map { Data($0.utf8) }) },
            start: new.start == old.start ? nil : new.start,
            values: things.values.map { SceneValue(name: $0, literal: new.overrides[$0]) }, items: []
        )
    }

    /// Wait until the scene has answered everything it was asked, so that `version` is the one that is shown.
    func caughtUp() async {
        while true {
            let number = asks
            _ = await asking?.value
            if number == asks { return }
        }
    }

    /// The answer where nothing can be changed. It is not the same as a change that changes nothing.
    private var closed: Task<SceneAnswer?, Never> { Task { .closed } }

    /// The person's own. What is left out stays as it is. An agent's change goes through `ModelPage.write`, which builds it first.
    @discardableResult
    private func change(
        files: [String: String]? = nil, start: String? = nil, overrides: [String: String]? = nil, gesture: String? = nil
    ) -> Task<SceneAnswer?, Never>? {
        guard !isFixed else { return closed }
        let step = Snapshot(files: files ?? self.files, start: start ?? project.start, overrides: overrides ?? project.overrides)
        guard step.files != self.files || step.start != project.start || step.overrides != project.overrides else { return nil }
        let things = Self.differences(step, snapshot)
        var answer: Task<SceneAnswer?, Never>?
        if let gesture {
            hold(
                things.files.map { .file(path: $0) } + things.values.map { .value(name: $0) }, for: gesture,
                onlyMoves: things.files.isEmpty && onlyMoves(things.values)
            )
        } else {
            let change = Self.change(from: snapshot, to: step)
            letGo()
            answer = ask(.change(change))
        }
        apply(step, isFromHand: gesture != nil)
        settle(\.canUndo, at: true)
        settle(\.canRedo, at: false)
        if gesture != nil { go(.moved) }
        return answer
    }

    /// Hand something to the scene, which answers in the order it was asked.
    @discardableResult
    private func ask(_ ask: SceneAsk, in view: String? = nil, isForAgent: Bool = false) -> Task<SceneAnswer?, Never> {
        let view = view ?? self.view
        switch ask {
        case .hold, .drag, .lift: break
        // What a hand gave last comes before anything else that the person does.
        default: if !ask.isAgents, !isForAgent { letGo() }
        }
        asks += 1
        show()
        // What lands where nobody looks is built when somebody asks for it.
        if !isForAgent || view == self.view { beginBuilding() }
        let task = Task { [weak self, stage, before = asking, number = asks] () -> SceneAnswer? in
            _ = await before?.value
            var problem: String?
            var answer: SceneAnswer?
            do {
                answer = try await stage.ask(ask, in: view)
            } catch {
                problem = message(for: error)
            }
            await self?.turnPages(after: ask, in: view, answer)
            let page = await stage.plain()
            let isKept = switch answer {
            case .landed, .unchanged, .done, .started: true
            case .closed, .conflict, .outOfDate, .held, .refused, .untested, .worse, nil: false
            }
            self?.heard(page, after: ask, number: number, isKept: isKept, isForAgent: isForAgent, problem: problem)
            return answer
        }
        asking = task
        return task
    }

    /// The pages of the views that this may have changed or ended.
    private func turnPages(after ask: SceneAsk, in view: String, _ answer: SceneAnswer?) async {
        switch ask {
        case .hold, .drag, .look, .show: return
        case .change, .write, .lift, .undo, .redo, .propose, .restore, .takeBack, .fork, .close, .adopt: break
        }
        var views: Set = [view]
        if case .landed(let other, _, _) = answer {
            views.insert(other)
            landings += 1
            // The project's files are those of the main one, also while another is on the screen.
            if other == SceneKeeper.mainView, self.view != other {
                (isPictured, isPhotographed) = (false, false)
                project.updatedAt = .now
                save()
            }
        }
        for view in views { await pages[view]?.turn() }
    }

    private func heard(_ page: ScenePlain, after ask: SceneAsk, number: Int, isKept: Bool, isForAgent: Bool, problem: String?) {
        // What an agent changed is not here yet.
        if isForAgent { hasOtherPage = true }
        switch ask {
        case .change, .write, .hold, .drag, .lift: if !isKept { hasOtherPage = true }
        case .undo, .redo, .propose, .restore, .takeBack, .look, .fork, .show, .close, .adopt: hasOtherPage = true
        }
        if let problem { failure = problem }
        // What the person did meanwhile is on its way there, and is in the page that comes after it.
        guard number == asks, !steer.waits else { return }
        let isElsewhere = page.view != view || page.isLook != isLook || page.isLook && page.version != version
        let isOther = page.version != version
        settle(\.view, at: page.view)
        settle(\.idea, at: page.name)
        settle(\.version, at: page.version)
        settle(\.isFixed, at: page.isFixed)
        settle(\.isLook, at: page.isLook)
        if hasOtherPage || isElsewhere {
            hasOtherPage = false
            if page.items != items || isElsewhere { revision += 1 }
            if isElsewhere { (selection, parts) = (nil, []) }
            // Also when something only moved.
            if isOther, isMain { (isPictured, isPhotographed) = (false, false) }
            let step = Snapshot(files: page.files.merging([page.start: ""]) { text, _ in text }, start: page.start, overrides: page.overrides)
            if step.files != files || step.start != project.start || step.overrides != project.overrides {
                apply(step, isChange: !isElsewhere)
                held?.sent = step
            } else if isOther, !isElsewhere {
                // Such as a question about the model, which is no text of it and has to reach the project's files all the same.
                project.updatedAt = .now
                save()
            }
        }
        for item in page.items {
            guard let known = items.first(where: { $0.item == item.item }), known.values != item.values else { continue }
            for name in Set(known.values.map(\.name) + item.values.map(\.name)) {
                let (old, new) = (known.values.first { $0.name == name }?.literal, item.values.first { $0.name == name }?.literal)
                if old != new { trial.pose.changed(Joint(item: item.item, control: name), to: new.flatMap(Double.init), isFromHand: false) }
            }
        }
        settle(\.items, at: page.items)
        settle(\.studies, at: page.others.filter { ProjectStudy.isStudy($0.key) })
        settle(\.picked, at: page.picked)
        settle(\.canUndo, at: page.canUndo)
        settle(\.canRedo, at: page.canRedo)
    }

    /// A drag comes through here with every step, and a view that has read something is laid out again when that is set, also
    /// to what it was.
    private func settle<Value: Equatable>(_ fact: ReferenceWritableKeyPath<ModelDocument, Value>, at value: Value) {
        if self[keyPath: fact] != value { self[keyPath: fact] = value }
    }

    /// Turning to another version is no change of the project.
    private func apply(_ snapshot: Snapshot, isChange: Bool = true, isFromHand: Bool = false) {
        let textChanged = snapshot.files != files || snapshot.start != project.start
        revision += 1
        let things = Self.differences(snapshot, self.snapshot)
        if textChanged { engine.setFiles(snapshot.files, start: snapshot.start, insteadOf: files) }
        for name in things.values {
            let literal = snapshot.overrides[name] ?? parameters.first { $0.name == name }?.literal
            trial.pose.changed(Joint(control: name), to: literal.flatMap(Double.init), isFromHand: isFromHand)
        }
        // A variant can bring values and joints of its own.
        let isOther = !Set(things.values).isDisjoint(with: variants)
        files = snapshot.files
        project.start = snapshot.start
        project.overrides = snapshot.overrides
        if isChange {
            project.updatedAt = .now
            if isMain { (isPictured, isPhotographed) = (false, false) }
        }
        if textChanged {
            readSource()
            // Byte ranges moved with the text. A drag in the tree keeps its row, which has the same start.
            if gesture == nil { selection = nil }
        } else if isOther {
            readControls()
        }
        if !textChanged { readFacts() }
        save()
    }

    private func readSource() {
        readControls()
        readFacts()
        outline = project.hasOutline ? modelOutline(source: source) : []
    }

    private func readControls() {
        if let readable = engine.controls(source: source, overrides: project.overrideList) { parameters = readable }
    }

    /// With every step of a drag, as a rule can move the end of another slider.
    private func readFacts() {
        settle(\.facts, at: engine.facts(source: source, overrides: project.overrideList))
    }

    // MARK: - Builds

    /// Wait until the newest change has been tried.
    func settled() async {
        // A model that is built already can be on the screen before the scene has said what it is.
        _ = await asking?.value
        guard isBuilding else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    /// The questions that the project has about its model, by path.
    func studyTexts() async -> [String: String] { await stage.studies(in: studies) }

    /// The version of the project that has this scene. `nil` when the model has moved on, is an idea that was not chosen, or could
    /// not be saved.
    func version(of scene: ModelScene) async -> String? {
        await saveNow()
        let version = await keeper.version()
        return self.scene?.id == scene.id && isMain && !isBuilding ? version : nil
    }

    /// Any version there is, as it is recorded, to draw it by itself.
    func still(of version: String) async -> SceneStill? {
        await caughtUp()
        return await stage.still(of: version)
    }

    /// The values that the model has a parameter for.
    var overrideList: [ParameterOverride] {
        let names = Set(parameters.map(\.name))
        return project.overrideList.filter { names.contains($0.name) }
    }

    private func beginBuilding() {
        savingGeometry?.cancel()
        resting?.cancel()
        guard !isBuilding else { return }
        isBuilding = true
        began = .now
        measurements.buildBegan()
    }

    private func hear(_ news: SceneNews) {
        if let scene = news.scene, scene.id != self.scene?.id {
            take(scene)
            // Some amounts are measured on the finished model.
            if project.isExact { readFacts() }
        }
        settle(\.failure, at: news.failure)
        settle(\.older, at: news.older)
        guard news.isSettled, news.asks == asks, isBuilding else { return }
        isBuilding = false
        let result: Result<ModelScene, any Error> =
            if let scene, failure == nil { .success(scene) } else { .failure(EngineError.Geometry(reason: failure ?? "")) }
        measurements.buildEnded(result, startingIn: project.start, source: source, in: ContinuousClock.now - (began ?? .now))
        let finished = waiting
        waiting = []
        for continuation in finished { continuation.resume() }
        saveGeometry()
        rest()
        readParts()
    }

    /// Everything in the scene as one file, once it is built.
    func export(_ format: ExportFormat) async throws -> Data {
        await settled()
        return try await stage.export(format)
    }

    // MARK: - Saving

    /// Writes half a second after the last change, so a drag is one write.
    private func save() {
        keeper.edited()
        saving?.cancel()
        saving = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            await self?.saveNow()
        }
    }

    /// Waits for the same quiet, so the values a drag passes through never reach the disk.
    private func saveGeometry() {
        savingGeometry = Task { [weak self, stage] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            self?.scene?.handover.take()
            self?.shown?.handover.take()
            await stage.save()
        }
    }

    /// Longer than the saves wait, because the picture is drawn dozens of times.
    private func rest() {
        guard !isPictured || !isPhotographed, isMain, scene != nil, failure == nil else { return }
        resting = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            guard let self else { return }
            await onRest?(self)
        }
    }

    func saveNow() async {
        saving?.cancel()
        saving = nil
        // One at a time, so that what one says of the disk holds when the next looks.
        let task = Task { [before = writing] in
            await before?.value
            await self.writeOut()
        }
        writing = task
        await task.value
    }

    /// The store tries again by itself. This goes on from there when it is written: the scene learns of it, and a version is recorded.
    private func waitForDisk() async {
        guard later == nil, await store.isUnwritten(.project(id)) else { return }
        later = Task { [weak self, store, id] in
            await store.written(.project(id))
            guard let self, !hasLeft else { return }
            later = nil
            await saveNow()
        }
    }

    private func writeOut() async {
        // While another version's files are written, nothing else is, and the scene has that version when it goes on.
        let edit = await keeper.willSave()
        _ = await asking?.value
        var before: (files: [String: String], others: [String: String], project: Project)?
        var paths: Set<String> = []
        var isSaved = false
        do {
            let copy = try await stage.copy()
            let first = copy.items.first
            let isMore = copy.items.count > 1 || first?.finish != nil || first?.place != nil
            if (self.project.isMoreThanFiles == true) != isMore { self.project.isMoreThanFiles = isMore ? true : nil }
            var project = self.project
            (project.start, project.overrides) = (copy.start, copy.overrides)
            let last = written
            before = last
            // Set before the wait, so that a save which starts meanwhile goes on from this one.
            written = (copy.files, copy.others, project)
            let unsure = unsure
            var writing = copy.files.filter { last.files[$0.key] != $0.value || unsure.contains($0.key) }.mapValues { Data($0.utf8) }
            // Undo can bring an earlier picture back.
            for (path, content) in copy.others where last.others[path] != content || unsure.contains(path) { writing[path] = await stage.content(content) }
            // The folder may have the only copy of what the scene cannot read.
            let gone = Set(last.files.keys).union(last.others.keys).union(unsure)
                .filter { copy.files[$0] == nil && copy.others[$0] == nil && !copy.unread.contains($0) }
            paths = gone.union(writing.keys)
            try await store.save(project, writing: writing, removing: Array(gone))
            isSaved = true
            self.unsure.subtract(paths)
            try await stage.copied(copy.version)
            if failure == unsaved { failure = nil }
            unsaved = nil
            // The project is whole without it, and an assembly with a mistake has none.
            do { try await store.saveLayer(stage.liveLayer(copy.version), of: id) } catch { store.log.notice("No USD of the scene: \(error)") }
        } catch {
            if !isSaved, let before {
                written = before
                unsure.formUnion(paths)
            }
            unsaved = "This project could not be saved yet: \(error.localizedDescription) Rev0 keeps it and tries again. Leave the app open until there is room."
            failure = unsaved
            await waitForDisk()
        }
        keeper.didSave(edit, isSaved)
    }

    /// The files are of another version now, with what other devices made. It is one change, which can be undone like any
    /// other. Whatever the person changed while the files were written stays theirs.
    private func takeLanded() async {
        guard !hasLeft, let (landed, all) = try? await store.again(id) else { return }
        let texts = Self.texts(of: all, in: landed), theirs = await Self.others(of: all, in: landed)
        let before = written
        written = (texts, theirs, landed)
        if project.name == before.project.name { project.name = landed.name }
        await changeMain { mine in
            var files = texts
            for path in Set(mine.files.keys).union(before.files.keys) where mine.files[path] != before.files[path] {
                guard let ours = mine.files[path], let theirs = texts[path], let old = before.files[path] else {
                    files[path] = mine.files[path]
                    continue
                }
                files[path] = bringText(old: old, first: ours, other: theirs)
            }
            var overrides = landed.overrides
            for name in Set(mine.overrides.keys).union(before.project.overrides.keys) where mine.overrides[name] != before.project.overrides[name] {
                overrides[name] = mine.overrides[name]
            }
            let start = mine.start == before.project.start ? landed.start : mine.start
            return Snapshot(files: files, start: files[start] == nil ? mine.start : start, overrides: overrides)
        } others: { [stage] mine in
            // Nobody can bring two pictures together, so one that the person has changed stays theirs.
            let files = Self.differing(theirs, from: mine, in: all).filter { mine[$0.path] == before.others[$0.path] }
            let facts = PartFacts.file, (old, ours) = (before.others[facts], mine[facts])
            guard ours != old, theirs[facts] != old, ours != theirs[facts] else { return files }
            func content(_ name: String?) async -> Data? { if let name { await stage.content(name) } else { nil } }
            let joined = bringFacts(old: await content(old), first: await content(ours), other: all.first { $0.path == facts }?.bytes)
            return files + [ProjectFile(path: facts, bytes: joined)]
        }
    }

    /// The files that are no text of a model and are others than here, or gone.
    private nonisolated static func differing(_ theirs: [String: String], from mine: [String: String], in all: [ProjectFile]) -> [ProjectFile] {
        all.filter { theirs[$0.path] != nil && theirs[$0.path] != mine[$0.path] }
            + mine.keys.filter { theirs[$0] == nil }.sorted().map { ProjectFile(path: $0, bytes: nil) }
    }

    /// Change the main one, which is what the project's files say, whatever is in front. It is recorded when this returns.
    /// `others` has its other files by the names of their contents, and answers which to change.
    private func changeMain(_ change: (Snapshot) -> Snapshot, others: ([String: String]) async -> [ProjectFile]) async {
        while true {
            _ = await asking?.value
            let number = asks
            guard let main = await stage.main() else { return }
            let more = await others(main.others)
            // Something was asked for meanwhile, which has to be in it.
            guard number == asks else { continue }
            let now = Snapshot(files: main.files, start: main.start, overrides: main.overrides)
            let next = change(now)
            // What is in front is read from its page.
            hasOtherPage = true
            (isPictured, isPhotographed) = (false, false)
            endGesture()
            var asked = Self.change(from: now, to: next)
            asked.files += more
            _ = await ask(.change(asked), in: main.view).value
            return save()
        }
    }

    /// Off the screen it keeps only what its newest model needs.
    func stand(behind isBehind: Bool) {
        // Nobody sees what a board does for a project that is not on the screen.
        if isBehind { bench.close() }
        Task { [engine, stage] in
            await engine.stand(behind: isBehind)
            if isBehind { await stage.releaseMemory() }
        }
    }

    /// Give back everything except what is on screen.
    func releaseMemory() async {
        await engine.releaseMemory()
        await stage.releaseMemory()
    }

    /// The project is going away: a build still running is of no use to anyone.
    func stop() {
        resting?.cancel()
        trial.stop()
        check.close()
        checks.leave()
        bench.close()
        isLeaving = true
        keeper.stop()
        engine.stop()
        stage.stop()
    }

    /// Save everything, including the finished geometry.
    func close() async {
        await saveNow()
        await keeper.record()
        savingGeometry?.cancel()
        await stage.save()
        await stage.tidy()
        // It is only saved, because the app left the screen, and goes on when that comes back.
        guard isLeaving else { return }
        hasLeft = true
        pages = [:]
        await stage.leave()
        // Nothing is drawn from here on.
        for continuation in waiting { continuation.resume() }
        waiting = []
    }
}

/// The one place an error becomes a sentence.
nonisolated func message(for error: any Error) -> String {
    switch error {
    case EngineError.Source(let line, let reason): "Line \(line): \(reason)"
    case EngineError.Geometry(let reason), EngineError.Unfinished(let reason): reason
    case SceneFault.NotRecorded(let reason), SceneFault.Unreadable(let reason): reason
    case SceneFault.Unknown: "This project was made by a newer version of Rev0. Update the app to open it."
    case StudyFault.Problems(let problems): problems.joined(separator: " ")
    case EngineError.StaleEdit: "That value changed a moment ago. Try again."
    case EngineError.Internal: "The model engine stopped. Your project is safe; undo the last change or try again."
    case SigningError.Form: "The signature could not be made."
    default: error.localizedDescription
    }
}
