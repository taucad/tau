import CryptoKit
import Foundation
import Metal
import Observation
import RevZeroCore

/// An open project, on the screen or off it: its files and values, and the newest geometry built from them.
///
/// Every change goes through `change`. It is here at once, and the project's scene (`SceneKeeper`) records it, draws it and
/// keeps the steps of Undo. What the scene says wins: when it could not keep a change, or took one back, its page is read.
@Observable
final class ModelDocument: Identifiable {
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
    /// What stands in the scene. The first is the model that the project starts with.
    private(set) var items: [SceneItem]
    private(set) var outline: [OutlineNode] = []
    private(set) var scene: ModelScene? {
        didSet { if scene?.id != oldValue?.id { check.drew() } }
    }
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
    private(set) var revision: UInt64 = 0
    /// The revision that last changed each file, by its path, and each value, by its name after a `=`. A change prepared
    /// against older ones of what it writes is refused where several agents work on the model.
    @ObservationIgnored private(set) var versions: [String: UInt64] = [:]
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
    @ObservationIgnored private var gesture: String? {
        didSet {
            guard gesture == nil else { return }
            let free = holding
            holding = []
            for continuation in free { continuation.resume() }
        }
    }
    /// Those who wait for the person's finger to lift.
    @ObservationIgnored private var holding: [CheckedContinuation<Void, Never>] = []
    /// How often the scene was asked for something, and the last of these, which waits for those before it.
    @ObservationIgnored private var asks = 0
    @ObservationIgnored private var asking: Task<SceneAnswer?, Never>?
    /// The scene has to be read again when it has answered everything.
    @ObservationIgnored private var hasOtherPage = false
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

    /// What one agent among several changed at once, so that it can take back this and nothing else.
    struct OwnChange {
        private weak var document: ModelDocument?
        let view: String
        /// The version it landed as. It is taken back while everything it wrote is as it was there.
        let version: String
        fileprivate let inverse: SceneChange

        init(of document: ModelDocument, at version: String, undoneBy inverse: SceneChange) {
            (self.document, view, self.version, self.inverse) = (document, document.view, version, inverse)
        }

        /// Whether it was made since this document was opened.
        func isOf(_ document: ModelDocument) -> Bool { self.document === document }
        /// The files and values it wrote, as `versions` names them.
        var names: [String] { inverse.files.map(\.path) + inverse.values.map { "=\($0.name)" } }
    }

    @ObservationIgnored let id: UUID
    /// The text of the file the model starts in.
    var source: String { files[about.start] ?? "" }
    /// Something can stand beside a model that has no text yet.
    var isEmpty: Bool { items.count < 2 && source.allSatisfy(\.isWhitespace) }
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
        versions = Dictionary(uniqueKeysWithValues: (Array(page.files.keys) + page.overrides.keys.map { "=\($0)" }).map { ($0, 1) })
        revision = 1
        let now = page.files.merging([page.start: ""]) { text, _ in text }
        self.files = now
        (view, idea, version, isFixed, isLook) = (page.view, page.name, page.version, page.isFixed, page.isLook)
        items = page.items
        (canUndo, canRedo) = (page.canUndo, page.canRedo)
        engine.setFiles(now, start: page.start, insteadOf: texts)
        readSource()
        keeper.onLanded = { [weak self] in await self?.takeLanded() }
        // It is of the main one, as the project's files say it.
        if let scene, isMain, now == texts, page.start == project.start, page.overrides == project.overrides { take(scene) }
        Task { [weak self, news = stage.news] in
            for await news in news { self?.hear(news) }
        }
        trial.document = self
        check.document = self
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
        if !isEmpty { show() }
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
            try await store.put(question.files.filter { modelPath(path: $0.path) != $0.path && $0.path != ProjectParts.manifest && !$0.path.hasPrefix(".") }, in: id)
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
        selection = instance.flatMap { instance in
            guard let start = instance.sourceStart, let end = instance.sourceEnd, start < end else { return nil }
            return start..<end
        }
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

    /// Back to the whole model. One of the parts that was tapped in the picture meanwhile stays selected.
    func showWhole() {
        if isolated.isEmpty || parts == isolated { (selection, parts) = (nil, []) }
        isolate([])
    }

    /// What the rows of the parts list are called.
    var listedTitles: [String] { (scene?.build.parts ?? []).map { nameWords(name: $0.title) } }

    /// The same as a tap in the list, for the assistant. No name is the whole model. False when there is no such part.
    func showAlone(partTitled title: String) -> Bool {
        if title.isEmpty {
            showWhole()
            return true
        }
        // It may say the number too, as in "Bolt × 8".
        let name = title.split(separator: " × ").first.map(String.init) ?? title
        guard let place = listedTitles.firstIndex(where: { $0.localizedCaseInsensitiveCompare(name) == .orderedSame }),
              let part = scene?.build.parts[place]
        else { return false }
        if isolated != Set(part.names) || parts != isolated { toggleAlone(Set(part.names)) }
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

    /// `gesture` names a continuous drag, which becomes one undo step however many values it passes through.
    func set(_ parameter: Parameter, to literal: String, gesture: String? = nil) {
        guard literal != self.literal(of: parameter) else { return }
        var overrides = project.overrides
        overrides[parameter.name] = literal == parameter.literal ? nil : literal
        change(overrides: overrides, gesture: gesture)
    }

    /// Several values at once, from the assistant. Returns the names the model does not have, and what comes of the others.
    @discardableResult
    func set(_ values: [String: String], by author: SceneAuthor? = nil) -> (unknown: [String], answer: Task<SceneAnswer?, Never>?) {
        var overrides = project.overrides
        var unknown: [String] = []
        for (name, literal) in values.sorted(by: { $0.key < $1.key }) {
            if let parameter = parameters.first(where: { $0.name == name }) {
                overrides[name] = literal == parameter.literal ? nil : literal
            } else {
                unknown.append(name)
            }
        }
        // Another choice can give the same name another value, or none, so what is set goes by all of them.
        return (unknown, change(overrides: overrides, by: author, reads: variants.map { .value(name: $0) }))
    }

    /// The names of the values that choose a variant.
    var variants: [String] { parameters.filter(\.isVariant).map(\.name) }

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

    /// The files with other text for a model that is one file, which may change the language it is in.
    func replaced(by source: String, startingIn start: String) -> (files: [String: String], start: String) {
        var files = files
        files[project.start] = nil
        files[start] = source
        return (files, start)
    }

    /// Replace the model's files, and say which one it starts in. A value whose parameter is gone does nothing, and counts
    /// again when that comes back.
    @discardableResult
    func write(_ files: [String: String], start: String, by author: SceneAuthor? = nil) -> Task<SceneAnswer?, Never>? {
        guard !isFixed else { return closed }
        return change(files: files, start: start, by: author)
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
            gesture = nil
        }
        return await ask(step, in: view).value
    }

    // MARK: - History and ideas

    func past() async -> ScenePast {
        _ = await asking?.value
        return await stage.past()
    }

    /// Show another version, or the newest one again.
    func look(at version: String?) async {
        settle(\.sight, at: nil)
        guard version != nil || isLook else { return }
        await step(.look(version))
    }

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

    /// The same for an agent, who was shown everything of the version `seen`. What the person holds stays in their hand.
    func goBack(to version: String, from seen: String, by author: SceneAuthor) async -> SceneAnswer? {
        if isLook { await step(.look(nil)) }
        return await ask(.takeBack(version, at: seen, by: author)).value
    }

    /// Start an idea from a version of what is in front, and go on in it.
    @discardableResult
    func startIdea(named name: String, from version: String?, by author: SceneAuthor? = nil) async -> Bool {
        guard case .started(let view) = await step(.fork(name: name, at: version, by: author)) else { return false }
        await step(.show, in: view)
        return true
    }

    func show(_ view: String) async { await step(.show, in: view) }

    /// Put an idea away. It can still be looked at, and used.
    @discardableResult
    func putAway(_ view: String, by author: SceneAuthor? = nil) async -> SceneAnswer? { await step(.close(by: author), in: view) }

    /// Take an idea into the one it was started from, and show that when the idea was in front. In a conflict nothing is done.
    @discardableResult
    func use(_ view: String, regardless: Bool = false, by author: SceneAuthor? = nil) async -> SceneAnswer? {
        let answer = await step(.adopt(regardless: regardless, by: author), in: view)
        if self.view == view, isFixed { await goOn() }
        return answer
    }

    /// What is said is about a model that can be changed: the newest version, and not of an idea that was put away.
    func goOn() async {
        await look(at: nil)
        guard isFixed else { return }
        let views = await past().views
        var place = views.first { $0.view == view }
        while let ended = place, let end = ended.end {
            let next = if case .takenInto(let taken) = end { taken } else { ended.from }
            place = views.first { $0.view == next }
        }
        if let place { await show(place.view) }
    }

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
    func place(_ placing: ScenePlacing, by author: SceneAuthor? = nil, while isWanted: () -> Bool = { true }) async -> Placed {
        let view = view
        // Something can change while the thing is built. Its shape is kept, so to look again costs nothing.
        for _ in 0..<3 {
            // Whatever was asked before is in what it looks at.
            _ = await asking?.value
            switch await stage.find(placing, in: view) {
            case .nowhere(let spot): return .nowhere(spot)
            case .taken: return .taken
            case .impossible: return .impossible
            case .found(let proposal):
                guard isWanted() else {
                    await stage.drop(proposal)
                    return .notWanted
                }
                let answer = await ask(.propose(proposal, by: author), in: view).value
                switch answer {
                case .landed, .unchanged: return .done(proposal, answer)
                case .held: return .held
                case .outOfDate: continue
                case .done, .started, .closed, .conflict, .refused, nil: return .impossible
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
    /// - Parameter work: That of the agent who does it, with the version it was shown. Otherwise it is the person.
    @discardableResult
    func change(_ item: SceneItem, _ traits: [SceneTrait], by work: (author: SceneAuthor, seen: String)? = nil) async -> SceneAnswer? {
        guard !isFixed, !traits.isEmpty else { return nil }
        if work == nil { endGesture() }
        // The files and values stay as they are here, and what stands in the scene is read from its page.
        hasOtherPage = true
        let items = traits.map { SceneItemChange(item: item.item, change: $0) }
        let change = SceneChange(files: [], start: nil, values: [], items: items)
        return await ask(work.map { .write(change, at: $0.seen, by: $0.author) } ?? .change(change)).value
    }

    /// What a trial starts from: the newest that is recorded, once it is drawn.
    func tried() async -> TrialModel {
        await settled()
        let page = await stage.plain()
        var files = page.files.map { ProjectFile(path: $0.key, bytes: Data($0.value.utf8)) }
        for (path, content) in page.others { files.append(ProjectFile(path: path, bytes: await stage.content(content))) }
        let values = page.overrides.map { ParameterOverride(name: $0.key, literal: $0.value) }.sorted { $0.name < $1.name }
        let things = page.items.map { item in
            // Only the first has values of its own.
            TrialThing(item: item.item, name: title(of: item), model: item.model, values: item == page.items.first ? values : [], place: item.place)
        }
        return TrialModel(files: files, things: things)
    }

    /// Take over where a trial left things, as one step.
    func keep(_ changes: [SceneItemChange]) async -> Bool {
        guard !isFixed else { return false }
        guard !changes.isEmpty else { return true }
        endGesture()
        hasOtherPage = true
        return switch await ask(.change(SceneChange(files: [], start: nil, values: [], items: changes))).value {
        case .landed, .unchanged: true
        case .done, .started, .closed, .conflict, .outOfDate, .held, .refused, nil: false
        }
    }

    /// What a thing in the scene is called.
    func title(of item: SceneItem) -> String {
        if let name = item.name { return name }
        if item == items.first { return project.name }
        return nameWords(name: URL(filePath: item.model).deletingPathExtension().lastPathComponent)
    }

    /// A real thing at its own size. Its files are copied into the project, once for however many of it stand there.
    func add(_ thing: RealThing) async -> String? {
        guard let copies = await thing.copies(for: files) else { return "“\(thing.name)” could not be read." }
        if let problem = await add(named: thing.name, path: copies.path, files: copies.files, traits: []) { return problem }
        await showAll()
        return nil
    }

    /// The view moves back until everything in the scene can be seen, because something new stands at its edge.
    func showAll() async {
        await settled()
        showWhole()
        select(nil)
        look += 1
    }

    private static let taken = "Files with these names are here already."

    /// It stands right of the last thing, or behind it when there is no room. Returns why it does not.
    private func add(named name: String, path: String, files: [ProjectFile], traits: [SceneTrait]) async -> String? {
        guard !isFixed, let last = items.last else { return "There is nothing here yet. Say what you want to make." }
        endGesture()
        let names = Set(items.map { title(of: $0).lowercased() })
        let own = ([name] + (2..<100).map { "\(name) \($0)" }).first { !names.contains($0.lowercased()) } ?? name
        for side in [SceneSide.right, .behind, .left, .front] {
            switch await place(ScenePlacing(thing: .new(name: own, path: path, files: files, traits: traits), beside: last.item, side: side, gap: 20)) {
            case .done:
                save()
                return nil
            case .nowhere(.tooNarrow): continue
            case .nowhere(.noBox(_, let trouble)): return trouble ?? "There is nothing solid in it."
            case .taken: return Self.taken
            case .nowhere, .held, .impossible, .notWanted: return "It could not be added. Try again."
            }
        }
        return "There is no room beside “\(title(of: last))”."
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
    func say(_ entry: ChatEntry) {
        var entry = entry
        // Nothing can be asked for while something is only looked at.
        if entry.role == .assistant { entry.version = version }
        if entry.role == .assistant, entry.question == nil, entry.asks == nil, let last = project.chat.last,
           last.role == .assistant, last.question == nil, last.asks == nil, last.text == entry.text {
            project.chat[project.chat.count - 1].version = entry.version
            if let work = entry.work { project.chat[project.chat.count - 1].work = last.work?.joined(with: work) ?? work }
        } else {
            project.chat.append(entry)
        }
        save()
    }

    /// The person's last message, which what is done now is done for.
    var newestRequest: UUID? { project.chat.last { $0.role == .person }?.id }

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
        guard gesture != nil else { return }
        gesture = nil
        ask(.lift)
        // What a finger holds is recorded when it lifts, and no save before that has it.
        save()
    }

    /// Whether a finger is on a control.
    var isHeld: Bool { gesture != nil }

    /// Wait until no finger is on a control. What an agent is told is told of what is recorded.
    func handLifted() async {
        while gesture != nil { await withCheckedContinuation { holding.append($0) } }
    }

    /// Wait until what is recorded has been tried, so that what is on the screen is measured and no value under a finger.
    func atRest() async {
        repeat {
            await handLifted()
            await settled()
        } while isHeld
    }

    /// Weigh the model as it is once nothing moves. An answer that nobody waits for any more is thrown away, since the model
    /// may have changed since.
    func weigh() async {
        await atRest()
        guard !Task.isCancelled else { return }
        let asked = revision
        let found = isEmpty || failure != nil ? nil : try? await engine.weigh(source: source, overrides: overrideList)
        if !Task.isCancelled, revision == asked { weighing = found }
    }

    var snapshot: Snapshot { Snapshot(files: files, start: project.start, overrides: project.overrides) }

    /// The files and values that are not the same in both.
    private static func differences(_ one: Snapshot, _ other: Snapshot) -> (files: [String], values: [String]) {
        let files = Set(one.files.keys).union(other.files.keys).filter { one.files[$0] != other.files[$0] }
        let values = Set(one.overrides.keys).union(other.overrides.keys).filter { one.overrides[$0] != other.overrides[$0] }
        return (files.sorted(), values.sorted())
    }

    private static func change(from old: Snapshot, to new: Snapshot) -> SceneChange {
        let things = differences(new, old)
        return SceneChange(
            files: things.files.map { ProjectFile(path: $0, bytes: new.files[$0].map { Data($0.utf8) }) },
            start: new.start == old.start ? nil : new.start,
            values: things.values.map { SceneValue(name: $0, literal: new.overrides[$0]) }, items: []
        )
    }

    /// What makes the model again what it was, as far as its files and values go.
    func change(backTo former: Snapshot) -> SceneChange { Self.change(from: snapshot, to: former) }

    /// Put back what one change wrote, and leave everything else as it is now. It is a change like any other, which the
    /// person can undo. The scene refuses it when somebody has changed the same since.
    func takeBack(_ change: OwnChange, by author: SceneAuthor) async -> SceneAnswer? {
        guard !isFixed else { return .closed }
        hasOtherPage = true
        // A value means something else under another choice.
        let reads = change.inverse.values.isEmpty ? [] : variants.map { SceneThing.value(name: $0) }
        return await ask(.write(change.inverse, at: change.version, reads: reads, by: author)).value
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

    /// What is left out stays as it is. An agent has seen the version that is shown, which [`caughtUp`] makes sure of.
    @discardableResult
    private func change(
        files: [String: String]? = nil, start: String? = nil, overrides: [String: String]? = nil, gesture: String? = nil, by author: SceneAuthor? = nil,
        reads: [SceneThing] = []
    ) -> Task<SceneAnswer?, Never>? {
        guard !isFixed else { return closed }
        let step = Snapshot(files: files ?? self.files, start: start ?? project.start, overrides: overrides ?? project.overrides)
        guard step.files != self.files || step.start != project.start || step.overrides != project.overrides else { return nil }
        let things = Self.differences(step, snapshot)
        let change = Self.change(from: snapshot, to: step)
        if let author {
            // What the person holds stays in their hand, and the scene answers whether this can land beside it.
            let answer = ask(.write(change, at: version, reads: reads, by: author))
            apply(step)
            return answer
        }
        let answer: Task<SceneAnswer?, Never>
        if let gesture {
            if gesture != self.gesture {
                if self.gesture != nil { ask(.lift) }
                ask(.hold(things.files.map { .file(path: $0) } + things.values.map { .value(name: $0) }))
            }
            answer = ask(.drag(change))
        } else {
            answer = ask(.change(change))
        }
        self.gesture = gesture
        apply(step)
        settle(\.canUndo, at: true)
        settle(\.canRedo, at: false)
        return answer
    }

    /// Hand something to the scene, which answers in the order it was asked.
    @discardableResult
    private func ask(_ ask: SceneAsk, in view: String? = nil) -> Task<SceneAnswer?, Never> {
        let view = view ?? self.view
        asks += 1
        show()
        beginBuilding()
        let task = Task { [weak self, stage, before = asking, number = asks] () -> SceneAnswer? in
            _ = await before?.value
            var problem: String?
            var answer: SceneAnswer?
            do {
                answer = try await stage.ask(ask, in: view)
            } catch {
                problem = message(for: error)
            }
            let page = await stage.plain()
            let isKept = switch answer {
            case .landed, .unchanged, .done, .started: true
            case .closed, .conflict, .outOfDate, .held, .refused, nil: false
            }
            self?.heard(page, after: ask, number: number, isKept: isKept, problem: problem)
            return answer
        }
        asking = task
        return task
    }

    private func heard(_ page: ScenePlain, after ask: SceneAsk, number: Int, isKept: Bool, problem: String?) {
        switch ask {
        case .change, .write, .hold, .drag, .lift: if !isKept { hasOtherPage = true }
        case .undo, .redo, .propose, .restore, .takeBack, .look, .fork, .show, .close, .adopt: hasOtherPage = true
        }
        if let problem { failure = problem }
        // What the person did meanwhile is on its way there, and is in the page that comes after it.
        guard number == asks else { return }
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
            if step.files != files || step.start != project.start || step.overrides != project.overrides { apply(step, isChange: !isElsewhere) }
        }
        settle(\.items, at: page.items)
        settle(\.canUndo, at: page.canUndo)
        settle(\.canRedo, at: page.canRedo)
    }

    /// A drag comes through here with every step, and a view that has read something is laid out again when that is set, also
    /// to what it was.
    private func settle<Value: Equatable>(_ fact: ReferenceWritableKeyPath<ModelDocument, Value>, at value: Value) {
        if self[keyPath: fact] != value { self[keyPath: fact] = value }
    }

    /// Turning to another version is no change of the project.
    private func apply(_ snapshot: Snapshot, isChange: Bool = true) {
        let textChanged = snapshot.files != files || snapshot.start != project.start
        revision += 1
        let things = Self.differences(snapshot, self.snapshot)
        for key in things.files + things.values.map({ "=\($0)" }) { versions[key] = revision }
        if textChanged { engine.setFiles(snapshot.files, start: snapshot.start, insteadOf: files) }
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
        save()
    }

    private func readSource() {
        readControls()
        outline = project.hasOutline ? modelOutline(source: source) : []
    }

    private func readControls() {
        if let readable = engine.controls(source: source, overrides: project.overrideList) { parameters = readable }
    }

    // MARK: - Builds

    /// Wait until the newest change has been tried.
    func settled() async {
        // A model that is built already can be on the screen before the scene has said what it is.
        _ = await asking?.value
        guard isBuilding else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    /// The model as it is recorded now, to take a picture of, with the version that it is. What the person's hand holds is
    /// not in it, and nor is the last good shape of something that does not build any more.
    func still() async -> (still: SceneStill, version: String)? {
        // The camera waits for the shapes of that version, and for nothing else.
        await caughtUp()
        let version = version
        return await stage.still(of: version).map { ($0, version) }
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
        if let scene = news.scene, scene.id != self.scene?.id { take(scene) }
        settle(\.failure, at: news.failure)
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
    }

    /// The view in front as it is recorded, which is what an agent is told. What the person holds is not in it.
    func recorded() async -> ScenePlain? {
        _ = await asking?.value
        return isLook ? nil : await stage.recorded(view)
    }

    /// The files and values that are on the screen otherwise than recorded, by the names they have in `versions`.
    func unrecorded(in plain: ScenePlain) -> [String] {
        let things = Self.differences(snapshot, Snapshot(files: plain.files.merging([plain.start: ""]) { text, _ in text }, start: plain.start, overrides: plain.overrides))
        return things.files + things.values.map { "=\($0)" }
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
        } others: { mine in
            // Nobody can bring two pictures together, so one that the person has changed stays theirs.
            Self.differing(theirs, from: mine, in: all).filter { mine[$0.path] == before.others[$0.path] }
        }
    }

    /// The files that are no text of a model and are others than here, or gone.
    private nonisolated static func differing(_ theirs: [String: String], from mine: [String: String], in all: [ProjectFile]) -> [ProjectFile] {
        all.filter { theirs[$0.path] != nil && theirs[$0.path] != mine[$0.path] }
            + mine.keys.filter { theirs[$0] == nil }.sorted().map { ProjectFile(path: $0, bytes: nil) }
    }

    /// Change the main one, which is what the project's files say, whatever is in front. It is recorded when this returns.
    /// `others` has its other files by the names of their contents, and answers which to change.
    private func changeMain(_ change: (Snapshot) -> Snapshot, others: ([String: String]) -> [ProjectFile]) async {
        while true {
            _ = await asking?.value
            let number = asks
            guard let main = await stage.main() else { return }
            // Something was asked for meanwhile, which has to be in it.
            guard number == asks else { continue }
            let now = Snapshot(files: main.files, start: main.start, overrides: main.overrides)
            let next = change(now)
            // What is in front is read from its page.
            hasOtherPage = true
            (isPictured, isPhotographed) = (false, false)
            endGesture()
            var asked = Self.change(from: now, to: next)
            asked.files += others(main.others)
            _ = await ask(.change(asked), in: main.view).value
            return save()
        }
    }

    /// Off the screen it keeps only what its newest model needs.
    func stand(behind isBehind: Bool) {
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
    case EngineError.Geometry(let reason): reason
    case SceneFault.NotRecorded(let reason), SceneFault.Unreadable(let reason): reason
    case SceneFault.Unknown: "This project was made by a newer version of Rev0. Update the app to open it."
    case EngineError.StaleEdit: "That value changed a moment ago. Try again."
    case EngineError.Internal: "The model engine stopped. Your project is safe; undo the last change or try again."
    case SigningError.Form: "The signature could not be made."
    default: error.localizedDescription
    }
}
