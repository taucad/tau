import Foundation
import Metal
import Observation
import RevZeroCore

/// The open project: its text and values, and the newest geometry built from them.
///
/// Every change goes through `change`, which records an undo step, saves and asks for a build. The order
/// of builds is decided by `buildScheduleStep`, which is proved in `core/proofs`.
@Observable
final class ModelDocument: Identifiable {
    private(set) var project: Project
    private(set) var source: String
    private(set) var parameters: [Parameter] = []
    private(set) var outline: [OutlineNode] = []
    private(set) var scene: ModelScene?
    /// Why the newest text did not build. The last good geometry stays on screen.
    private(set) var failure: String?
    private(set) var schedule = buildScheduleInitial()
    /// Counts every change, so an edit prepared against older text can be refused.
    private(set) var revision: UInt64 = 0
    /// Bytes of the statement the person tapped, in the model or in the tree.
    var selection: Range<UInt32>?

    @ObservationIgnored let engine: EngineHost
    @ObservationIgnored private let store: ProjectStore
    @ObservationIgnored private var undoSteps: [Snapshot] = []
    @ObservationIgnored private var redoSteps: [Snapshot] = []
    @ObservationIgnored private var gesture: String?
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var savingGeometry: Task<Void, Never>?
    @ObservationIgnored private var waiting: [CheckedContinuation<Void, Never>] = []

    private struct Snapshot {
        var source: String
        var overrides: [String: String]
    }

    var id: UUID { project.id }
    var isBuilding: Bool { schedule.building != nil }
    var isEmpty: Bool { source.allSatisfy(\.isWhitespace) }
    private(set) var canUndo = false
    private(set) var canRedo = false

    init(project: Project, source: String, files: [ProjectFile], store: ProjectStore, device: any MTLDevice) {
        self.project = project
        self.source = source
        self.store = store
        engine = EngineHost(device: device, project: project, files: files)
        readSource()
    }

    /// Show the model. The engine answers from disk when nothing changed since it was last built.
    func open() {
        if !isEmpty { advance(.changed) }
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
        change(source: source, overrides: overrides, gesture: gesture)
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
        change(source: source, overrides: overrides)
        return unknown
    }

    func reset(_ parameter: Parameter) { set(parameter, to: parameter.literal) }

    /// Change one value in the tree.
    func set(_ argument: OutlineArgument, to literal: String, gesture: String? = nil) throws {
        guard literal != argument.text else { return }
        let changed = try replaceLiteral(
            source: source, start: argument.start, end: argument.end, expected: argument.text, replacement: literal
        )
        change(source: changed, overrides: project.overrides, gesture: gesture)
    }

    /// Replace the model's text. Values for parameters that no longer exist go with them.
    func write(_ source: String) {
        let names = Set(engine.controls(source: source).map(\.name))
        change(source: source, overrides: project.overrides.filter { names.contains($0.key) })
    }

    func undo() { restore(from: \.undoSteps, to: \.redoSteps) }
    func redo() { restore(from: \.redoSteps, to: \.undoSteps) }

    func rename(_ name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        project.name = name
        save()
    }

    func say(_ entry: ChatEntry) {
        project.chat.append(entry)
        save()
    }

    /// The end of a drag: the next change starts a new undo step.
    func endGesture() { gesture = nil }

    private func change(source: String, overrides: [String: String], gesture: String? = nil) {
        guard source != self.source || overrides != project.overrides else { return }
        if gesture == nil || gesture != self.gesture {
            undoSteps.append(Snapshot(source: self.source, overrides: project.overrides))
            // Text is small, but not without end.
            if undoSteps.count > 100 { undoSteps.removeFirst() }
            redoSteps.removeAll()
        }
        self.gesture = gesture
        apply(Snapshot(source: source, overrides: overrides))
    }

    private func restore(
        from: ReferenceWritableKeyPath<ModelDocument, [Snapshot]>, to: ReferenceWritableKeyPath<ModelDocument, [Snapshot]>
    ) {
        guard let step = self[keyPath: from].popLast() else { return }
        self[keyPath: to].append(Snapshot(source: source, overrides: project.overrides))
        gesture = nil
        apply(step)
    }

    private func apply(_ snapshot: Snapshot) {
        let textChanged = snapshot.source != source
        source = snapshot.source
        project.overrides = snapshot.overrides
        project.updatedAt = .now
        canUndo = !undoSteps.isEmpty
        canRedo = !redoSteps.isEmpty
        revision += 1
        if textChanged {
            readSource()
            // Byte ranges moved with the text. A drag in the tree keeps its row, which has the same start.
            if gesture == nil { selection = nil }
        }
        save()
        advance(.changed)
    }

    private func readSource() {
        parameters = engine.controls(source: source)
        outline = project.isAssembly ? [] : modelOutline(source: source)
    }

    // MARK: - Builds

    /// Wait until the newest text has been tried.
    func settled() async {
        guard schedule.building != nil else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    var overrideList: [ParameterOverride] {
        project.overrides.sorted { $0.key < $1.key }.map { ParameterOverride(name: $0.key, literal: $0.value) }
    }

    private func advance(_ event: BuildEvent, result: Result<ModelScene, any Error>? = nil) {
        savingGeometry?.cancel()
        let step = buildScheduleStep(state: schedule, event: event)
        schedule = step.next
        switch result {
        case .success(let scene) where step.show:
            self.scene = scene
            failure = nil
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
        }
    }

    private func start(_ revision: UInt64) {
        Task { [engine, source, overrideList] in
            let result: Result<ModelScene, any Error>
            do {
                result = .success(try await engine.build(source: source, overrides: overrideList))
            } catch {
                result = .failure(error)
            }
            advance(.finished(revision: revision, succeeded: (try? result.get()) != nil), result: result)
        }
    }

    // MARK: - Saving

    /// Writes half a second after the last change, so a drag is one write.
    private func save() {
        saving?.cancel()
        saving = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            await self?.saveNow()
        }
    }

    /// Waits for the same quiet, so the values a drag passes through never reach the disk.
    private func saveGeometry() {
        savingGeometry = Task { [engine] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            await engine.save()
        }
    }

    func saveNow() async {
        saving?.cancel()
        saving = nil
        do {
            try await store.save(project, source: source)
        } catch {
            failure = "This project could not be saved: \(error.localizedDescription)"
        }
    }

    /// The project is going away: a build still running is of no use to anyone.
    func stop() { engine.stop() }

    /// Save everything, including the picture for the project list and the finished geometry.
    func close(thumbnail: Data?) async {
        await saveNow()
        if let thumbnail { try? await store.saveThumbnail(thumbnail, of: id) }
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
    default: error.localizedDescription
    }
}
