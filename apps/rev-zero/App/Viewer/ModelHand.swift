import Foundation
import QuartzCore
import RevZeroCore
import simd
#if os(iOS)
import UIKit
#endif

/// How a model is seen just now, in its own millimetres.
struct Outlook {
    /// From the model to the picture, whose edges are at 1 and -1.
    var seen: simd_float4x4
    /// Of the picture, in points.
    var size: CGSize
    var eye: SIMD3<Float>
    var forward: SIMD3<Float>
    /// Points for each millimetre where the model is.
    var scale: Double
    /// Which way a point of the picture lies from the eye.
    var way: (CGPoint) -> SIMD3<Float>

    /// Where a point of the model is in the picture. None behind the eye.
    func place(of point: SIMD3<Float>) -> CGPoint? {
        let at = seen * SIMD4(point, 1)
        guard at.w > 0 else { return nil }
        return CGPoint(x: size.width * CGFloat(at.x / at.w + 1) / 2, y: size.height * CGFloat(1 - at.y / at.w) / 2)
    }
}

/// Who shows the model that a finger is on: the viewer or the room.
protocol HandHolder: AnyObject {
    /// What is seen, and how a trial has its parts. The scene has them itself while there is none.
    var scene: ModelScene? { get }
    var tried: TrialFrame? { get }
    var outlook: Outlook? { get }
    /// Whether joints may be worked by hand here now.
    var isWorked: Bool { get }
    /// The part that is selected, if it is one.
    var selected: Int? { get }
    /// Where the top row of buttons ends, in points.
    var top: CGFloat { get }
    /// Where a part is drawn, on its way or not.
    func drawnPlace(of part: Int) -> simd_float4x4?

    /// The finger turns the view from here on, or slides the model along.
    func turnBegan(at point: CGPoint)
    func turned(to point: CGPoint, at time: TimeInterval)
    /// `time` is when the finger left, and `nil` when it was taken away.
    func turnEnded(at time: TimeInterval?)
    func tapped(at point: CGPoint)
    /// Other parts are marked than before.
    func remarked()
    /// Something is to be drawn anew.
    func redraw()
}

/// A finger on a model, the same in the viewer and in the room: it finds what the finger is on, tells the core's rule
/// (`touch.rs`, by way of `TrialDesk`) and does with the part what the rule says. Whoever shows the model draws the marks.
final class ModelHand: NSObject {
    weak var holder: (any HandHolder)?
    /// The one that keeps the rule, and physics with it. Without it nothing can be moved.
    weak var desk: TrialDesk?
    /// The system's recogniser is told when the rule has decided something.
    var onSettle: () -> Void = {}

    /// Where the finger landed.
    private var start: CGPoint?
    /// What the finger landed on, for as long as it is down.
    private var landing: Landing?
    /// The hand on a part that a joint moves.
    private var grasp: Grasp?
    /// The finger turns the view.
    private(set) var isTurning = false
    /// Another finger is or was beside the first.
    private var isJoined = false
    /// The parts that answer, and since when.
    private var glow: (kind: TouchGlow, since: CFTimeInterval, parts: Set<Int>)?
    private var marked = TouchMark.none
    /// Something still grows or fades.
    private(set) var isGlowing = false
    /// The finger on the model, where no desk follows it because nothing can be moved here.
    private var alone = touchInitial()
    /// Where a pointer is, until somebody has looked what is under it.
    private var hovering: CGPoint?
    private var looking: Task<Void, Never>?
    /// How the joint stood when the part was taken, with physics on.
    private var taken: Double?
    /// The part is pulled because somebody asked for it in words, and no finger is on it.
    private var asked: TrialPress?
    /// The parts list is open.
    var listsParts = false
    /// Where the part that was tapped is in this scene, and the corner next to the place where it bends.
    private var found: (tap: UUID, scene: UUID, part: Int?, corner: Int?)?
    /// Whether another part is in front of that place, and when somebody last looked.
    private var covered: (tap: UUID, at: CFTimeInterval, isSo: Bool)?

    /// What a finger is on, and where it has it.
    private struct Landing {
        /// Its place in the scene's list of parts.
        var part: Int
        /// Where it landed, in the view's points, and how far that is beside the point it has.
        var start: CGPoint
        var slip = CGVector.zero
        var finger: CGPoint
        /// The point it has, in the part's own millimetres, and the corner next to it where the part bends.
        var own: SIMD3<Float>
        var corner: Int?
        /// How far from the eye the part was taken. The finger moves it across the view and never towards the eye.
        var depth: Float = 0

        /// Where the point that it has is asked to be.
        var goal: CGPoint { CGPoint(x: finger.x - slip.dx, y: finger.y - slip.dy) }
    }

    /// The stage that the core has the finger in.
    var touch: TouchState { desk?.touch ?? alone }
    /// The finger does something of its own here, so nothing else may do anything with it.
    var isHandling: Bool { isTurning || touch.stage == .held }
    /// The picture changes because of it.
    var isBusy: Bool { isGlowing || touch.stage == .held }

    // MARK: - What a finger does

    private func touched(_ event: TouchEvent) {
        if let desk {
            desk.touched(event)
        } else {
            let step = touchStep(touch: alone, event: event)
            alone = step.touch
            if step.act != .none { carry(step.act) }
        }
        remark()
    }

    /// A finger or the main button lands. `radius` is how wide the screen says a finger is, 0 for a pointer.
    func landed(at point: CGPoint, radius: CGFloat = 0) {
        forget()
        // Somebody's own finger goes first.
        letGo()
        (start, isJoined, isTurning, landing) = (point, false, false, nil)
        let found = find(at: point, radius: radius)
        if found.pick.canMove, let spot = found.spot { landing = land(on: Int(found.pick.part), spot: spot, at: point) }
        let pick = TouchPick(isOn: found.pick.isOn, part: found.pick.part, canMove: landing != nil)
        if let desk {
            desk.landed(on: pick) { [weak self] in self?.carry($0) }
        } else {
            alone = touchStep(touch: alone, event: .landed(part: pick.part, canMove: false, physics: false)).touch
        }
        remark()
    }

    func joined() {
        isJoined = true
        endTurn(at: nil)
        touched(.joined)
    }

    func moved(to point: CGPoint, at time: TimeInterval) {
        guard let start else { return }
        landing?.finger = point
        guard !isTurning else {
            holder?.turned(to: point, at: time)
            return
        }
        if touch.stage == .down { touched(.moved(far: UInt32(clamping: Int(hypot(point.x - start.x, point.y - start.y) * 10)))) }
        // From here on it turns, and not from where it landed, which would be a jump.
        if isTurning { holder?.turnBegan(at: point) }
        if touch.stage == .held { follow() }
    }

    func lifted(at time: TimeInterval) {
        endTurn(at: time)
        touched(.lifted)
    }

    /// The system took the finger away.
    func lost() {
        endTurn(at: nil)
        touched(.lost)
    }

    /// No finger is on the model any more.
    func left(isLost: Bool = false) {
        guard start != nil else { return }
        endTurn(at: nil)
        if isLost { touched(.lost) }
        touched(.cleared)
        (landing, start, isJoined) = (nil, nil, false)
    }

    private func endTurn(at time: TimeInterval?) {
        guard isTurning else { return }
        isTurning = false
        holder?.turnEnded(at: time)
    }

    // MARK: - A tap

    /// A tap selects the part that it met, and another one lets go of it (`pick_act`). What comes back takes that back.
    func pick(_ hit: (instance: Instance, index: Int, distance: Float)?, at point: CGPoint) -> () -> Void {
        guard let desk, let document = desk.document else { return {} }
        let before = desk.tapped, isSelected = hit.map { document.selects($0.instance) } == true
        let act = pickAct(facts: PickFacts(
            isOn: hit != nil, isSelected: isSelected, isColoured: document.marked.selection != nil || !document.marked.parts.isEmpty,
            isNamed: isSelected && tappedPart() != nil, listsParts: listsParts
        ))
        let undo = document.selectForNow(act == .select ? hit?.instance : nil)
        desk.tapped = act == .select ? hit.flatMap { tap(on: $0, at: point, words: document.selectedLabel) } : nil
        if hit != nil {
            if act == .clear { Host.say("Nothing selected") } else if let title = document.selectedLabel { Host.say("\(title) selected") }
        }
        holder?.redraw()
        return { [weak desk] in
            undo()
            desk?.tapped = before
        }
    }

    private func tap(on hit: (instance: Instance, index: Int, distance: Float), at point: CGPoint, words: String?) -> PartTap? {
        guard let words, let scene = holder?.scene, let outlook = holder?.outlook,
              let landing = land(on: hit.index, spot: outlook.eye + outlook.way(point) * hit.distance, at: point) else { return nil }
        let piece = scene.pieces(named: hit.instance.name, beside: hit.instance.beside).firstIndex(of: hit.index) ?? 0
        return PartTap(name: hit.instance.name, beside: hit.instance.beside, piece: piece, own: landing.own, words: words)
    }

    /// Where the part that was tapped is in the scene's list, for as long as it is what is selected.
    private func tappedPart() -> Int? {
        guard let tap = desk?.tapped, let scene = holder?.scene else { return nil }
        if found?.tap != tap.id || found?.scene != scene.id {
            let pieces = scene.pieces(named: tap.name, beside: tap.beside)
            found = (tap.id, scene.id, pieces.indices.contains(tap.piece) ? pieces[tap.piece] : pieces.first, nil)
        }
        guard let part = found?.part, desk?.document?.selects(scene.build.instances[part]) == true else { return nil }
        return part
    }

    /// Puts the name of the part that was tapped beside the place, wherever that is in this picture. `isResting` is the last
    /// picture for a while.
    func name(isResting: Bool) {
        // The viewer sleeps behind the room.
        guard let desk, desk.seenHand === self else { return }
        // Once something else is selected the tap is over, also when the part is selected again in the list.
        if let part = found?.part, found?.tap == desk.tapped?.id, found?.scene == holder?.scene?.id, desk.tapped != nil, tappedPart() != part { desk.tapped = nil }
        guard let tap = desk.tapped, let holder, let scene = holder.scene, let outlook = holder.outlook, let part = tappedPart(),
              let place = placeInScene(of: part), let drawn = holder.drawnPlace(of: part) else { return desk.show(nil) }
        let shape = holder.tried?.shapes[part]
        if let shape, found?.corner == nil { found?.corner = shape.corner(nextTo: tap.own) }
        let own = SIMD4(found?.corner.flatMap { shape?.point($0) } ?? tap.own, 1)
        guard let at = outlook.place(of: (drawn * own).direction) else { return desk.show(nil) }
        // Many triangles are looked at, so while the model turns this is done a few times a second.
        let now = CACurrentMediaTime()
        if isResting || covered?.tap != tap.id || now - (covered?.at ?? 0) > 0.15 {
            let way = (place * own).direction - outlook.eye, far = length(way)
            let hit = far > 0 ? scene.nearest(origin: outlook.eye, direction: way / far, tried: holder.tried) : nil
            covered = (tap.id, now, hit.map { $0.distance < far * 0.999 && !alike(part).contains($0.index) } ?? false)
        }
        desk.show(PartName(tap: tap.id, words: tap.words, place: at, top: holder.top, isCovered: covered?.isSo == true))
    }

    // MARK: - A pointer above the model

    /// A pointer or a pencil is above the model, with nothing down. What is under it is looked for some 30 times a second.
    func hovered(at point: CGPoint) {
        hovering = point
        guard looking == nil else { return }
        looking = Task { [weak self] in
            self?.look()
            do { try await Task.sleep(for: .milliseconds(33)) } catch { return }
            guard let self else { return }
            looking = nil
            if let hovering { hovered(at: hovering) }
        }
    }

    private func look() {
        guard let point = hovering, start == nil else { return }
        hovering = nil
        let pick = find(at: point, radius: 0).pick
        touched(.hovered(part: pick.part, canMove: pick.canMove))
    }

    /// It is above the model no more.
    func hoverEnded() {
        forget()
        if touch.stage == .over { touched(.left) }
    }

    #if os(iOS)
    /// A pointer on an iPad, or a pencil that is held close to the glass.
    @objc func hover(_ recognizer: UIHoverGestureRecognizer) {
        switch recognizer.state {
        case .began, .changed: hovered(at: recognizer.location(in: recognizer.view))
        default: hoverEnded()
        }
    }
    #endif

    private func forget() {
        looking?.cancel()
        (looking, hovering) = (nil, nil)
    }

    // MARK: - What the rule says

    private func carry(_ act: TouchAct) {
        switch act {
        case .none, .wait: break
        case .take: begin()
        case .release(let putBack): end(putBack: putBack)
        case .turn(let passed):
            if passed, let landing { (glow, isGlowing) = ((.passing, CACurrentMediaTime(), alike(landing.part)), true) }
            isTurning = !isJoined
        case .tap: if let start { holder?.tapped(at: start) }
        }
        remark()
        onSettle()
    }

    /// The finger has the part from here on.
    private func begin() {
        guard var landing, let outlook = holder?.outlook, let at = place(of: landing) else { return }
        landing.depth = dot(at - outlook.eye, outlook.forward)
        if asked == nil, let seen = outlook.place(of: at) { landing.slip = CGVector(dx: landing.start.x - seen.x, dy: landing.start.y - seen.y) }
        self.landing = landing
        taken = nil
        if !touch.physics, let handle = self.handle(of: landing.part) { grasp = Grasp(handle, at: at) }
        follow()
    }

    private func end(putBack: Bool) {
        if let grasp {
            if putBack { work(grasp.handle.control, grasp.handle.position, near: grasp.handle.position) }
            self.grasp = nil
            desk?.document?.endGesture()
        }
        holder?.redraw()
    }

    /// What a hand can work of a part, where that is now.
    private func handle(of part: Int) -> Handle? {
        guard let scene = holder?.scene, let built = scene.handle(of: part) else { return nil }
        return desk?.pose.handle(built, in: scene) ?? built
    }

    /// `near` is as near to the finger as the joint can be, and what is drawn. `position` is that in round numbers.
    private func work(_ control: String, _ position: Double, near: Double) {
        guard let document = desk?.document, let parameter = document.parameters.first(where: { $0.name == control }) else { return }
        document.set(parameter, to: writtenNumber(number: position), gesture: "hand on \(control)", near: near)
    }

    /// The part goes after the finger. Also when the finger rests and the phone moves, as in the room.
    func follow() {
        guard let landing, touch.stage == .held, let holder, let outlook = holder.outlook else { return }
        var value: String?
        if let asked {
            // The chip goes along with the part, and the line shows which way it is pulled.
            guard let at = place(of: landing, isDrawn: true), let ring = outlook.place(of: at) else { return }
            let side = sideWay(side: asked.towards), long = Float(70 / max(outlook.scale, 0.001))
            let way = side.count == 3 ? SIMD3(Float(side[0]), Float(side[1]), Float(side[2])) * long : .zero
            self.landing?.finger = outlook.place(of: at + way) ?? ring
            self.landing?.slip = .zero
            desk?.show(TrialDesk.Grip(finger: ring, name: holder.scene?.title(of: landing.part), top: holder.top))
            return holder.redraw()
        }
        if touch.physics {
            let way = outlook.way(landing.goal), along = dot(way, outlook.forward)
            guard along > 0.01 else { return }
            desk?.pull(TrialHand(part: landing.part, point: landing.own, target: outlook.eye + way * (landing.depth / along)))
        } else if var grasp {
            let before = grasp.place.position
            grasp.follow(landing.goal, in: outlook)
            self.grasp = grasp
            value = graspWords(handle: grasp.handle, place: grasp.place)
            if grasp.place.position != before { work(grasp.handle.control, grasp.place.chosen, near: grasp.place.position) }
            let gap = outlook.place(of: grasp.point).map { hypot($0.x - landing.goal.x, $0.y - landing.goal.y) } ?? 0
            self.grasp?.gap = gap
            let isAtEnd = touchAtEnd(isAtLimit: grasp.place.isAtLimit, hasLeft: grasp.hasLeft, line: UInt32(clamping: Int(gap * 10)))
            if isAtEnd != touch.isAtEnd || grasp.hasMoved != touch.hasMoved { touched(.followed(isAtEnd: isAtEnd, hasMoved: grasp.hasMoved)) }
        }
        desk?.show(TrialDesk.Grip(finger: landing.finger, name: holder.scene?.title(of: landing.part), value: value, top: holder.top))
        holder.redraw()
    }

    // MARK: - Asked for in words

    /// Physics is on, and the picture shows it.
    var isTried: Bool { desk?.pulls == true && holder?.tried != nil }

    /// The parts that can be pulled now, by what people call them.
    var pulledParts: [(part: Int, title: String)] {
        guard isTried, let scene = holder?.scene else { return [] }
        let canMove = movable()
        return scene.build.instances.indices.filter { canMove($0) }.compactMap { part in scene.title(of: part).map { (part, $0) } }
    }

    /// Pull a part for a while, as a finger would, in sight of the person, and say what came of it. `nil` when somebody's own
    /// finger is on the model or took over, or when physics ended.
    func press(_ part: Int, towards: AttemptSide, newtons: Double, for time: Duration) async -> String? {
        guard asked == nil, let holder, let scene = holder.scene, scene.build.instances.indices.contains(part), let desk else { return nil }
        guard let mesh = holder.tried?.shapes[part] ?? scene.meshes[scene.build.instances[part].meshKey] else { return nil }
        forget()
        // By a point of its surface near its middle.
        let corner = mesh.corner(nextTo: (mesh.low + mesh.high) / 2)
        let own = corner.flatMap(mesh.point) ?? (mesh.low + mesh.high) / 2
        landing = Landing(part: part, start: .zero, finger: .zero, own: own, corner: holder.tried?.shapes[part] == nil ? nil : corner)
        let press = TrialPress(part: part, point: own, towards: towards, newtons: newtons)
        asked = press
        guard desk.take(part, act: { [weak self] in self?.carry($0) }) else {
            (asked, landing) = (nil, nil)
            return nil
        }
        desk.press(press)
        remark()
        let end = ContinuousClock.now + time
        while ContinuousClock.now < end, !Task.isCancelled {
            do { try await Task.sleep(for: .milliseconds(33)) } catch { break }
            guard asked != nil, touch.stage == .held else {
                letGo()
                return nil
            }
            follow()
        }
        let words = await desk.pressed()
        letGo()
        return words
    }

    /// End a pull that was asked for.
    private func letGo() {
        guard asked != nil else { return }
        asked = nil
        desk?.leave()
        landing = nil
        remark()
    }

    // MARK: - What it is on

    /// Whether a finger moves a part now.
    private func movable() -> (Int) -> Bool {
        guard let holder, let scene = holder.scene, let desk else { return { _ in false } }
        let physics = desk.pulls
        // Physics has begun, and no picture shows it yet.
        if physics, holder.tried == nil { return { _ in false } }
        let isLocked = !holder.isWorked || desk.document?.isFixed != false
        let worked = physics || isLocked ? [] : Set(scene.build.handles.filter { graspTaken(handle: $0) != nil }.flatMap(\.parts))
        return { part in
            touchCanMove(facts: TouchFacts(
                physics: physics, isLoose: desk.isLoose(part, of: scene.id),
                hasJoint: scene.build.instances[part].name.map(worked.contains) == true, isLocked: isLocked
            ))
        }
    }

    /// What is under a finger, which is as wide as a finger, and where.
    private func find(at point: CGPoint, radius: CGFloat) -> (pick: TouchPick, spot: SIMD3<Float>?) {
        let nothing = TouchPick(isOn: false, part: 0, canMove: false)
        guard let holder, let scene = holder.scene, let outlook = holder.outlook, outlook.size.width > 0, outlook.size.height > 0 else { return (nothing, nil) }
        let way = outlook.way(point), canMove = movable(), tried = holder.tried
        let hit = scene.nearest(origin: outlook.eye, direction: way, tried: tried)
        let under = hit.map { TouchPick(isOn: true, part: UInt32($0.index), canMove: canMove($0.index)) } ?? nothing
        let wide = UInt32(clamping: Int(radius * 10))
        let near = under.canMove ? nil : scene.beside(
            SIMD2(Float(point.x), Float(point.y)), within: Float(touchNear(radius: wide)) / 10, seen: outlook.seen,
            size: SIMD2(Float(outlook.size.width), Float(outlook.size.height)), from: outlook.eye, tried: tried, where: canMove
        )
        let beside = near.map { TouchPick(isOn: true, part: UInt32($0.index), canMove: true) } ?? nothing
        let pick = touchPick(under: under, beside: beside, off: near.map { UInt32(clamping: Int($0.off * 10)) } ?? .max, radius: wide)
        if pick == beside, let near { return (pick, near.spot) }
        return (pick, hit.map { outlook.eye + way * $0.distance })
    }

    private func land(on part: Int, spot: SIMD3<Float>, at point: CGPoint) -> Landing? {
        guard let place = placeInScene(of: part) else { return nil }
        let own = (place.inverse * SIMD4(spot, 1)).direction
        return Landing(part: part, start: point, finger: point, own: own, corner: holder?.tried?.shapes[part]?.corner(nextTo: own))
    }

    /// Where a part is, once it is where it is going.
    private func placeInScene(of part: Int) -> simd_float4x4? {
        if let places = holder?.tried?.places { return places.indices.contains(part) ? places[part] : nil }
        return (holder?.scene?.build.instances).flatMap { $0.indices.contains(part) ? simd_float4x4(columnMajor: $0[part].transform) : nil }
    }

    /// Where the point is that the finger has. On something that bends it is a corner of it, because no other point stays.
    private func place(of landing: Landing, isDrawn: Bool = false) -> SIMD3<Float>? {
        guard let place = isDrawn ? holder?.drawnPlace(of: landing.part) : placeInScene(of: landing.part) else { return nil }
        let own = landing.corner.flatMap { holder?.tried?.shapes[landing.part]?.point($0) } ?? landing.own
        return (place * SIMD4(own, 1)).direction
    }

    /// Another scene is about to be shown. The part has another place in its list, or none.
    func relocate(to next: ModelScene?) {
        guard var landing, !touch.physics, touch.stage == .down || touch.stage == .held, let old = holder?.scene?.build.instances, old.indices.contains(landing.part) else { return }
        let was = old[landing.part]
        let parts = next?.build.instances ?? []
        let isThere = parts.indices.contains(landing.part) && parts[landing.part].name == was.name && parts[landing.part].beside == was.beside
        if let now = isThere ? landing.part : parts.firstIndex(where: { $0.name == was.name && $0.beside == was.beside }) {
            landing.part = now
            self.landing = landing
        } else {
            touched(.lost)
        }
    }

    // MARK: - What is marked

    /// All that is one part with this one: a part can be drawn in several pieces.
    private func alike(_ part: Int) -> Set<Int> {
        guard let all = holder?.scene?.build.instances, all.indices.contains(part) else { return [] }
        guard let name = all[part].name else { return [part] }
        return Set(all.indices.filter { all[$0].name == name && all[$0].beside == all[part].beside })
    }

    /// What is drawn as held: for a joint every part that it moves.
    var held: Set<Int> {
        guard touch.stage == .held, let landing else { return [] }
        guard let names = grasp.map({ Set($0.handle.parts) }), let all = holder?.scene?.build.instances else { return alike(landing.part) }
        return Set(all.indices.filter { all[$0].name.map(names.contains) == true })
    }

    var answering: Set<Int> { glow?.parts ?? [] }

    /// Physics was turned on, and all that can be pulled lights up once.
    func showNews() {
        guard let scene = holder?.scene, let loose = desk?.takeNews(of: scene.id), !loose.isEmpty else { return }
        glow = (.once, CACurrentMediaTime(), loose)
        isGlowing = true
        holder?.remarked()
    }

    /// The marks follow the state, whatever changed it.
    private func remark() {
        let marks = touchMarks(touch: touch)
        let before = glow, wasHeld = marked == .held
        switch marks.mark {
        case .answer:
            let kind = marks.isWhole ? TouchGlow.whole : .growing, parts = alike(Int(marks.part))
            if glow?.kind != kind || glow?.parts != parts { glow = (kind, CACurrentMediaTime(), parts) }
        case .held: glow = nil
        case .none: if glow?.kind == .whole || glow?.kind == .growing { glow = nil }
        }
        marked = marks.mark
        let isHeld = marked == .held
        guard before?.kind != glow?.kind || before?.parts != glow?.parts || wasHeld != isHeld else { return }
        if glow != nil { isGlowing = true }
        if before?.parts != glow?.parts || wasHeld != isHeld { holder?.remarked() }
        holder?.redraw()
    }

    /// How bright what answers is now, from 0 to 1. A glow that is over is taken off.
    func brighten() -> Float {
        guard let glow else {
            isGlowing = false
            return 0
        }
        let since = UInt32(clamping: Int((CACurrentMediaTime() - glow.since) * 1_000))
        if let bright = touchGlow(glow: glow.kind, since: since, isCalm: Host.isCalm) {
            isGlowing = glow.kind == .passing || glow.kind == .once || bright < 1_000
            return Float(bright) / 1_000
        }
        (self.glow, isGlowing) = (nil, false)
        holder?.remarked()
        holder?.redraw()
        return 0
    }

    /// What is drawn over the model.
    func marks() -> HandMarks? {
        let marks = HandMarks(strokes: strokes(), ring: ring())
        return marks.ring == nil && marks.strokes.isEmpty ? nil : marks
    }

    /// How far a joint can go, with a stop at each end, a dot where the part was and the stretch that a hand has changed.
    private func strokes() -> [HandStroke] {
        guard let way = way() else { return [] }
        let strength: Float = way.isWhole ? 1 : 0.4
        func line(_ numbers: [Float]) -> [SIMD2<Float>] { stride(from: 0, to: numbers.count - 1, by: 2).map { [numbers[$0], numbers[$0 + 1]] } }
        var strokes = [HandStroke(points: line(way.track), width: 1.2, strength: 0.6 * strength)]
        if !way.changed.isEmpty { strokes.append(HandStroke(points: line(way.changed), width: 3.4, strength: strength, isAccent: true)) }
        strokes += way.stops.map { HandStroke(points: line($0.line), width: $0.isReached ? 4 : 1.8, strength: strength) }
        if let was = line(way.was).first { strokes.append(HandStroke(points: [was, was + [0.01, 0]], width: 5.2, strength: strength)) }
        return strokes
    }

    /// How far the joint can go of the part that a finger is on, or else of the one that is selected.
    private func way() -> GraspWay? {
        let marks = touchMarks(touch: touch)
        guard let holder, let scene = holder.scene, let outlook = holder.outlook, let desk else { return nil }
        let marked = marks.mark == .none ? nil : Int(marks.part)
        let part = marked ?? holder.selected
        if desk.pulls { desk.look(at: part) }
        guard let part, scene.build.instances.indices.contains(part) else { return nil }
        let handle: Handle, now: Double, was: Double
        if desk.pulls {
            guard holder.tried != nil, let way = desk.way, Int(way.part) == part else { return nil }
            if marks.mark == .held, taken == nil { taken = way.handle.position }
            (handle, now, was) = (way.handle, way.handle.position, taken ?? way.handle.position)
        } else {
            guard holder.isWorked, desk.document?.isFixed == false, let found = grasp?.handle ?? self.handle(of: part) else { return nil }
            (handle, now, was) = (found, grasp?.place.position ?? found.position, found.position)
        }
        let columns = [outlook.seen.columns.0, outlook.seen.columns.1, outlook.seen.columns.2, outlook.seen.columns.3]
        let view = GraspView(projection: columns.flatMap { [$0.x, $0.y, $0.z, $0.w] }, width: outlook.size.width, height: outlook.size.height, scale: outlook.scale)
        // Through the point that was taken. Without one, through the middle of the part, or its corner where the axis is in its middle.
        let through: [SIMD3<Float>]
        if let point = grasp?.point {
            through = [point]
        } else if let landing, landing.part == part {
            through = [place(of: landing, isDrawn: true)].compactMap(\.self)
        } else if let mesh = scene.meshes[scene.build.instances[part].meshKey], let place = holder.drawnPlace(of: part) {
            through = [(mesh.low + mesh.high) / 2, mesh.high].map { (place * SIMD4($0, 1)).direction }
        } else {
            through = []
        }
        for point in through {
            let way = graspWay(
                handle: handle, point: [Double(point.x), Double(point.y), Double(point.z)], position: now, was: was, mark: marks.mark,
                isSelected: marked == nil, view: view
            )
            if !way.track.isEmpty { return way }
        }
        return nil
    }

    /// The ring where the part was taken, and the line from there to the finger.
    private func ring() -> HandUniforms? {
        guard touch.stage == .held, let landing, let at = place(of: landing, isDrawn: true), let ring = holder?.outlook?.place(of: at) else { return nil }
        let gap = grasp?.gap ?? hypot(ring.x - landing.goal.x, ring.y - landing.goal.y)
        return HandUniforms(
            ring: ring, finger: landing.goal,
            hasLine: touchLine(length: UInt32(clamping: Int(gap * 10))), isAtEnd: touchMarks(touch: touch).isAtEnd
        )
    }

    #if DEBUG
    /// The parameter that the hand works, for CI, which has no finger.
    var control: String? { grasp?.handle.control }

    /// How far the part is drawn from where the joint puts it, in the view's points: what the picture lags behind the finger.
    var lag: CGFloat? {
        guard let grasp, let landing, let outlook = holder?.outlook, let at = place(of: landing, isDrawn: true),
              let drawn = outlook.place(of: at), let wanted = outlook.place(of: grasp.point) else { return nil }
        return hypot(drawn.x - wanted.x, drawn.y - wanted.y)
    }

    /// Where a finger can take hold of something, or of a part with this in its name.
    func places(of name: String = "", from part: CGRect = CGRect(x: 0.1, y: 0.2, width: 0.8, height: 0.6)) -> [CGPoint] {
        guard touch.stage == .rest || touch.stage == .over, let holder, let scene = holder.scene, let outlook = holder.outlook else { return [] }
        let canMove = movable()
        let points = stride(from: part.minY, to: part.maxY, by: 0.01).flatMap { y in stride(from: part.minX, to: part.maxX, by: 0.02).map { CGPoint(x: outlook.size.width * $0, y: outlook.size.height * y) } }
        return points.filter { point in
            guard let hit = scene.nearest(origin: outlook.eye, direction: outlook.way(point), tried: holder.tried), canMove(hit.index) else { return false }
            return name.isEmpty || hit.instance.name?.contains(name) == true
        }
    }

    /// Which parameter a finger here would work.
    func control(at point: CGPoint) -> String? {
        guard let scene = holder?.scene, let outlook = holder?.outlook else { return nil }
        return scene.nearest(origin: outlook.eye, direction: outlook.way(point)).flatMap { scene.handle(of: $0.index)?.control }
    }
    #endif
}

/// A hand on a part that a joint moves: where it took hold, and where the joint has gone since.
private struct Grasp {
    let handle: Handle
    private let start: SIMD3<Float>
    private let first: Double
    private(set) var place: GraspPlace
    /// It was somewhere else than at an end since it was taken.
    private(set) var hasLeft: Bool
    /// From where the joint puts the point to the finger, in the view's points.
    var gap: CGFloat = 0
    var hasMoved: Bool { place.chosen != first }
    /// Where the joint puts the point that was taken.
    var point: SIMD3<Float> {
        let at = graspPoint(handle: handle, point: [Double(start.x), Double(start.y), Double(start.z)], position: place.position)
        return at.count == 3 ? SIMD3(Float(at[0]), Float(at[1]), Float(at[2])) : start
    }

    init?(_ handle: Handle, at point: SIMD3<Float>) {
        guard let place = graspTaken(handle: handle) else { return nil }
        (self.handle, start, first, self.place, hasLeft) = (handle, point, place.chosen, place, !place.isAtLimit)
    }

    mutating func follow(_ finger: CGPoint, in outlook: Outlook) {
        let columns = [outlook.seen.columns.0, outlook.seen.columns.1, outlook.seen.columns.2, outlook.seen.columns.3]
        place = graspFollowed(
            handle: handle, point: [Double(start.x), Double(start.y), Double(start.z)], position: place.position, across: finger.x, down: finger.y,
            view: GraspView(projection: columns.flatMap { [$0.x, $0.y, $0.z, $0.w] }, width: outlook.size.width, height: outlook.size.height, scale: outlook.scale)
        )
        if !place.isAtLimit { hasLeft = true }
    }
}
