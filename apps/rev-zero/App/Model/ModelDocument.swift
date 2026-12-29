import Foundation
import Metal
import Observation
import RevZeroCore

/// An open project, on the screen or off it: its files and values, and the newest geometry built from them.
///
/// Every change goes through `change`, which records an undo step, saves and asks for a build. The order
/// of builds is decided by `buildScheduleStep`, which is proved in `core/proofs`.
@Observable
final class ModelDocument: Identifiable {
    private(set) var project: Project { didSet { settleAbout() } }
    /// The project without its values and the time of its last change, for whatever shows one of its other facts. A drag
    /// changes `project` with every step, and a view that reads it is laid out again each time.
    private(set) var about: Project
    /// The text of every file of the model, by path. Most models have one.
    private(set) var files: [String: String]
    /// While the newest text cannot be read these are the last that could be, like the geometry on screen.
    private(set) var parameters: [Parameter] = []
    private(set) var outline: [OutlineNode] = []
    private(set) var scene: ModelScene?
    /// Whether there is one, for what need not follow each of them.
    private(set) var hasModel = false
    /// What the viewer and the room show: `scene`, or the parts of it that are shown alone.
    private(set) var shown: ModelScene?
    /// The names of those parts. Empty while the whole model is shown.
    private(set) var isolated: Set<String> = []
    /// Why the newest text did not build. The last good geometry stays on screen.
    private(set) var failure: String?
    private(set) var schedule = buildScheduleInitial()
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
    @ObservationIgnored private var undoSteps: [Snapshot] = []
    @ObservationIgnored private var redoSteps: [Snapshot] = []
    @ObservationIgnored private var gesture: String?
    @ObservationIgnored private var saving: Task<Void, Never>?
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
    @ObservationIgnored private var written: (files: [String: String], project: Project)

    struct Snapshot {
        var files: [String: String]
        var start: String
        var overrides: [String: String]
    }

    /// What one agent among several changed at once, so that it can take back this and nothing else.
    struct OwnChange {
        fileprivate weak var document: ModelDocument?
        fileprivate var before: Snapshot
        /// The files and values it wrote, as `versions` names them.
        fileprivate(set) var names: [String]
        /// Their versions before it and after it.
        var was: [String: UInt64]
        var became: [String: UInt64]

        /// Whether it was made since this document was opened. Another one of the same project counts versions anew.
        func isOf(_ document: ModelDocument) -> Bool { self.document === document }
    }

    @ObservationIgnored let id: UUID
    /// The text of the file the model starts in.
    var source: String { files[about.start] ?? "" }
    var isBuilding: Bool { schedule.building != nil }
    var isEmpty: Bool { source.allSatisfy(\.isWhitespace) }
    private(set) var canUndo = false
    private(set) var canRedo = false

    /// - Parameters:
    ///   - engine: One that has these files already.
    ///   - scene: The model as it was when the project was left, to be shown until the engine has built it.
    init(
        project: Project, files: [ProjectFile], store: ProjectStore, device: any MTLDevice, measurements: Measurements,
        engine: EngineHost? = nil, scene: ModelScene? = nil
    ) {
        id = project.id
        self.project = project
        about = Self.about(project)
        self.store = store
        self.measurements = measurements
        keeper = VersionKeeper(of: project.id, in: store)
        isPictured = store.isPictured(project)
        // Both are drawn from the same finished model.
        isPhotographed = isPictured && store.isPhotographed(project)
        let texts = Self.texts(of: files, in: project)
        written = (texts, project)
        versions = Dictionary(uniqueKeysWithValues: (Array(texts.keys) + project.overrides.keys.map { "=\($0)" }).map { ($0, 1) })
        revision = 1
        self.files = texts.merging([project.start: ""]) { text, _ in text }
        self.engine = engine ?? EngineHost(device: device, project: project, files: files, scene: scene)
        readSource()
        keeper.onLanded = { [weak self] in await self?.takeLanded() }
        if let scene { take(scene) }
    }

    /// Anything else in the folder is for the engine to read, and stays as it is.
    nonisolated static func texts(of files: [ProjectFile], in project: Project) -> [String: String] {
        files.reduce(into: [:]) { texts, file in
            guard modelPath(path: file.path) == file.path || file.path == project.start else { return }
            texts[file.path] = file.bytes.flatMap { String(data: $0, encoding: .utf8) }
        }
    }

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
        if !isEmpty { advance(.changed) }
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
            let texts = Self.texts(of: all, in: other)
            try await store.put(question.files.filter { modelPath(path: $0.path) != $0.path && $0.path != ProjectParts.manifest && !$0.path.hasPrefix(".") }, in: id)
            if other.name != project.name { project.name = other.name }
            change(files: texts, start: other.start, overrides: other.overrides)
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

    /// The selected part in plain words.
    var selectedTitle: String? {
        if !parts.isEmpty { return title(of: parts) }
        guard let selection else { return nil }
        return outline.last { $0.start <= selection.lowerBound && selection.upperBound <= $0.end }.map { Naming.operation($0).title }
    }

    private func title(of names: Set<String>) -> String? {
        // An edit can take the part away.
        guard let name = names.first, let line = scene?.build.parts.first(where: { $0.names.contains(name) }) else { return nil }
        return names.count == 1 ? Naming.part(name).title ?? project.name : "\(Naming.words(line.title)) × \(names.count)"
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
    var listedTitles: [String] { (scene?.build.parts ?? []).map { Naming.words($0.title) } }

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

    /// Several values at once, from the assistant. Returns the names the model does not have.
    func set(_ values: [String: String]) -> [String] {
        var overrides = project.overrides
        var unknown: [String] = []
        for (name, literal) in values.sorted(by: { $0.key < $1.key }) {
            if let parameter = parameters.first(where: { $0.name == name }) {
                overrides[name] = literal == parameter.literal ? nil : literal
            } else {
                unknown.append(name)
            }
        }
        change(overrides: overrides)
        return unknown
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

    /// The files with other text for a model that is one file, which may change the language it is in.
    func replaced(by source: String, startingIn start: String) -> (files: [String: String], start: String) {
        var files = files
        files[project.start] = nil
        files[start] = source
        return (files, start)
    }

    /// Replace the model's files, and say which one it starts in. Values for parameters that no longer exist go with them,
    /// but text that cannot be read says nothing about which exist.
    func write(_ files: [String: String], start: String) {
        // An assembly's parameters depend on its other files, so the engine needs those first.
        engine.setFiles(files, start: start, insteadOf: self.files)
        let names = engine.controls(source: files[start] ?? "").map { Set($0.map(\.name)) }
        change(files: files, start: start, overrides: project.overrides.filter { names?.contains($0.key) ?? true })
    }

    func undo() { restore(from: \.undoSteps, to: \.redoSteps) }
    func redo() { restore(from: \.redoSteps, to: \.undoSteps) }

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
        if entry.role == .assistant, entry.question == nil, entry.asks == nil, let last = project.chat.last,
           last.role == .assistant, last.question == nil, last.asks == nil, last.text == entry.text {
            if let work = entry.work { project.chat[project.chat.count - 1].work = last.work?.joined(with: work) ?? work }
        } else {
            project.chat.append(entry)
        }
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
        guard gesture != nil else { return }
        gesture = nil
        keeper.recordSoon()
    }

    /// Whether a finger is on a control.
    var isHeld: Bool { gesture != nil }

    var snapshot: Snapshot { Snapshot(files: files, start: project.start, overrides: project.overrides) }

    /// The files and values, as `versions` names them, that are not the same in both.
    private static func differences(_ one: Snapshot, _ other: Snapshot) -> [String] {
        let files = Set(one.files.keys).union(other.files.keys).filter { one.files[$0] != other.files[$0] }
        let values = Set(one.overrides.keys).union(other.overrides.keys).filter { one.overrides[$0] != other.overrides[$0] }
        return files + values.map { "=\($0)" }
    }

    /// What has changed since `before`, when nobody else came in between.
    func change(since before: Snapshot, _ versions: [String: UInt64]) -> OwnChange {
        let names = Self.differences(before, snapshot)
        return OwnChange(document: self, before: before, names: names, was: versions.filter { names.contains($0.key) }, became: self.versions.filter { names.contains($0.key) })
    }

    /// Put back what one change wrote, and leave everything else as it is now. It is a change like any other, which the
    /// person can undo.
    func takeBack(_ change: OwnChange) {
        var next = snapshot
        for name in change.names {
            if name.hasPrefix("=") {
                let value = String(name.dropFirst())
                next.overrides[value] = change.before.overrides[value]
            } else {
                next.files[name] = change.before.files[name]
            }
        }
        if next.files[next.start] == nil { next.start = change.before.start }
        self.change(files: next.files, start: next.start, overrides: next.overrides)
    }

    /// Whether files, or values, can be written by somebody who read what `seen` says: nobody has changed any of them since.
    func takes(_ files: [String: String], seen: [String: UInt64]) -> Bool {
        takes(Set(files.keys).union(self.files.keys).filter { files[$0] != self.files[$0] }, seen: seen)
    }

    func takes(_ names: some Sequence<String>, seen: [String: UInt64]) -> Bool {
        changeLands(written: names.map { Written(base: seen[$0] ?? 0, current: versions[$0] ?? 0) })
    }

    /// What is left out stays as it is.
    private func change(files: [String: String]? = nil, start: String? = nil, overrides: [String: String]? = nil, gesture: String? = nil) {
        let step = Snapshot(files: files ?? self.files, start: start ?? project.start, overrides: overrides ?? project.overrides)
        guard step.files != self.files || step.start != project.start || step.overrides != project.overrides else { return }
        if gesture == nil || gesture != self.gesture {
            undoSteps.append(snapshot)
            // Text is small, but not without end.
            if undoSteps.count > 100 { undoSteps.removeFirst() }
            redoSteps.removeAll()
        }
        self.gesture = gesture
        apply(step)
    }

    private func restore(
        from: ReferenceWritableKeyPath<ModelDocument, [Snapshot]>, to: ReferenceWritableKeyPath<ModelDocument, [Snapshot]>
    ) {
        guard let step = self[keyPath: from].popLast() else { return }
        self[keyPath: to].append(snapshot)
        gesture = nil
        apply(step)
    }

    private func apply(_ snapshot: Snapshot) {
        let textChanged = snapshot.files != files || snapshot.start != project.start
        revision += 1
        for key in Self.differences(snapshot, self.snapshot) { versions[key] = revision }
        if textChanged { engine.setFiles(snapshot.files, start: snapshot.start, insteadOf: files) }
        files = snapshot.files
        project.start = snapshot.start
        project.overrides = snapshot.overrides
        project.updatedAt = .now
        (isPictured, isPhotographed) = (false, false)
        if canUndo == undoSteps.isEmpty { canUndo.toggle() }
        if canRedo == redoSteps.isEmpty { canRedo.toggle() }
        if textChanged {
            readSource()
            // Byte ranges moved with the text. A drag in the tree keeps its row, which has the same start.
            if gesture == nil { selection = nil }
        }
        save()
        advance(.changed)
    }

    private func readSource() {
        if let readable = engine.controls(source: source) { parameters = readable }
        outline = project.hasOutline ? modelOutline(source: source) : []
    }

    // MARK: - Builds

    /// Wait until the newest text has been tried.
    func settled() async {
        guard schedule.building != nil else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    var overrideList: [ParameterOverride] { project.overrideList }

    private func advance(_ event: BuildEvent, result: Result<ModelScene, any Error>? = nil) {
        savingGeometry?.cancel()
        resting?.cancel()
        let step = buildScheduleStep(state: schedule, event: event)
        schedule = step.next
        switch result {
        case .success(let scene) where step.show:
            take(scene)
            if failure != nil { failure = nil }
        case .failure(let error): failure = message(for: error)
        default: break
        }
        if let revision = step.start {
            start(revision)
        } else if schedule.building == nil {
            let finished = waiting
            waiting = []
            for continuation in finished { continuation.resume() }
            saveGeometry()
            rest()
        }
    }

    private func start(_ revision: UInt64) {
        Task { [engine, source, overrideList, measurements, entry = project.start] in
            let began = ContinuousClock.now
            measurements.buildBegan()
            let result: Result<ModelScene, any Error>
            do {
                result = .success(try await engine.build(source: source, overrides: overrideList))
            } catch {
                result = .failure(error)
            }
            measurements.buildEnded(result, startingIn: entry, source: source, in: ContinuousClock.now - began)
            advance(.finished(revision: revision, succeeded: (try? result.get()) != nil), result: result)
        }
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
        savingGeometry = Task { [weak self, engine] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            self?.scene?.handover.take()
            self?.shown?.handover.take()
            await engine.save()
        }
    }

    /// Longer than the saves wait, because the picture is drawn dozens of times.
    private func rest() {
        guard !isPictured || !isPhotographed, scene != nil, failure == nil else { return }
        resting = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            guard let self else { return }
            await onRest?(self)
        }
    }

    func saveNow() async {
        saving?.cancel()
        saving = nil
        let edit = await keeper.willSave()
        let (before, now) = (written, (files: files, project: project))
        // Set before the wait, so that a save which starts meanwhile goes on from this one.
        written = now
        var isSaved = false
        do {
            try await store.save(
                now.project, writing: now.files.filter { before.files[$0.key] != $0.value }, removing: before.files.keys.filter { now.files[$0] == nil }
            )
            isSaved = true
        } catch {
            written = before
            failure = "This project could not be saved: \(error.localizedDescription)"
        }
        keeper.didSave(edit, isSaved)
    }

    /// The files are of another version now, with what other devices made. It is one change, which can be undone like any
    /// other. Whatever the person changed while the files were written stays theirs.
    private func takeLanded() async {
        guard let (landed, texts) = try? await store.again(id) else { return }
        let before = written
        written = (texts, landed)
        var files = texts
        for path in Set(self.files.keys).union(before.files.keys) where self.files[path] != before.files[path] {
            guard let mine = self.files[path], let theirs = texts[path], let old = before.files[path] else {
                files[path] = self.files[path]
                continue
            }
            files[path] = bringText(old: old, first: mine, other: theirs)
        }
        var overrides = landed.overrides
        for name in Set(project.overrides.keys).union(before.project.overrides.keys) where project.overrides[name] != before.project.overrides[name] {
            overrides[name] = project.overrides[name]
        }
        if project.name == before.project.name { project.name = landed.name }
        let start = project.start == before.project.start ? landed.start : project.start
        change(files: files, start: files[start] == nil ? project.start : start, overrides: overrides)
    }

    /// Off the screen it keeps only what its newest model needs.
    func stand(behind isBehind: Bool) { Task { [engine] in await engine.stand(behind: isBehind) } }

    /// The project is going away: a build still running is of no use to anyone.
    func stop() {
        resting?.cancel()
        keeper.stop()
        engine.stop()
    }

    /// Save everything, including the finished geometry.
    func close() async {
        gesture = nil
        await saveNow()
        await keeper.record()
        savingGeometry?.cancel()
        await engine.save()
        await engine.tidy()
    }
}

/// The one place an error becomes a sentence.
nonisolated func message(for error: any Error) -> String {
    switch error {
    case EngineError.Source(let line, let reason): "Line \(line): \(reason)"
    case EngineError.Geometry(let reason): reason
    case EngineError.StaleEdit: "That value changed a moment ago. Try again."
    case EngineError.Internal: "The model engine stopped. Your project is safe; undo the last change or try again."
    case SigningError.Form: "The signature could not be made."
    default: error.localizedDescription
    }
}
