import Foundation
import Observation
import RevZeroCore
import simd

/// One project's trials, and the finger on its model. The core says what may happen when (`core/src/protocol/hand.rs`, which
/// keeps `touch.rs` and `trial.rs` in step), and this does it.
///
/// It holds no more than a few frames, and nothing at all while no trial runs.
@Observable
final class TrialDesk {
    /// Every step of a slider changes it, so a view reads `stage` and `isFree` instead.
    @ObservationIgnored private(set) var hand = Hand(touch: touchInitial(), trial: trialInitial(drawing: 0)) {
        didSet {
            if stage != state.stage { stage = state.stage }
            if isFree != trialCanBeKept(trial: state) { isFree.toggle() }
        }
    }
    var state: TrialState { hand.trial }
    private(set) var stage = TrialStage.off
    /// The core would let it be kept.
    private var isFree = false
    /// The model moves slower than life.
    private(set) var isSlowed = false
    /// What is in a hand, beside the finger. It stays for a moment after a joint was let go somewhere new.
    private(set) var grip: Grip?
    /// The part that somebody tapped, until something else is selected.
    @ObservationIgnored var tapped: PartTap?
    /// Its name, beside the place.
    private(set) var name: PartName?
    /// Somebody's finger went over a part that a rest would have taken, and nobody has held one yet.
    private(set) var teaches = false
    private var hasMoved = false
    /// What there is to say of a servo that a program moves.
    private(set) var says: String?
    /// Physics was turned on, and what can be pulled has not been shown yet.
    @ObservationIgnored private var isNews = false
    /// Somebody has pulled at something since physics was turned on.
    private var hasPulled = false
    /// Why the last trial ended by itself, until it has been said.
    var problem: String?

    /// The name and the value of what is held, and where the finger is.
    struct Grip: Equatable {
        var finger: CGPoint
        var name: String?
        /// The value of a joint. A pull has a force instead.
        var value: String?
        var force: Double?
        /// Where the top row ends, in the points of the view.
        var top: CGFloat

        /// The value or the force, as people read it.
        var amount: String? { value ?? force.map { "\($0.formatted(.number.precision(.significantDigits(2)))) N" } }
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
    /// The joints that a hand works while no physics is on.
    @ObservationIgnored let pose = PoseDesk()
    /// The hands on the model, in the viewer and in the room while that is open.
    @ObservationIgnored weak var viewerHand: ModelHand?
    @ObservationIgnored weak var roomHand: ModelHand?
    /// The one that is seen.
    var seenHand: ModelHand? { roomHand ?? viewerHand }
    /// The viewer sleeps while nothing moves.
    @ObservationIgnored var wake: () -> Void = {}
    /// Whoever has the finger, the viewer or the room, does what the rule says. The last that a finger landed on.
    @ObservationIgnored private var act: (TouchAct) -> Void = { _ in }
    @ObservationIgnored private var resting: Task<Void, Never>?
    @ObservationIgnored private var fading: Task<Void, Never>?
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
    var isMoving: Bool { state.stage == .running || pose.isMoving }

    // MARK: - What the person does

    func start() {
        hasPulled = false
        isNews = true
        send(.try)
    }
    func again() { send(.again) }
    func stop() { send(.stop) }
    func keep() { send(.keep) }

    // MARK: - A finger

    /// What a finger does now, and how that is marked.
    var touch: TouchState { hand.touch }
    /// Whether a finger pulls at the parts as physics has them.
    var pulls: Bool { trialPulls(trial: state) }

    /// A finger lands. From here on `act` is told what to do, also when physics ends while the finger is down.
    func landed(on part: TouchPick, act: @escaping (TouchAct) -> Void) {
        self.act = act
        touched(.landed(part: part.part, canMove: part.canMove, physics: pulls))
    }

    /// Anything else that a finger does.
    func touched(_ event: TouchEvent) { step(.touch(event: event)) }

    /// Where the finger is with what it has, and how a joint stands.
    func show(_ grip: Grip) {
        fading?.cancel()
        var grip = grip
        if touch.physics { grip.force = self.grip?.force }
        let last = self.grip
        if grip != last { self.grip = grip }
        speak(grip, hasGone: last?.finger != grip.finger)
    }

    /// The name of the part that was tapped, and where that is now.
    func show(_ name: PartName?) {
        if name != self.name { self.name = name }
    }

    /// Where the finger pulls to.
    func pull(_ hand: TrialHand) {
        guard state.isHeld else { return }
        tell { await $0.hold(hand) }
    }

    /// The slider of a program's value was moved. The programs of the trial go where it is.
    func slide(_ name: String, to value: Double) {
        guard source != nil else { return }
        tell { [weak self] source in
            await source.slide(name, to: value)
            await self?.slid()
        }
    }

    /// A frame from before that may say that nothing moves any more.
    private func slid() {
        for waiting in frames.indices { frames[waiting].isStill = false }
        send(.slid)
    }

    /// How far the part that is looked at can go, where physics has it now.
    @ObservationIgnored private(set) var way: TrialWay?
    @ObservationIgnored private var looked: Int?

    /// Somebody wants to see how far this part can go.
    func look(at part: Int?) {
        guard part != looked, source != nil else { return }
        (looked, way) = (part, nil)
        tell { [weak self] source in
            let way = await source.look(at: part)
            await self?.saw(way)
        }
    }

    private func saw(_ way: TrialWay?) {
        guard let looked, let way, Int(way.part) == looked else { return }
        self.way = way
        wake()
    }

    /// No finger is on the part that is held: it was asked for in words. Nothing is felt then.
    private(set) var isAsked = false

    /// Pull evenly, as it was asked for in words. The hand that marks it has the part already.
    func press(_ press: TrialPress) {
        guard state.isHeld else { return }
        tell { await $0.press(press) }
    }

    /// What has come of that, in words.
    func pressed() async -> String? {
        await holding?.value
        return await source?.pressed()
    }

    /// Take a part as a finger does that rests on it. False when somebody's finger is on the model.
    func take(_ part: Int, act: @escaping (TouchAct) -> Void) -> Bool {
        guard pulls, touch.stage == .rest || touch.stage == .over else { return false }
        isAsked = true
        landed(on: TouchPick(isOn: true, part: UInt32(part), canMove: true), act: act)
        touched(.rested(touch: touch.touch))
        guard touch.stage == .held else {
            leave()
            return false
        }
        return true
    }

    /// Let go of what was taken like that.
    func leave() {
        touched(.lifted)
        touched(.cleared)
        isAsked = false
    }

    private func feel(_ feel: TouchFeel) {
        guard !isAsked else { return }
        speak(feel)
        switch feel {
        case .none: break
        case .took: Host.feel(.held)
        case .end: Host.feel(.limit)
        case .set: Host.feel(.set)
        }
    }

    // MARK: - VoiceOver

    /// It has not been said yet what is in the hand.
    @ObservationIgnored private var isNew = false
    @ObservationIgnored private var saying: Task<Void, Never>?

    /// What is felt, for somebody who hears the app.
    private func speak(_ feel: TouchFeel) {
        switch feel {
        case .none: break
        case .took: isNew = true
        case .end: Host.say("As far as it goes")
        case .set: if let value = grip?.amount { Host.say(value) }
        }
    }

    /// What was taken, and how it stands once the finger rests.
    private func speak(_ grip: Grip, hasGone: Bool) {
        guard !isAsked else { return }
        if isNew {
            isNew = false
            Host.say(grip.name.map { "Holding \($0)" } ?? "Holding a part")
        } else if !hasGone {
            return
        }
        saying?.cancel()
        saying = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
            guard let self, touch.stage == .held, let amount = self.grip?.amount else { return }
            Host.say(amount)
        }
    }

    private func follow(_ step: HandStep) {
        switch step.act {
        case .none, .tap: break
        case .wait(let touch):
            Host.readyToFeel()
            resting?.cancel()
            resting = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(Int(touchRest()))) } catch { return }
                self?.touched(.rested(touch: touch))
            }
        case .take:
            resting?.cancel()
            guard !isAsked else { break }
            if step.hand.touch.physics { hasPulled = true }
            Self.hasHeld = true
            if teaches { teaches = false }
        case .release:
            tell { await $0.hold(nil) }
            fade(after: step.feel == .set ? .seconds(1) : .zero)
        case .turn:
            resting?.cancel()
            guard touchTeaches(act: step.act, hasHeld: Self.hasHeld) else { break }
            teaches = true
            fade(after: .seconds(4))
        }
    }

    /// Takes the words away after a while. For the eye a value that stays is what `Set` is for the hand.
    private func fade(after time: Duration) {
        fading?.cancel()
        guard time > .zero else {
            if grip != nil { grip = nil }
            return
        }
        fading = Task { [weak self] in
            do { try await Task.sleep(for: time) } catch { return }
            guard let self else { return }
            if touch.stage != .held, grip != nil { grip = nil }
            if teaches { teaches = false }
        }
    }

    /// Somebody has held a part at some time, on this device.
    private static var hasHeld: Bool {
        get { UserDefaults.standard.bool(forKey: "hasHeldPart") }
        set { if newValue != hasHeld { UserDefaults.standard.set(newValue, forKey: "hasHeldPart") } }
    }

    /// All that can be pulled, once after physics was turned on.
    func takeNews(of scene: UUID) -> Set<Int>? {
        guard isNews, scene == self.scene, let reading else { return nil }
        isNews = false
        return Set(reading.isLoose.indices.filter { reading.isLoose[$0] })
    }

    /// Whether the trial can move this part.
    func isLoose(_ part: Int, of scene: UUID) -> Bool {
        scene == self.scene && reading?.isLoose.indices.contains(part) == true && reading?.isLoose[part] == true
    }

    #if DEBUG
    /// For CI, whose devices have been used before.
    static func forgetHands() { hasHeld = false }
    #endif

    // MARK: - What happens elsewhere

    /// The viewer has something else to show.
    func drew(_ scene: ModelScene?) {
        // A part shown alone is not the model.
        if scene?.excerpt != nil { stop() }
        send(.drawn(drawing: state.newest &+ 1))
    }

    /// Whether the viewer shows what the project has now.
    func isNewest(_ scene: UUID) -> Bool { document?.shown?.id == scene }

    /// A hand gives a joint another position, which the next picture shows.
    func work(_ joint: Joint, near: Double, goal: Double) {
        if pose.give(joint, near: near, goal: goal, in: document?.scene) { wake() }
    }

    /// Time went by. Where the parts of this scene are now, or `nil` where the scene has them itself.
    func frame(of scene: ModelScene?, after seconds: Double) -> TrialFrame? {
        guard trialIsShown(trial: state), let scene, scene.id == self.scene else { return pose.frame(of: scene, after: seconds) }
        if state.stage == .running {
            let tick = trialTick(pace: pace, by: UInt32(min(max(seconds, 0), 1) * 1_000_000))
            pace = tick.pace
            if isSlowed != pace.isSlowed { isSlowed = pace.isSlowed }
            let passed = min(Int(tick.frames), frames.count)
            if passed > 0 {
                let frame = frames[passed - 1]
                frames.removeFirst(passed)
                shown = frame
                if let way = frame.way, Int(way.part) == looked { self.way = way }
                if touch.stage == .held, touch.physics {
                    if let grip, grip.force != frame.force { self.grip?.force = frame.force }
                    if frame.isAtEnd != touch.isAtEnd { touched(.followed(isAtEnd: frame.isAtEnd, hasMoved: true)) }
                }
                if hasMoved != frame.hasMoved { hasMoved = frame.hasMoved }
                if says != frame.says { says = frame.says }
                if frame.isStill { send(.still(run: state.run)) }
            }
            makeFrames()
        }
        return shown
    }

    // MARK: - The rule and its effects

    private func send(_ event: TrialEvent) { step(.trial(event: event)) }

    private func step(_ event: HandEvent) {
        let step = handStep(hand: hand, event: event)
        if step.hand != hand { hand = step.hand }
        feel(step.feel)
        follow(step)
        carry(step.effect)
        // Last, because it may ask for the next step.
        if step.act != .none { act(step.act) }
    }

    private func carry(_ effect: TrialEffect) {
        switch effect {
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
        (looked, way) = (nil, nil)
        frames = []
        pace = trialPace()
        isMaking = false
        if isSlowed { isSlowed = false }
        if hasMoved { hasMoved = false }
        if says != nil { says = nil }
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
                document.bench.tellTrial()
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
    private func tell(_ what: @escaping @Sendable (any TrialSource) async -> Void) {
        guard let source else { return }
        holding = Task { [before = holding] in
            await before?.value
            await what(source)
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

/// A joint, by the thing in the scene that has it and its slider there. The project's own model has no name.
nonisolated struct Joint: Hashable {
    var item: String?
    var control: String
}

/// Where the joints are that a hand works, before any build knows of it.
///
/// A joint only takes parts to another place, so what a hand does to one is drawn in the next picture, from the newest value
/// and whatever scene is in front (`core/src/posing.rs`). A build that arrives meanwhile has the same parts in the same places
/// and changes nothing that is seen. Once the scene in front has every value, this has nothing to add and lets go of them.
///
/// When it lets go is the core's to say (`steer.rs`). It hands out the same frames as a trial, so whatever draws, marks or measures a part that physics moves does so here too.
final class PoseDesk {
    private struct Given {
        /// As near to the finger as the joint can be.
        var near: Double
        /// What was written down, where it comes to rest when the hand lifts.
        var goal: Double
        var isSeen = false

        func place(share: Double) -> Double { share == 0 ? goal : goal + (near - goal) * share }
    }

    /// What does not change for as long as a scene is in front.
    private struct Known {
        /// The joints of one thing, with the body that each part of the scene moves with and the part that each cord is.
        struct Linked {
            var item: String?
            var poses: Poses
            var bodies: [Int]
            var cords: [Int?]
        }

        var scene: UUID
        var places: [simd_float4x4]
        var things: [Linked]
    }

    private var given: [Joint: Given] = [:]
    private var isHeld = false
    /// Seconds since the hand lifted, and since anything moved.
    private var sinceLift = 0.0
    private var sinceMove = 1.0
    private var known: Known?
    private var last: (scene: UUID, values: [Joint: Double], frame: TrialFrame, isBuilt: Bool)?

    /// The picture changes by itself.
    var isMoving: Bool { !given.isEmpty && sinceMove < 0.1 }

    /// A hand has a joint here now. `goal` is what is written down for it.
    func give(_ joint: Joint, near: Double, goal: Double, in scene: ModelScene?) -> Bool {
        guard near.isFinite, goal.isFinite, scene?.poses(of: joint.item)?.works(control: joint.control) == true else { return false }
        given[joint] = Given(near: near, goal: goal, isSeen: given[joint]?.isSeen == true)
        (isHeld, sinceLift, sinceMove) = (true, 0, 0)
        return true
    }

    /// The hand lifts. What it gave in one go, such as a number that was typed, no picture has shown: that glides like any change.
    func lift() {
        guard isHeld else { return }
        isHeld = false
        given = given.filter { $0.value.isSeen }
    }

    /// Something has set this value.
    func changed(_ joint: Joint, to value: Double?, isFromHand: Bool) {
        guard let known = given[joint], !steerKeeps(isFromHand: isFromHand, isSame: known.goal == value) else { return }
        given[joint] = nil
    }

    private var millisecondsSinceLift: UInt32 { UInt32(clamping: Int(min(sinceLift, 1_000) * 1_000)) }

    private var values: [Joint: Double] {
        let share = isHeld ? 1 : Double(steerLeft(since: millisecondsSinceLift)) / 1_000
        return given.mapValues { $0.place(share: share) }
    }

    /// Those of one thing.
    private static func values(_ all: [Joint: Double], of item: String?) -> [JointValue] {
        all.filter { $0.key.item == item }.sorted { $0.key.control < $1.key.control }.map { JointValue(control: $0.key.control, position: $0.value) }
    }

    /// Where the parts of a scene are after some more time, or `nil` where the scene has them itself.
    func frame(of scene: ModelScene?, after seconds: Double) -> TrialFrame? {
        guard !given.isEmpty, let scene, !scene.poses.isEmpty else {
            if !given.isEmpty, !isHeld { given = [:] }
            (known, last) = (nil, nil)
            return nil
        }
        sinceMove += seconds
        if !isHeld { sinceLift += seconds }
        for joint in given.keys { given[joint]?.isSeen = true }
        let values = values
        if last?.scene != scene.id || last?.values != values {
            if last?.values != values { sinceMove = 0 }
            let (frame, isBuilt) = pose(scene, values)
            last = (scene.id, values, frame, isBuilt)
        }
        // The build has come, and the picture shows it.
        if steerRests(isHeld: isHeld, since: millisecondsSinceLift, isBuilt: last?.isBuilt == true) {
            given = [:]
            (known, last) = (nil, nil)
            return nil
        }
        return last?.frame
    }

    private func pose(_ scene: ModelScene, _ values: [Joint: Double]) -> (TrialFrame, Bool) {
        let known = known.flatMap { $0.scene == scene.id ? $0 : nil } ?? Known(
            scene: scene.id, places: scene.build.instances.map { simd_float4x4(columnMajor: $0.transform) },
            things: scene.poses.map { one in
                // Each thing has names of its own.
                let parts = scene.build.instances.map { $0.beside == one.item ? $0.name : nil }
                return Known.Linked(
                    item: one.item, poses: one.poses, bodies: one.poses.bodies(parts: parts).map(Int.init),
                    cords: one.poses.cords(parts: parts).map { $0.map(Int.init) }
                )
            }
        )
        self.known = known
        var frame = TrialFrame(places: known.places, only: [])
        var isBuilt = true
        for thing in known.things {
            let own = Self.values(values, of: thing.item)
            guard !own.isEmpty else { continue }
            let numbers = thing.poses.moves(values: own)
            guard !numbers.isEmpty else { continue }
            isBuilt = false
            let moves = stride(from: 0, to: numbers.count, by: 16).map { simd_float4x4(columnMajor: Array(numbers[$0..<$0 + 16])) }
            let goes = moves.map { !$0.isNear(matrix_identity_float4x4) }
            for (part, body) in thing.bodies.enumerated() where body > 0 && body < moves.count && goes[body] {
                frame.places[part] = moves[body] * known.places[part]
                frame.only?.insert(part)
            }
            // A cord stays where it is, and lies round where the parts are now.
            for shape in thing.cords.isEmpty ? [] : thing.poses.shapes(values: own) {
                guard let part = thing.cords[Int(shape.cord)], let mesh = scene.meshes[scene.build.instances[part].meshKey],
                      let bent = GPUMesh(mesh, vertices: shape.vertices, edges: shape.edges) else { continue }
                frame.shapes[part] = bent
                frame.only?.insert(part)
            }
        }
        return (frame, isBuilt)
    }

    /// What a hand takes hold of, where it is now.
    func handle(_ built: Handle, in scene: ModelScene) -> Handle {
        guard !given.isEmpty, let poses = scene.poses(of: nil) else { return built }
        return poses.handle(built: built, values: Self.values(values, of: nil))
    }
}

nonisolated extension simd_float4x4 {
    /// The same place, but for what is lost when one is worked out in two ways: less than a hundredth of a millimetre.
    func isNear(_ other: simd_float4x4) -> Bool {
        let off = self - other
        let turn = simd_max(simd_max(simd_abs(off.columns.0), simd_abs(off.columns.1)), simd_abs(off.columns.2))
        return simd_reduce_max(turn) < 1e-5 && simd_reduce_max(simd_abs(off.columns.3)) < 0.01
    }
}
