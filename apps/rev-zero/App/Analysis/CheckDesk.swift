import CoreGraphics
import Metal
import Observation
import RevZeroCore
import simd

/// One project's checks. The core says when a result may be on the screen (`core/src/protocol/check.rs`) and how it is looked at
/// (`check_look.rs`), and this does it.
///
/// It holds one field on the GPU, and nothing at all while no result is shown.
@Observable
final class CheckDesk {
    /// Stands in for the core's engine, for the demos.
    static var makeSource: (@MainActor () -> any CheckSource)?

    @ObservationIgnored private var state = checkInitial(drawing: 0) {
        didSet {
            if stage != state.stage { stage = state.stage }
            if isOutdated != state.isOutdated { isOutdated = state.isOutdated }
        }
    }
    private(set) var stage = CheckStage.off
    /// There was a result until the model changed.
    private(set) var isOutdated = false
    private(set) var outcome: CheckOutcome?
    private(set) var look = checkLookInitial()
    private(set) var paint: FieldPaint?
    /// What the person tapped. Without it the worst spot is marked.
    private(set) var tapped: FieldPaint.Spot?
    /// Where the marked spot is, in the points of the viewer. The viewer says so with each picture.
    private(set) var markPlace: CGPoint?
    /// Something is in front of it, or it is in the half that is cut away.
    private(set) var isMarkHidden = false
    var showsFindings = false
    /// The result in pictures, from when somebody first looks at the results.
    private(set) var pictures: [CheckPicture] = []
    private(set) var isPicturing = false
    /// The report that was written of this result, by its folder.
    private(set) var report: String?
    private(set) var isWriting = false
    /// Its page is open over the results.
    var openedReport: String?
    /// Why the last check ended by itself, until it has been said.
    var problem: String?

    @ObservationIgnored weak var document: ModelDocument?
    /// Takes the place of the next run.
    @ObservationIgnored private var kept: CheckOutcome?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var coloring: Task<Void, Never>?
    @ObservationIgnored private var picturing: Task<Void, Never>?

    /// What the project asks about its model.
    private(set) var studies: [ProjectStudy] = []
    private var asked: ProjectStudy.ID?
    @ObservationIgnored private var reading: Task<Void, Never>?
    /// It keeps what it worked out, so that the next answer costs less. There is none until somebody asks.
    @ObservationIgnored private var engine: StudyDesk?

    /// Without a question there is nothing to check.
    var isOffered: Bool { Self.makeSource != nil || !studies.isEmpty }
    /// The one that is worked out, or was last.
    var study: ProjectStudy? { studies.first { $0.id == asked } ?? studies.first }
    var isOn: Bool { stage != .off }
    var isShown: Bool { stage == .shown }
    var isCut: Bool { look.cut != nil }
    /// Which of the fields is on the model.
    var place: Int { Int(look.field) }
    var fields: [CheckField] { outcome?.fields ?? [] }
    var field: CheckField? { fields.indices.contains(place) ? fields[place] : nil }
    var mark: FieldPaint.Spot? { tapped ?? paint?.worst }
    /// How many times as far as it does the model is drawn to bend.
    var bending: Float { paint.map { Float(bendingDrawn(look: look, bends: $0.bends, enlarged: UInt32($0.enlarged))) } ?? 0 }

    // MARK: - What the person does

    /// Without a name it is the same as last time, or the first.
    func ask(_ study: ProjectStudy.ID? = nil) {
        if let study { asked = study }
        send(.ask)
    }

    /// Reads the studies of the project. `files` has the name of each one's content by its path.
    func find(_ files: [String: String], from stage: SceneKeeper) {
        reading?.cancel()
        // A result stands for what was asked, so another question takes it away as another model does.
        drew()
        reading = Task { [weak self] in
            var found: [ProjectStudy] = []
            for (path, content) in files.sorted(by: { $0.key < $1.key }) { found.append(ProjectStudy(path: path, text: await stage.content(content))) }
            if !Task.isCancelled { self?.studies = found }
        }
    }

    /// For a memory warning. The next answer takes longer.
    func release() { engine?.clear() }

    private func source() -> (any CheckSource)? {
        if let makeSource = Self.makeSource { return makeSource() }
        guard let study else { return nil }
        let engine = engine ?? StudyDesk(bytes: memoryPlan(available: UInt64(EngineHost.available)).engineCacheBytes)
        self.engine = engine
        return StudySource(study, at: engine)
    }

    func close() { send(.close) }

    /// Puts a result on the model that was worked out before, for the model as it is. It goes when the model changes, as one
    /// does that was asked for here.
    func show(_ outcome: CheckOutcome) {
        close()
        kept = outcome
        ask()
    }

    func show(_ place: Int) {
        guard isShown, place != self.place else { return }
        turn(.field(place: UInt32(clamping: place), count: UInt32(fields.count)))
        color()
    }

    func toggleCut() { turn(.cut) }
    func turnCut() { turn(.turn) }
    func moveCut(to share: Double) { turn(.move(share: share)) }
    func enlarge() { turn(.enlarge) }

    /// A tap beside the model goes back to the worst spot.
    func tap(_ spot: FieldPaint.Spot?) { tapped = spot }

    /// Draws the pictures once for each result.
    func takePictures(with renderer: Renderer?) async {
        if let picturing { return await picturing.value }
        guard let renderer, let outcome, let scene = document?.scene else { return }
        (pictures, isPicturing) = ([], true)
        let task = Task { [weak self, run = state.run] in
            do {
                try await CheckPictures.make(of: outcome, on: scene, renderer: renderer) { picture in
                    guard let self, self.state.run == run, self.isShown else { return }
                    self.pictures.append(picture)
                }
            } catch is CancellationError { return } catch {
                guard let self, state.run == run else { return }
                // Asked for again, they are drawn again.
                (problem, picturing) = ("The pictures could not be drawn.", nil)
            }
            if let self, state.run == run { isPicturing = false }
        }
        picturing = task
        await task.value
    }

    /// Writes the result down in the project: its numbers, its pictures and what was assumed. Once for each result, unless
    /// somebody has deleted the report since.
    func writeReport(in app: AppModel) async {
        guard !isWriting, let document, let outcome, let scene = document.scene else { return }
        if let report {
            if await app.store.reports(of: document.id).contains(where: { $0.name == report }) { return }
            (self.report, openedReport) = (nil, nil)
        }
        let run = state.run
        isWriting = true
        defer { if state.run == run { isWriting = false } }
        do {
            if !fields.isEmpty {
                await takePictures(with: app.renderer)
                // A report without a picture that belongs in it would look whole. What went wrong is said already.
                guard state.run == run, picturing != nil else { return }
            }
            let version = await document.version(of: scene)
            // The model may have changed while its version was recorded, and then the result is gone.
            guard state.run == run else { return }
            let written = try await app.write(outcome.report(with: pictures, version: version), in: document).report
            if state.run == run { report = written.name }
        } catch {
            if state.run == run { problem = message(for: error) }
        }
    }

    // MARK: - What the viewer asks

    /// Normal and offset of the cut in this scene, as the renderer takes it.
    var plane: SIMD4<Float>? {
        guard let cut = look.cut, let normal = ViewDirection(cut.side).cut, let bounds = document?.shown?.build.bounds,
              var low = SIMD3<Float>(bounds.min), var high = SIMD3<Float>(bounds.max) else { return nil }
        // What flows round a model reaches farther than the model.
        if look.needsCut, let inside = field?.inside {
            for corner in inside.corners { (low, high) = (simd_min(low, corner), simd_max(high, corner)) }
        }
        let ends = [dot(low, normal), dot(high, normal)]
        return SIMD4(normal, Float(cutOffset(share: cut.share, least: Double(min(ends[0], ends[1])), most: Double(max(ends[0], ends[1])))))
    }

    func marked(at place: CGPoint?, isHidden: Bool) {
        if markPlace != place { markPlace = place }
        if isMarkHidden != isHidden { isMarkHidden = isHidden }
    }

    /// The box of what goes on around the model, when that is what is shown.
    var surroundings: (low: SIMD3<Float>, high: SIMD3<Float>)? {
        guard look.needsCut, let corners = field?.inside?.corners, let first = corners.first else { return nil }
        return corners.reduce((first, first)) { (simd_min($0.0, $1), simd_max($0.1, $1)) }
    }

    /// The model is another one from now on.
    func drew() { send(.drawn(drawing: state.newest &+ 1)) }

    // MARK: - The rule and its effects

    private func send(_ event: CheckEvent) {
        let step = checkStep(view: state, event: event)
        if step.view != state { state = step.view }
        switch step.effect {
        case .none: break
        case .begin(let run, _): begin(run)
        case .show: color()
        case .end: clear()
        }
    }

    private func turn(_ event: CheckLookEvent) {
        let next = checkLookStep(look: look, event: event)
        // What was read belongs to the cut that it was read on.
        if next.cut != look.cut, tapped != nil { tapped = nil }
        if next != look { look = next }
    }

    private func clear() {
        work?.cancel()
        coloring?.cancel()
        picturing?.cancel()
        if !pictures.isEmpty { CheckPictures.forget() }
        (picturing, pictures, isPicturing) = (nil, [], false)
        (report, openedReport, isWriting) = (nil, nil, false)
        (work, coloring, outcome, paint, tapped, markPlace) = (nil, nil, nil, nil, nil, nil)
        (look, showsFindings) = (checkLookInitial(), false)
    }

    private func begin(_ run: UInt32) {
        clear()
        problem = nil
        if let kept {
            (outcome, self.kept) = (kept, nil)
            return send(.done(run: run))
        }
        guard let scene = document?.scene, let source = source() else { return send(.failed(run: run)) }
        work = Task { [weak self] in
            do {
                let outcome = try await source.check(scene)
                // The rule turns an answer away that comes too late, and then it must not be here either.
                guard let self, !Task.isCancelled, state.run == run, state.stage == .working else { return }
                self.outcome = outcome
                send(.done(run: run))
            } catch {
                guard let self, !Task.isCancelled, state.run == run, state.stage == .working else { return }
                problem = message(for: error)
                send(.failed(run: run))
            }
        }
    }

    /// Put the chosen field on the model. The one before stays until this one is there.
    private func color() {
        coloring?.cancel()
        guard let scene = document?.scene, let outcome, let field, let device = scene.meshes.values.first?.vertices.device else { return }
        let finding = field.worst(in: outcome)
        coloring = Task { [weak self, run = state.run, place] in
            let paint = await FieldPaint.make(field, of: outcome.meshes, finding: finding, on: scene, device: device)
            guard let self, !Task.isCancelled, state.run == run, isShown, self.place == place else { return }
            self.paint = paint
            tapped = nil
            if let paint { turn(.painted(hasSurface: paint.hasSurface)) }
        }
    }
}

extension ViewDirection {
    init(_ side: CutSide) {
        switch side {
        case .front: self = .insideFromFront
        case .right: self = .insideFromRight
        case .top: self = .insideFromTop
        }
    }
}
