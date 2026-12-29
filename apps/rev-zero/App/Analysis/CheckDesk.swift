import Foundation
import Observation
import RevZeroCore
import simd

/// One project's checks. The core says when a result may be on the screen (`core/src/protocol/check.rs`), and this does it.
///
/// It holds one field on the GPU, and nothing at all while no result is shown.
@Observable
final class CheckDesk {
    /// Makes a source for each check. `nil` as long as the app has no engine for it, and then nobody is offered a check.
    static var makeSource: (@MainActor () -> any CheckSource)?

    /// A cut through the model, with the near side taken away.
    struct Cut: Equatable {
        var side: ViewDirection
        /// How much of the model is behind it, from 0 to 1.
        var share = 0.5

        /// The sides it can be made from, in the order in which a button goes through them.
        static let sides: [ViewDirection] = [.insideFromFront, .insideFromRight, .insideFromTop]
    }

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
    /// Which of its fields is on the model.
    private(set) var place = 0
    private(set) var paint: FieldPaint?
    /// Bending as far as it can be seen, and not as far as it is.
    var isEnlarged = true
    private(set) var cut: Cut?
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
    /// Why the last check ended by itself, until it has been said.
    var problem: String?

    @ObservationIgnored weak var document: ModelDocument?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var coloring: Task<Void, Never>?
    @ObservationIgnored private var picturing: Task<Void, Never>?

    var isOn: Bool { stage != .off }
    var isShown: Bool { stage == .shown }
    var isCut: Bool { cut != nil }
    var fields: [CheckField] { outcome?.fields ?? [] }
    var field: CheckField? { fields.indices.contains(place) ? fields[place] : nil }
    var mark: FieldPaint.Spot? { tapped ?? paint?.worst }
    /// What only goes on around the model can be seen in a cut alone.
    var needsCut: Bool { paint.map { !$0.hasSurface } ?? false }
    /// How many times as far as it does the model is drawn to bend. In a cut it is drawn as it is, because the face of the
    /// cut does not bend with it.
    var bending: Float { paint.map { !$0.bends || isCut ? 0 : isEnlarged ? Float($0.enlarged) : 1 } ?? 0 }

    // MARK: - What the person does

    func ask() { send(.ask) }
    func close() { send(.close) }

    func show(_ place: Int) {
        guard isShown, place != self.place, fields.indices.contains(place) else { return }
        self.place = place
        color()
    }

    func toggleCut() {
        guard !needsCut else { return }
        cut = isCut ? nil : Cut(side: .insideFromFront)
        tapped = nil
    }

    func turnCut() {
        guard let cut, let now = Cut.sides.firstIndex(of: cut.side) else { return }
        self.cut = Cut(side: Cut.sides[(now + 1) % Cut.sides.count])
        tapped = nil
    }

    func moveCut(to share: Double) {
        cut?.share = min(max(share, 0), 1)
        if tapped != nil { tapped = nil }
    }

    /// A tap beside the model goes back to the worst spot.
    func tap(_ spot: FieldPaint.Spot?) { tapped = spot }

    /// Draws the pictures once for each result.
    func takePictures(with renderer: Renderer?) async {
        guard picturing == nil, let renderer, let outcome, let scene = document?.scene else { return }
        isPicturing = true
        let task = Task { [weak self, run = state.run] in
            do {
                try await CheckPictures.make(of: outcome, on: scene, renderer: renderer) { picture in
                    guard let self, self.state.run == run, self.isShown else { return }
                    self.pictures.append(picture)
                }
            } catch is CancellationError { return } catch { self?.problem = "The pictures could not be drawn." }
            if let self, state.run == run { isPicturing = false }
        }
        picturing = task
        await task.value
    }

    // MARK: - What the viewer asks

    /// Normal and offset of the cut in this scene, as the renderer takes it.
    var plane: SIMD4<Float>? {
        guard let cut, let normal = cut.side.cut, let bounds = document?.shown?.build.bounds,
              var low = SIMD3<Float>(bounds.min), var high = SIMD3<Float>(bounds.max) else { return nil }
        // What flows round a model reaches farther than the model.
        if needsCut, let inside = field?.inside {
            for corner in inside.corners { (low, high) = (simd_min(low, corner), simd_max(high, corner)) }
        }
        let ends = [dot(low, normal), dot(high, normal)]
        // Not quite to either end, where there would be nothing left or nothing cut.
        let share = Float(0.01 + 0.98 * cut.share), least = min(ends[0], ends[1]), most = max(ends[0], ends[1])
        return SIMD4(normal, least + (most - least) * share)
    }

    func marked(at place: CGPoint?, isHidden: Bool) {
        if markPlace != place { markPlace = place }
        if isMarkHidden != isHidden { isMarkHidden = isHidden }
    }

    /// The box of what goes on around the model, when that is what is shown.
    var surroundings: (low: SIMD3<Float>, high: SIMD3<Float>)? {
        guard needsCut, let corners = field?.inside?.corners, let first = corners.first else { return nil }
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

    private func clear() {
        work?.cancel()
        coloring?.cancel()
        picturing?.cancel()
        if !pictures.isEmpty { CheckPictures.forget() }
        (picturing, pictures, isPicturing) = (nil, [], false)
        (work, coloring, outcome, paint, cut, tapped, markPlace) = (nil, nil, nil, nil, nil, nil, nil)
        (place, showsFindings, isEnlarged) = (0, false, true)
    }

    private func begin(_ run: UInt32) {
        clear()
        problem = nil
        guard let scene = document?.scene, let source = Self.makeSource?() else { return send(.failed(run: run)) }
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
        let finding = outcome.findings.first { $0.name == field.name }
        coloring = Task { [weak self, run = state.run, place] in
            let paint = await FieldPaint.make(field, of: outcome.meshes, finding: finding, on: scene, device: device)
            guard let self, !Task.isCancelled, state.run == run, isShown, self.place == place else { return }
            let neededCut = needsCut
            self.paint = paint
            tapped = nil
            if neededCut, !needsCut { cut = nil }
            // From above, where what flows past is seen best.
            if needsCut { cut = Cut(side: .insideFromTop) }
        }
    }
}
