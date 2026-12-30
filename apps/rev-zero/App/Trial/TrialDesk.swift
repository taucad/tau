import Foundation
import Observation
import RevZeroCore
import simd

/// One project's trials. The core says what may happen when (`core/src/protocol/trial.rs`), and this does it.
///
/// It holds no more than a few frames, and nothing at all while no trial runs.
@Observable
final class TrialDesk {
    /// Every step of a slider changes it, so a view reads `stage` and `isFree` instead.
    @ObservationIgnored private(set) var state = trialInitial(drawing: 0) {
        didSet {
            if stage != state.stage { stage = state.stage }
            if isFree != trialCanBeKept(trial: state) { isFree.toggle() }
        }
    }
    private(set) var stage = TrialStage.off
    /// The core would let it be kept.
    private var isFree = false
    /// The model moves slower than life.
    private(set) var isSlowed = false
    /// The finger, in the points of the viewer, and how hard it pulls.
    private(set) var pull: Pull?
    private var hasMoved = false
    /// Somebody has pulled at something since gravity was turned on.
    private var hasPulled = false
    /// Why the last trial ended by itself, until it has been said.
    var problem: String?

    struct Pull: Equatable {
        var finger: CGPoint
        var force: Double?
    }

    /// What the scene had when the trial began. Keep is refused once it has something else.
    private struct Basis: Equatable {
        var view: String
        var items: [SceneItem]
        var start: String
        var overrides: [String: String]

        init(_ document: ModelDocument) {
            (view, items, start, overrides) = (document.view, document.items, document.about.start, document.project.overrides)
        }
    }

    @ObservationIgnored weak var document: ModelDocument?
    /// The viewer sleeps while nothing moves.
    @ObservationIgnored var wake: () -> Void = {}
    @ObservationIgnored private var source: (any TrialSource)?
    @ObservationIgnored private var reading: TrialReading?
    /// The scene whose parts the frames are about.
    @ObservationIgnored private var scene: UUID?
    @ObservationIgnored private var basis: Basis?
    @ObservationIgnored private var pace = trialPace()
    /// Made and not shown yet, the oldest first. Never more than the core's `TRIAL_LEAD`.
    @ObservationIgnored private var frames: [TrialFrame] = []
    @ObservationIgnored private var shown: TrialFrame?
    @ObservationIgnored private var isMaking = false
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var holding: Task<Void, Never>?

    var isOn: Bool { stage != .off }
    /// What there is to say about it now.
    var hint: TrialHint { trialHint(stage: stage, hasMoved: hasMoved, hasPulled: hasPulled) }
    var isPreparing: Bool { stage == .preparing }
    /// Not in a look at an earlier version, which cannot be changed.
    var canKeep: Bool { isFree && document?.isFixed == false }
    /// Whether the picture changes by itself.
    var isMoving: Bool { state.stage == .running }

    // MARK: - What the person does

    func start() {
        hasPulled = false
        send(.try)
    }
    func again() { send(.again) }
    func stop() { send(.stop) }
    func keep() { send(.keep) }

    /// The finger takes hold, or moves on.
    func hold(_ hand: TrialHand, finger: CGPoint) {
        if !state.isHeld { send(.took) }
        guard state.isHeld else { return }
        if !hasPulled { hasPulled = true }
        pull = Pull(finger: finger, force: pull?.force)
        tell(hand)
    }

    func letGo() {
        guard state.isHeld else { return }
        pull = nil
        send(.letGo)
        tell(nil)
    }

    /// Whether a finger on this part moves it, and not the camera.
    func canPull(_ part: Int, of scene: UUID) -> Bool { trialIsShown(trial: state) && state.stage != .keeping && isLoose(part, of: scene) }

    /// Whether the trial can move this part.
    func isLoose(_ part: Int, of scene: UUID) -> Bool {
        scene == self.scene && reading?.isLoose.indices.contains(part) == true && reading?.isLoose[part] == true
    }

    // MARK: - What happens elsewhere

    /// The viewer has something else to show.
    func drew(_ scene: ModelScene?) {
        // A part shown alone is not the model.
        if scene?.excerpt != nil { stop() }
        send(.drawn(drawing: state.newest &+ 1))
    }

    /// Whether the viewer shows what the project has now.
    func isNewest(_ scene: UUID) -> Bool { document?.shown?.id == scene }

    /// Time went by. Where the parts of this scene are now, or `nil` where the scene has them itself.
    func frame(of scene: UUID?, after seconds: Double) -> TrialFrame? {
        guard trialIsShown(trial: state), let scene, scene == self.scene else { return nil }
        if state.stage == .running {
            let tick = trialTick(pace: pace, by: UInt32(min(max(seconds, 0), 1) * 1_000_000))
            pace = tick.pace
            if isSlowed != pace.isSlowed { isSlowed = pace.isSlowed }
            let passed = min(Int(tick.frames), frames.count)
            if passed > 0 {
                let frame = frames[passed - 1]
                frames.removeFirst(passed)
                shown = frame
                if let pull, pull.force != frame.force { self.pull?.force = frame.force }
                if hasMoved != frame.hasMoved { hasMoved = frame.hasMoved }
                if frame.isStill { send(.still(run: state.run)) }
            }
            makeFrames()
        }
        return shown
    }

    // MARK: - The rule and its effects

    private func send(_ event: TrialEvent) {
        let step = trialStep(trial: state, event: event)
        if step.trial != state { state = step.trial }
        switch step.effect {
        case .none: break
        case .prepare(let run, _): prepare(run)
        case .work:
            pace = trialPace()
            frames = []
            makeFrames()
            wake()
        case .wait:
            frames = []
            if isSlowed { isSlowed = false }
            wake()
        case .keep(let run): keep(run)
        case .end:
            clear()
            wake()
        }
    }

    private func clear() {
        // Cutting up a hollow model takes seconds, and nobody waits for it any more.
        if work != nil, source == nil { trialGivenUp() }
        work?.cancel()
        holding?.cancel()
        (work, holding, source, reading, scene, basis, shown) = (nil, nil, nil, nil, nil, nil, nil)
        frames = []
        pace = trialPace()
        isMaking = false
        if isSlowed { isSlowed = false }
        if pull != nil { pull = nil }
        if hasMoved { hasMoved = false }
    }

    private func prepare(_ run: UInt32) {
        clear()
        wake()
        guard let document, let scene = document.scene else { return send(.failed(run: run)) }
        let source = SolverSource { [weak document] in await document?.tried() ?? TrialModel(files: [], things: []) }
        problem = nil
        basis = Basis(document)
        work = Task { [weak self, asks = document.asks] in
            do {
                let reading = try await source.read(scene)
                // The drawing of a change can be here before its items are. What is asked for later is no part of this drawing.
                await document.answered()
                let settled = document.asks == asks ? Basis(document) : nil
                guard let self, !Task.isCancelled, state.run == run else { return }
                (self.source, self.reading, self.scene) = (source, reading, scene.id)
                if let settled { basis = settled }
                shown = TrialFrame(places: scene.build.instances.map { simd_float4x4(columnMajor: $0.transform) })
                send(.ready(run: run))
            } catch {
                self?.failed(run, error)
            }
        }
    }

    private func failed(_ run: UInt32, _ error: any Error) {
        guard state.run == run, isOn else { return }
        problem = message(for: error)
        send(.failed(run: run))
    }

    /// One frame at a time, as long as fewer wait than may. The next is asked for when this one is there or one was shown.
    private func makeFrames() {
        guard state.stage == .running, !isMaking, trialWants(pace: pace) > 0, let source else { return }
        isMaking = true
        let run = state.run
        work = Task { [weak self] in
            do {
                let frame = try await source.next()
                // A run that is over has a source of its own, and so has the next.
                guard let self, !Task.isCancelled, state.run == run else { return }
                isMaking = false
                guard state.stage == .running else { return }
                frames.append(frame)
                pace = trialMade(pace: pace)
                makeFrames()
            } catch {
                guard !Task.isCancelled else { return }
                self?.isMaking = false
                self?.failed(run, error)
            }
        }
    }

    /// In the order of the finger's moves.
    private func tell(_ hand: TrialHand?) {
        guard let source else { return }
        holding = Task { [before = holding] in
            await before?.value
            await source.hold(hand)
        }
    }

    private func keep(_ run: UInt32) {
        guard let source, let document, let basis, let shown else { return send(.notKept(run: run)) }
        frames = []
        work?.cancel()
        isMaking = false
        work = Task { [weak self] in
            let kept = await source.kept(in: shown)
            // Nothing else can happen on this thread between the look at the scene and the ask.
            guard let self, state.run == run, state.stage == .keeping else { return }
            guard Basis(document) == basis, await document.keep(kept.changes) else {
                send(.notKept(run: run))
                problem = "The model has changed since the trial began, so nothing was kept."
                return
            }
            // The scene draws it before the trial lets go, or everything would be seen to jump back for a moment.
            await document.settled()
            send(.kept(run: run))
            func named(_ things: [String]) -> String { things.map { "“\($0)”" }.formatted(.list(type: .and)) }
            let lost = [kept.broken.isEmpty ? nil : "What came apart inside \(named(kept.broken)) could not be kept.", kept.bent.isEmpty ? nil : "How \(named(kept.bent)) bent could not be kept."].compactMap(\.self)
            if !lost.isEmpty { problem = (lost + ["The rest stands where the trial left it."]).joined(separator: " ") }
        }
    }
}
