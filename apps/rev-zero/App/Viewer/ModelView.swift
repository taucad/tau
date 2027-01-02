import MetalKit
import RevZeroCore
import SwiftUI

#if os(iOS)
typealias ViewOfSystem = UIViewRepresentable
#else
typealias ViewOfSystem = NSViewRepresentable
#endif

/// The model, full screen, turned and zoomed by hand.
// CUSTOM: SceneKit is deprecated and RealityKit has no crisp feature edges or on-demand drawing.
struct ModelView: ViewOfSystem {
    let document: ModelDocument
    let renderer: Renderer
    var lines = true
    var grid = true
    /// Out of sight behind the room: nothing is drawn.
    var isAway = false
    /// The picture from the list stands in for the model, which is drawn as deep as the picture until it takes over.
    var isPictured = false
    let viewpoint: Viewpoint
    /// The first picture of the model is there.
    var onSight: () -> Void = {}
    /// Points covered by floating controls, so the model is centred in what is left.
    var bottomInset: CGFloat = 0
    /// The parts list is open, and marks what is selected.
    var listsParts = false
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var isCalm

    #if os(iOS)
    func makeUIView(context: Context) -> ModelCanvas { make() }
    func updateUIView(_ canvas: ModelCanvas, context: Context) { update(canvas) }
    static func dismantleUIView(_ canvas: ModelCanvas, coordinator: ()) { canvas.stop() }
    #else
    func makeNSView(context: Context) -> ModelCanvas { make() }
    func updateNSView(_ canvas: ModelCanvas, context: Context) { update(canvas) }
    static func dismantleNSView(_ canvas: ModelCanvas, coordinator: ()) { canvas.stop() }
    #endif

    private func make() -> ModelCanvas {
        let canvas = ModelCanvas(
            renderer: renderer,
            onShow: { [measurements = document.measurements] in measurements.showed(at: $0, run: $1, rate: $2) },
            onDrawn: { [measurements = document.measurements] in measurements.drew(in: $0) }
        )
        canvas.onSight = onSight
        viewpoint.canvas = canvas
        canvas.trial = document.trial
        canvas.check = document.check
        return canvas
    }

    private func update(_ canvas: ModelCanvas) {
        canvas.isAway = isAway
        guard !isAway else { return }
        canvas.isPictured = isPictured && !isCalm
        canvas.hand.listsParts = listsParts
        canvas.say(name: "Model of \(document.about.name)", state: document.check.field.map { "Coloured by \($0.name)" } ?? document.isolatedTitle.map { "\($0) shown alone" } ?? document.selectedTitle.map { "\($0) selected" })
        canvas.color(document.check.paint, bending: document.check.bending, cut: document.check.plane, from: document.check.look.cut.map { ViewDirection($0.side) }, around: document.check.surroundings)
        canvas.show(document.shown, selection: document.marked.selection, parts: document.marked.parts, look: document.look, sight: document.sight, palette: colorScheme == .dark ? .dark : .light, lines: lines, grid: grid)
        canvas.bottomInset = bottomInset
    }

    /// What the bar covers at rest.
    static let restInset: CGFloat = Theme.row + 16

    /// How much of the height a model may have: as much as the view is wide, and in a low view no more than the rows of
    /// buttons above and below leave.
    static func shape(of size: CGSize, beside rest: CGFloat = restInset) -> CGFloat {
        let height = max(size.height, 1)
        return min(size.width / height, max(1 - 2 * rest / height, 0.4))
    }

    /// Where a square picture of a model lies exactly over the model, when the viewer has just opened in a part of the
    /// window. Both are drawn from the same side and framed by the same rule (`Camera.framing`).
    static func square(in region: CGRect) -> CGRect {
        let rise = CGFloat(tan(Camera.fieldOfView / 2))
        let shape = Self.shape(of: region.size)
        let side = shape * region.height * sqrt((1 + rise * rise) / (1 + rise * rise * shape * shape))
        return CGRect(x: region.midX - side / 2, y: region.midY - restInset / 2 - side / 2, width: side, height: side)
    }
}

/// Where the viewer looks from, for the room to take the model over from it.
final class Viewpoint {
    fileprivate(set) weak var canvas: ModelCanvas?
    var camera: Camera { canvas?.camera ?? Camera() }
    /// The viewer sees as much at once as it was last asked to, and shows the newest build itself.
    var isSettled: Bool { canvas.map { $0.isWidened && !$0.isGliding } ?? true }

    /// All of the model at once, in the middle.
    func fit() { canvas?.fitModel() }

    /// See as much at once as another camera, or as usual again. The model keeps its size, and only its depth changes.
    func widen(to rise: Float?) { canvas?.wide = rise }
}

/// Draws only when something changed: a still model uses no GPU and no battery.
final class ModelCanvas: MTKView, MTKViewDelegate {
    private let renderer: Renderer
    /// A picture reached the screen: when, in which movement, and how many the screen can show in a second.
    private let onShow: @MainActor @Sendable (Double, UUID, Int) -> Void
    /// How many milliseconds the graphics processor took for a picture.
    private let onDrawn: @MainActor @Sendable (Double) -> Void
    /// Called once, when the first picture with a model on it is drawn.
    var onSight: (() -> Void)?
    private(set) var scene: ModelScene?
    private var selection: Range<UInt32>?
    private var parts: Set<String> = []
    private var look: Int?
    /// What a picture showed, until something else is asked for. The person turns it like anything else.
    private var sight: Vantage?
    private var palette = Renderer.Palette.light
    private var (lines, grid) = (true, true)
    private var drawing = Renderer.Drawing()
    /// The picture is on its way to the scene.
    private var motion: Motion?
    /// Parts that the scene no longer has, while they fade.
    private var leaving: Renderer.Drawing?
    private var lastScene = -Double.infinity
    /// The newest scene, while a fade to the one before it still runs.
    private var waiting: (scene: ModelScene, arrival: Arrival?)?
    private var targets: Renderer.Targets?
    private var shownCamera = Camera()
    private var goal = Camera()
    /// How much is seen at once, on its way to what is asked for.
    private var rise = Camera().rise
    /// How much of the way up from the bar is the picture's (`Camera.lift`), and not the camera's.
    private var lift: Float = 0
    /// Asked for by the room, so that both pictures show the same depth. `nil` is as usual.
    var wide: Float? {
        didSet { if wide != oldValue { wake() } }
    }
    /// As deep as a square picture of the model, which is taken from nearer by than a tall view looks from.
    var isPictured = false {
        didSet { if isPictured != oldValue { wake() } }
    }
    /// One of several that are compared: nothing is picked or worked by hand, and no controls float over it.
    var isOnlyTurned = false
    /// What is framed in place of the model itself, so that all that are compared have one scale.
    var box: (low: SIMD3<Float>, high: SIMD3<Float>)? {
        didSet { if hasFramed, box?.low != oldValue?.low || box?.high != oldValue?.high { frameModel(animated: true) } }
    }
    /// Told where the view goes while a hand moves it, for those that go along.
    var onLead: ((Camera) -> Void)?
    var isWidened: Bool { rise == goalRise && lift == goalLift }
    /// From as near as a picture of the model is taken, a camera that slides would see another side of it.
    private var goalLift: Float { isPictured ? 1 : 0 }
    private var goalRise: Float {
        let usual = Camera().rise
        // As near as that, but never inside the model.
        let radius = max(length(drawing.high - drawing.low) / 2, 0.5)
        return max(usual, min(isPictured ? pictureRise : wide ?? usual, goal.distance * usual / (radius * 1.2)))
    }
    private var pictureRise: Float {
        let half = Camera.fieldOfView / 2
        return tan(half) * sin(half) / sin(atan(tan(half) * shape))
    }
    private var spin = SIMD2<Float>.zero
    private var isTouched = false
    private var taps = TapStage.rest
    /// Undoes what the last tap selected.
    private var takeBack: (() -> Void)?
    #if os(iOS)
    private let tick = UISelectionFeedbackGenerator()
    #endif
    /// A finger on the model, or the main button of a Mac.
    let hand = ModelHand()
    /// How a finger's drag turns the view: where it was last, when, and how fast it went.
    private var turning: (last: CGPoint, time: TimeInterval, speed: CGPoint)?
    /// The model with physics on, when somebody tries it, and whatever a finger does with its parts.
    weak var trial: TrialDesk? {
        didSet {
            trial?.wake = { [weak self] in self?.redraw() }
            hand.desk = trial
            trial?.viewerHand = hand
        }
    }
    /// What an analysis found, when it is on the model.
    weak var check: CheckDesk?
    private(set) var paint: FieldPaint?
    private var bending: Float = 0
    /// The cut through a result, and the side it is seen from.
    private var cut: SIMD4<Float>?
    private var cutSide: ViewDirection?
    /// Whether the view was widened to what goes on around the model.
    private var isAround = false
    private var markSeen: (at: CFTimeInterval, spot: FieldPaint.Spot?, isHidden: Bool) = (0, nil, false)
    /// How the trial had the parts in the last picture. The scene has them itself while there is none.
    private(set) var tried: TrialFrame?
    private var hasFramed = false
    /// Width by height when last drawn, and 1 for anything wider than high.
    private var framedShape: Float?
    /// Something changed that no presented frame shows yet.
    private var isStale = true
    private var lastFrame = CACurrentMediaTime()
    /// Seconds since the last frame that was drawn, for the motion of the model.
    private var glided = 0.0
    /// Frames of ours that the GPU has not finished. It gets the next one while it still draws the last: one at a time, a
    /// frame that takes it longer than a refresh of 8 ms would halve the pace. With a third there is a wait for a drawable.
    private var underway = 0
    private static let mostUnderway = 2
    /// A new one each time drawing starts after a rest.
    private var run = UUID()
    /// Draws the last picture once more, when the system had time for it.
    private var again: Task<Void, Never>?
    private var isRepeating = false

    var bottomInset: CGFloat = 0 {
        didSet {
            guard bottomInset != oldValue else { return }
            // A part shown alone goes on filling what a panel leaves when that opens or closes.
            if hasFramed, newest?.excerpt != nil { goal.zoom(by: fit(over: bottomInset) / fit(over: oldValue)) }
            redraw()
        }
    }

    var isAway = false {
        didSet {
            guard isAway != oldValue else { return }
            if isAway {
                isPaused = true
                arrive()
                targets = nil
                releaseDrawables()
            } else {
                redraw()
            }
        }
    }

    init(
        renderer: Renderer, onShow: @escaping @MainActor @Sendable (Double, UUID, Int) -> Void, onDrawn: @escaping @MainActor @Sendable (Double) -> Void
    ) {
        self.renderer = renderer
        self.onShow = onShow
        self.onDrawn = onDrawn
        super.init(frame: .zero, device: renderer.device)
        hand.holder = self
        delegate = self
        colorPixelFormat = Renderer.pixelFormat
        isPaused = true
        enableSetNeedsDisplay = false
        listen()
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("Never loaded from a nib") } // lint: allow required by UIKit, unavailable to call

    func stop() {
        isPaused = true
        again?.cancel()
        delegate = nil
        scene = nil
        motion = nil
        // The window of the finger is gone.
        hand.left(isLost: true)
        tried = nil
        leaving = nil
        waiting = nil
        drawing = Renderer.Drawing()
        targets = nil
        releaseDrawables()
    }

    func show(_ scene: ModelScene?, selection: Range<UInt32>?, parts: Set<String>, look: Int, sight: Vantage?, palette: Renderer.Palette, lines: Bool, grid: Bool) {
        let wasEmpty = drawing.isEmpty
        let showsOthers = scene?.excerpt?.names != newest?.excerpt?.names
        if scene?.id != newest?.id {
            waiting = nil
            if let scene, motion?.isFading == true {
                waiting = (scene, scene.handover.take())
            } else {
                set(scene, arrival: scene?.handover.take(), palette: palette)
            }
        }
        self.selection = selection
        self.parts = parts
        self.palette = palette
        (self.lines, self.grid) = (lines, grid)
        compose()
        // The view follows a model that appears; after that the person holds the camera.
        if wasEmpty, !drawing.isEmpty { frameModel(animated: hasFramed) }
        else if let last = self.look, last != look, !drawing.isEmpty { frame(scene?.box(of: selection, parts: parts)) }
        // A part shown alone fills the view, and so does the whole model after it.
        else if showsOthers, !drawing.isEmpty { frameModel(animated: true) }
        self.look = look
        if sight != self.sight {
            self.sight = sight
            if let sight { frame(like: sight) }
        }
        redraw()
    }

    /// What `show` draws from now on.
    fileprivate func color(_ paint: FieldPaint?, bending: Float, cut: SIMD4<Float>?, from side: ViewDirection?, around box: (low: SIMD3<Float>, high: SIMD3<Float>)?) {
        (self.paint, self.bending, self.cut) = (paint, bending, cut)
        guard side != cutSide else { return }
        cutSide = side
        // Turned so that the face of the cut is in sight, and still seen a little from the side.
        guard let side else {
            if isAround { frameModel(animated: true) }
            isAround = false
            return
        }
        spin = .zero
        var turned = goal
        (turned.yaw, turned.pitch) = (side.angles.yaw - (side == .insideFromTop ? 0 : 0.35), max(min(side.angles.pitch, 1), 0.3))
        if let box {
            turned = turned.framing(low: box.low, high: box.high, aspect: shape)
            isAround = true
        }
        goal = turned.nearest(to: goal)
    }

    /// Glide from what is on screen to a new scene. From one with too little in common, or none, it is simply shown.
    private func set(_ scene: ModelScene?, arrival: Arrival?, palette: Renderer.Palette) {
        let now = CACurrentMediaTime()
        // What a hand has moved by its joint is where it is, whichever build is in front. Physics keeps nothing of the old one.
        let isPhysics = tried != nil && tried?.only == nil
        let before = isPhysics ? nil : tried, next = trial?.frame(of: scene, after: 0)
        // The marks that the picture has, for the parts of it that fade away.
        let (held, answering) = (hand.held, hand.answering)
        if let scene, let old = self.scene, let arrival, !isPhysics {
            let arrival = arrival.from == old.id ? arrival : Arrival(scene, instead: old)
            motion = Motion(
                to: scene, from: old, arrival: arrival, last: motion, before: before, now: next, gap: now - lastScene,
                fadesOnly: Host.isCalm, palette: palette, device: renderer.device
            )
        } else {
            motion = nil
        }
        // A trial that is kept has the parts where this scene has them. After any other they start anew.
        tried = next
        leaving = motion?.leaving.map {
            var drawing = renderer.drawing(
                of: $0.scene, selection: selection, parts: parts, held: held, answering: answering, palette: palette, motion: $0.motion, only: $0.parts
            )
            drawing.trial = before
            return drawing
        }
        lastScene = now
        hand.relocate(to: scene)
        self.scene = scene
    }

    /// What the picture is, or will be once a fade is over.
    private var newest: ModelScene? { waiting?.scene ?? scene }

    /// The picture is not the newest build yet.
    var isGliding: Bool { motion != nil }

    /// Nobody sees the rest of the way.
    private func arrive() {
        guard isGliding else { return }
        scene = waiting?.scene ?? scene
        (motion, leaving, waiting) = (nil, nil, nil)
        if tried?.only != nil { tried = trial?.frame(of: scene, after: 0) }
        compose()
    }

    /// The parts are where the trial has them, and go back to where they belong when it is over.
    private func follow(_ now: TrialFrame?) {
        if now == nil, let last = tried, let scene {
            // The next scene is on its way here. To go back in this one would be a jump on the way to it.
            guard trial?.isNewest(scene.id) != false else { return }
            tried = nil
            let back = Host.isCalm ? nil : Motion(backTo: scene, from: last, palette: palette, device: renderer.device)
            // The build has come that a hand asked for: nothing goes back, and whatever else glides goes on.
            if last.only == nil || back != nil { (motion, leaving) = (back, nil) }
            compose()
            isStale = true
        } else if let now {
            // The way to the scene is cut short, because the trial began where it ends.
            if now.only == nil, motion != nil { arrive() }
            tried = now
            drawing.trial = now
            if now.only == nil { hand.showNews() }
        }
    }

    private func compose() {
        defer { drawing.trial = tried }
        drawing = renderer.drawing(of: scene, selection: selection, parts: parts, held: hand.held, answering: hand.answering, palette: palette, motion: motion, paint: paint, bending: bending)
    }

    private var aspect: Float { Float(bounds.width / max(bounds.height, 1)) }
    private var shape: Float { Float(ModelView.shape(of: bounds.size, beside: isOnlyTurned ? 0 : ModelView.restInset)) }

    /// How much of the height a part shown alone may have: what the row of buttons at the top and a panel leave.
    private func fit(over inset: CGFloat) -> Float {
        let height = max(bounds.height, 1), top = above + Theme.target + 10 + Theme.gap
        return min(shape, max(Float((height - inset - 2 * top) / height), 0.2))
    }

    /// Move to a part, with some of what is around it, or to the whole model.
    private func frame(_ box: (low: SIMD3<Float>, high: SIMD3<Float>)?) {
        guard let box else { return frameModel(animated: true) }
        goal = shownCamera.framing(low: box.low, high: box.high, aspect: shape)
        goal.distance *= 1.3
        wake()
    }

    /// Move to where a picture was taken from.
    private func frame(like sight: Vantage) {
        spin = .zero
        goal = shownCamera.facing(sight.aim).framing(target: sight.target, radius: sight.radius, aspect: shape).nearest(to: shownCamera)
        wake()
    }

    private func frameModel(animated: Bool) {
        let bounds = newest?.build.bounds
        let low = box?.low ?? bounds.flatMap { SIMD3<Float>($0.min) } ?? drawing.low, high = box?.high ?? bounds.flatMap { SIMD3<Float>($0.max) } ?? drawing.high
        goal = shownCamera.framing(low: low, high: high, aspect: newest?.excerpt == nil ? shape : fit(over: bottomInset))
        if !animated { (shownCamera, rise, lift) = (goal, goalRise, goalLift) }
        hasFramed = self.bounds.width > 0
        wake()
    }

    /// Go where another one that is compared with this goes. A hand on this one, or none, decides over what still spins.
    func follow(_ camera: Camera) {
        guard !isTouched else { return }
        spin = .zero
        goal = camera
        wake()
    }

    /// Begin where the others are.
    func begin(like camera: Camera) { (shownCamera, goal) = (camera, camera) }

    /// Draw every frame until the camera rests.
    private func wake() {
        again?.cancel()
        (again, isRepeating) = (nil, false)
        guard isPaused, !isAway else { return }
        lastFrame = CACurrentMediaTime()
        run = UUID()
        isPaused = false
    }

    /// Keep trying until a frame really reaches the screen: one asked for during a transition can be dropped.
    func redraw() {
        isStale = true
        wake()
    }

    // MARK: - Drawing

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
        targets = nil
        if !hasFramed, !drawing.isEmpty { frameModel(animated: false) }
        // A narrower view would cut off the sides, as when a panel opens beside it.
        let shape = self.shape
        if hasFramed, let framedShape, shape != framedShape { goal.zoom(by: shape / framedShape) }
        framedShape = hasFramed ? shape : nil
        redraw()
    }

    func draw(in view: MTKView) {
        let now = CACurrentMediaTime()
        let passed = now - lastFrame
        let elapsed = Float(min(passed, 0.05))
        lastFrame = now
        glided += Double(elapsed)
        if !isTouched, spin != .zero {
            goal.orbit(by: spin * elapsed)
            spin *= exp(-4 * elapsed)
            if length(spin) < 0.02 { spin = .zero }
            onLead?(goal)
        }
        if isTouched { onLead?(goal) }
        shownCamera = shownCamera.isClose(to: goal) ? goal : shownCamera.moved(towards: goal, by: 1 - exp(-18 * elapsed))
        follow(trial?.frame(of: scene, after: passed))
        rise = abs(goalRise - rise) < 0.002 ? goalRise : rise + (goalRise - rise) * (1 - exp(-12 * elapsed))
        lift = abs(goalLift - lift) < 0.002 ? goalLift : lift + (goalLift - lift) * (1 - exp(-12 * elapsed))
        let brightness = hand.brighten()
        let isResting = !isTouched && !hand.isGlowing && trial?.isMoving != true && spin == .zero && shownCamera == goal && isWidened

        // Asking for a drawable while the GPU is behind would block every tap and slider until it catches up.
        // The next tick tries again.
        guard underway < Self.mostUnderway, let drawable = currentDrawable else { return }
        let (width, height) = (drawable.texture.width, drawable.texture.height)
        if targets?.width != width || targets?.height != height {
            targets = Renderer.Targets(device: renderer.device, width: width, height: height)
        }
        guard let targets else { return }
        if let motion, !motion.advance(by: glided) {
            // From here on it is the scene itself, with nothing added.
            self.motion = nil
            leaving = nil
            if let next = waiting {
                waiting = nil
                set(next.scene, arrival: next.arrival, palette: palette)
            }
            compose()
            isStale = true
        }
        if let check, check.isShown { mark(for: check, isResting: isResting) }
        hand.name(isResting: isResting)
        drawable.whenShown { [onShow, run, rate = preferredFramesPerSecond] in onShow($0, run, rate) }
        let commands = renderer.draw(
            drawing, leaving: leaving, camera: camera, palette: palette, scale: Float(density), targets: targets,
            into: drawable.texture, presenting: drawable, cut: cut ?? sight?.cut, lines: lines, grid: grid, glow: brightness, held: hand.marks(),
            onFinish: { [weak self, onDrawn, hasModel = !drawing.isEmpty] in
                self?.underway -= 1
                onDrawn($0)
                guard hasModel, let onSight = self?.onSight else { return }
                self?.onSight = nil
                onSight()
            }
        )
        if commands != nil { (underway, glided) = (underway + 1, 0) }
        // Rest only after a second frame of the same thing, so the last change is never the one that was lost.
        if isResting, motion == nil, !isStale { rest() }
        isStale = false
    }

    /// Stop until something changes. A busy system can drop both of the last frames, and then an old picture, or none of the
    /// model, would stay for as long as nobody touches it. So the same is drawn once more a little later.
    private func rest() {
        isPaused = true
        guard !isRepeating else { return isRepeating = false }
        again = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(0.5)) } catch { return }
            guard let self, isPaused, !isAway else { return }
            redraw()
            isRepeating = true
        }
    }

    // MARK: - Gestures

    /// Something took hold of the view, with a finger or a pointer.
    private func take() {
        endWriting()
        isTouched = true
        spin = .zero
        wake()
    }

    private static let perPoint = Float.pi / 360

    /// It goes on turning for a moment, as fast as it was let go.
    private func coast(at velocity: CGPoint) {
        guard !Host.isCalm else { return }
        spin = SIMD2(Float(velocity.x), Float(velocity.y)) * Self.perPoint * 0.6
        wake()
    }

    func fitModel() {
        guard !drawing.isEmpty else { return }
        frameModel(animated: true)
        onLead?(goal)
    }

    private func pick(at point: CGPoint) {
        // With a result on the model a finger asks for a value and not for a part.
        if paint != nil {
            let before = check?.tapped
            read(at: point)
            takeBack = { [weak self] in self?.check?.tap(before) }
            return
        }
        // A tap would meet the half that is not drawn.
        guard sight?.cut == nil, !isOnlyTurned else { return }
        let ray = ray(at: point)
        let hit = scene?.nearest(origin: ray.origin, direction: ray.direction, tried: tried)
        #if os(iOS)
        if hit != nil { tick.selectionChanged() }
        #endif
        takeBack = hand.pick(hit, at: point)
    }

    /// The camera as drawn, with the model centred above the floating controls.
    var camera: Camera {
        var camera = shownCamera
        let height = Float(max(bounds.height, 1))
        camera.pan(by: [0, Float(-bottomInset / 2) * (1 - lift)], height: height)
        camera.widen(to: rise)
        camera.lift = lift * Float(bottomInset) / height
        return camera
    }

    private func ray(at point: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>) {
        camera.ray(through: SIMD2(Float(point.x / bounds.width * 2 - 1), Float(1 - point.y / bounds.height * 2)), aspect: aspect)
    }

    /// Where the marked spot is in this picture, and whether something is in front of it.
    private func mark(for check: CheckDesk, isResting: Bool) {
        guard let paint, let scene, let spot = check.mark, motion == nil else { return check.marked(at: nil, isHidden: false) }
        let now = CACurrentMediaTime(), point = spot.place(enlarged: bending)
        // Every triangle is looked at, so while the model turns this is done a few times a second.
        if isResting || spot != markSeen.spot || now - markSeen.at > 0.15 {
            let isHidden = paint.hides(point, from: shownCamera.position, on: scene, enlarged: bending, cut: cut, size: simd_distance(drawing.low, drawing.high))
            markSeen = (now, spot, isHidden)
        }
        check.marked(at: outlook?.place(of: point), isHidden: markSeen.isHidden)
    }

    /// The value under a point of the view, for a finger and for CI.
    func read(at point: CGPoint) {
        guard let check, let paint, let scene, motion == nil else { return }
        let ray = ray(at: point)
        let spot = paint.read(origin: ray.origin, direction: ray.direction, on: scene, enlarged: bending, cut: cut)
        #if os(iOS)
        if spot != nil { tick.selectionChanged() }
        #endif
        check.tap(spot)
        redraw()
    }

    // MARK: - A finger

    /// The system counts the landings that follow each other closely.
    func landed(at point: CGPoint, radius: CGFloat = 0, count: Int = 1) {
        endWriting()
        taps = tapStep(stage: taps, event: .landed(count: UInt32(clamping: count))).stage
        #if os(iOS)
        tick.prepare()
        #endif
        // Whatever still turns stands still under a finger.
        (turning, spin) = (nil, .zero)
        hand.landed(at: point, radius: radius)
    }

    #if DEBUG
    /// For CI.
    var isTried: Bool { tried != nil }
    /// How many parts the trial has bent.
    var bent: Int { tried?.shapes.count ?? 0 }
    #endif

    // MARK: - The system

    #if os(iOS)
    private var above: CGFloat { window?.safeAreaInsets.top ?? 0 }
    private var density: CGFloat { contentScaleFactor }
    private func endWriting() { window?.endEditing(true) }

    func say(name: String, state: String?) { (accessibilityLabel, accessibilityValue) = (name, state) }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let screen = window?.windowScene?.screen { preferredFramesPerSecond = screen.maximumFramesPerSecond }
    }

    private func listen() {
        isAccessibilityElement = true
        accessibilityHint = "Double-tap to turn it with a finger, or choose an action"
        accessibilityTraits = .allowsDirectInteraction
        // It fills the screen. Without this a flick to the next button would turn the model, and nobody could leave it.
        accessibilityDirectTouchOptions = .requiresActivation
        accessibilityCustomActions = [
            turn("Turn left", by: [-.pi / 4, 0]), turn("Turn right", by: [.pi / 4, 0]),
            turn("See more from above", by: [0, .pi / 6]), turn("See more from below", by: [0, -.pi / 6]),
            UIAccessibilityCustomAction(name: "See all of it") { [weak self] _ in
                guard let self, !drawing.isEmpty else { return false }
                frameModel(animated: true)
                return true
            },
        ]

        // CUSTOM: one for a tap, a hold, a pull and a turn, because one rule in the core tells them apart.
        let finger = FingerRecognizer(hand) { [weak self] in self?.landed(at: $0, radius: $1, count: $2) }
        let pan = UIPanGestureRecognizer(target: self, action: #selector(pan(_:)))
        pan.minimumNumberOfTouches = 2
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinch(_:)))
        for recognizer in [finger, pan, pinch] {
            recognizer.delegate = self
            addGestureRecognizer(recognizer)
        }
        addGestureRecognizer(UIHoverGestureRecognizer(target: hand, action: #selector(ModelHand.hover(_:))))
    }

    private func turn(_ name: String, by angle: SIMD2<Float>) -> UIAccessibilityCustomAction {
        UIAccessibilityCustomAction(name: name) { [weak self] _ in
            guard let self else { return false }
            goal.orbit(by: angle)
            onLead?(goal)
            wake()
            return true
        }
    }

    private func track(_ recognizer: UIGestureRecognizer) {
        switch recognizer.state {
        case .began:
            take()
        case .ended, .cancelled, .failed: isTouched = false
        default: break
        }
    }

    @objc private func pan(_ recognizer: UIPanGestureRecognizer) {
        track(recognizer)
        let moved = recognizer.translation(in: self)
        recognizer.setTranslation(.zero, in: self)
        goal.pan(by: SIMD2(Float(moved.x), Float(moved.y)), height: Float(bounds.height))
    }

    @objc private func pinch(_ recognizer: UIPinchGestureRecognizer) {
        track(recognizer)
        goal.zoom(by: Float(recognizer.scale))
        recognizer.scale = 1
    }

    /// Two fingers move the view, but not while one of them has a part.
    override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        if recognizer is UIPinchGestureRecognizer || recognizer is UIPanGestureRecognizer { return hand.touch.stage != .held }
        return super.gestureRecognizerShouldBegin(recognizer)
    }
    #else
    /// What the pointer does since another button went down, or the main one with a key. The rule is in the core (`pointer_drag`).
    private var grab: (act: PointerAct, last: CGPoint)?
    private var above: CGFloat { safeAreaInsets.top }
    private var density: CGFloat { window?.backingScaleFactor ?? 2 }
    private func endWriting() { window?.makeFirstResponder(self) }

    /// From the top, as everything else that draws and measures here counts.
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    /// A click that brings the window to the front already turns the model.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    func say(name: String, state: String?) {
        setAccessibilityLabel(name)
        setAccessibilityValue(state)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let screen = window?.screen { preferredFramesPerSecond = screen.maximumFramesPerSecond }
    }

    private func listen() {
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
        setAccessibilityHelp("Drag to turn it, scroll to move, pinch to zoom")
        setAccessibilityCustomActions([
            turn("Turn left", by: [-.pi / 4, 0]), turn("Turn right", by: [.pi / 4, 0]),
            turn("See more from above", by: [0, .pi / 6]), turn("See more from below", by: [0, -.pi / 6]),
            NSAccessibilityCustomAction(name: "See all of it") { [weak self] in
                self?.fitModel()
                return self != nil
            },
        ])
    }

    private func turn(_ name: String, by angle: SIMD2<Float>) -> NSAccessibilityCustomAction {
        NSAccessibilityCustomAction(name: name) { [weak self] in
            guard let self else { return false }
            goal.orbit(by: angle)
            onLead?(goal)
            wake()
            return true
        }
    }

    // MARK: A pointer above the model

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .cursorUpdate, .activeInKeyWindow, .inVisibleRect], owner: self))
    }

    override func mouseMoved(with event: NSEvent) {
        // A button or a panel over the model is not the model.
        guard let content = window?.contentView, content.hitTest(content.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow) === self
        else { return hand.hoverEnded() }
        hand.hovered(at: place(of: event))
    }

    override func mouseExited(with event: NSEvent) { hand.hoverEnded() }
    override func cursorUpdate(with event: NSEvent) { pointed() }

    /// An open hand over what can be taken, and a closed one while it is held.
    private func pointed() {
        let cursor: NSCursor = switch hand.touch.stage {
        case .held: .closedHand
        case .over, .down: hand.touch.canMove ? .openHand : .arrow
        case .rest, .view: .arrow
        }
        if NSCursor.current != cursor { cursor.set() }
    }

    private func place(of event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }

    private func keys(of event: NSEvent) -> PointerKeys {
        PointerKeys(shift: event.modifierFlags.contains(.shift), command: event.modifierFlags.contains(.command))
    }

    private func press(_ button: PointerButton, _ event: NSEvent) {
        let point = place(of: event), keys = keys(of: event)
        // The main button goes the way of a finger.
        if pointerTouches(button: button, keys: keys) { return landed(at: point, count: event.clickCount) }
        take()
        grab = (pointerDrag(button: button, keys: keys), point)
    }

    private func move(_ event: NSEvent) {
        let point = place(of: event)
        guard let grab else { return hand.moved(to: point, at: event.timestamp) }
        self.grab?.last = point
        follow(grab.act, by: CGPoint(x: point.x - grab.last.x, y: point.y - grab.last.y))
    }

    private func follow(_ act: PointerAct, by: CGPoint) {
        switch act {
        case .orbit: goal.orbit(by: SIMD2(Float(by.x), Float(by.y)) * Self.perPoint)
        case .pan: goal.pan(by: SIMD2(Float(by.x), Float(by.y)), height: Float(bounds.height))
        case .zoom: goal.zoom(by: pointerZoom(distance: Float(-by.y), isSmooth: true))
        }
        onLead?(goal)
        wake()
    }

    private func release(_ event: NSEvent) {
        if grab == nil {
            hand.lifted(at: event.timestamp)
            hand.left()
        }
        (grab, isTouched) = (nil, false)
    }

    override func mouseDown(with event: NSEvent) { press(.main, event) }
    override func mouseDragged(with event: NSEvent) { move(event) }
    override func mouseUp(with event: NSEvent) { release(event) }
    override func rightMouseDown(with event: NSEvent) { press(.second, event) }
    override func rightMouseDragged(with event: NSEvent) { move(event) }
    override func rightMouseUp(with event: NSEvent) { release(event) }
    override func otherMouseDown(with event: NSEvent) { press(.middle, event) }
    override func otherMouseDragged(with event: NSEvent) { move(event) }
    override func otherMouseUp(with event: NSEvent) { release(event) }

    override func scrollWheel(with event: NSEvent) {
        let by = CGPoint(x: event.scrollingDeltaX, y: event.scrollingDeltaY)
        guard by != .zero else { return }
        spin = .zero
        let act = pointerScroll(isSmooth: event.hasPreciseScrollingDeltas, keys: keys(of: event))
        if act == .zoom {
            goal.zoom(by: pointerZoom(distance: Float(by.y), isSmooth: event.hasPreciseScrollingDeltas))
            onLead?(goal)
            wake()
        } else {
            // A step of a wheel is a few points.
            let step: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 10
            follow(act, by: CGPoint(x: by.x * step, y: by.y * step))
        }
    }

    override func magnify(with event: NSEvent) {
        spin = .zero
        goal.zoom(by: Float(1 + event.magnification))
        onLead?(goal)
        wake()
    }

    override func smartMagnify(with event: NSEvent) { fitModel() }
    #endif
}

extension ModelCanvas: HandHolder {
    var outlook: Outlook? {
        guard bounds.width > 0, bounds.height > 0 else { return nil }
        let camera = self.camera, size = bounds.size, aspect = Float(size.width / size.height)
        return Outlook(
            seen: camera.viewProjection(aspect: aspect), size: size, eye: camera.position, forward: camera.forward,
            scale: size.height / Double(2 * camera.distance * camera.rise)
        ) { camera.ray(through: SIMD2(Float($0.x / size.width * 2 - 1), Float(1 - $0.y / size.height * 2)), aspect: aspect).direction }
    }

    /// A result lies on the model, or it is one of several that are compared.
    var isWorked: Bool { !isOnlyTurned && paint == nil }
    var selected: Int? { scene?.selected(by: selection, parts: parts) }
    var top: CGFloat { above + Theme.target + 10 }

    func drawnPlace(of part: Int) -> simd_float4x4? { renderer.place(of: part, in: drawing) }

    func turnBegan(at point: CGPoint) {
        take()
        turning = (point, CACurrentMediaTime(), .zero)
    }

    func turned(to point: CGPoint, at time: TimeInterval) {
        guard var turning else { return }
        let by = CGPoint(x: point.x - turning.last.x, y: point.y - turning.last.y), seconds = max(time - turning.time, 0.001)
        // The last few moves together, because one alone is as much noise as speed.
        turning.speed = CGPoint(x: (turning.speed.x + by.x / seconds) / 2, y: (turning.speed.y + by.y / seconds) / 2)
        (turning.last, turning.time) = (point, time)
        self.turning = turning
        goal.orbit(by: SIMD2(Float(by.x), Float(by.y)) * Self.perPoint)
        onLead?(goal)
        wake()
    }

    func turnEnded(at time: TimeInterval?) {
        // At rest before it was let go, it stays where it is.
        if let time, let turning, time - turning.time < 0.05 { coast(at: turning.speed) }
        (turning, isTouched) = (nil, false)
    }

    /// The first tap or click selects at once. When a second follows, it takes that back and shows the whole model.
    func tapped(at point: CGPoint) {
        let step = tapStep(stage: taps, event: .tapped)
        taps = step.stage
        let undo = takeBack
        takeBack = nil
        switch step.effect {
        case .nothing: break
        case .select: pick(at: point)
        case .showAll:
            undo?()
            fitModel()
        }
    }

    func remarked() {
        compose()
        #if os(macOS)
        pointed()
        #endif
    }
}

#if os(iOS)
extension ModelCanvas: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ one: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        one is UIPinchGestureRecognizer || other is UIPinchGestureRecognizer || one is FingerRecognizer && other.view === self
            || other is FingerRecognizer && one.view === self
    }
}
#endif

nonisolated extension ModelScene {
    /// The part a ray meets first, and how far along. It goes through the parts from the nearest box on, and stops at the
    /// first box that begins behind what was met: on a large model few triangles are looked at.
    /// `tried` is how a trial has the parts.
    func nearest(origin: SIMD3<Float>, direction: SIMD3<Float>, tried: TrialFrame? = nil) -> (instance: Instance, index: Int, distance: Float)? {
        typealias Met = (index: Int, mesh: GPUMesh, from: SIMD3<Float>, along: SIMD3<Float>, begins: Float)
        let met = build.instances.enumerated().compactMap { index, instance -> Met? in
            guard instance.mode != .background, let mesh = tried?.shapes[index] ?? meshes[instance.meshKey] else { return nil }
            let inverse = ((tried?.places).flatMap { $0.indices.contains(index) ? $0[index] : nil } ?? simd_float4x4(columnMajor: instance.transform)).inverse
            let localOrigin = inverse * SIMD4(origin, 1)
            // Not normalised, so distances of differently scaled parts compare.
            let localDirection = inverse * SIMD4(direction, 0)
            let from = SIMD3(localOrigin.x, localOrigin.y, localOrigin.z)
            let along = SIMD3(localDirection.x, localDirection.y, localDirection.z)
            return mesh.meets(origin: from, direction: along).map { (index, mesh, from, along, $0) }
        }
        var nearest: (instance: Instance, index: Int, distance: Float)?
        for one in met.sorted(by: { $0.begins < $1.begins }) {
            if let nearest, one.begins > nearest.distance { break }
            if let distance = one.mesh.hit(origin: one.from, direction: one.along), distance < nearest?.distance ?? .infinity {
                nearest = (build.instances[one.index], one.index, distance)
            }
        }
        return nearest
    }

    /// All pieces that go by this name.
    func pieces(named name: String?, beside: String?) -> [Int] {
        build.instances.indices.filter { build.instances[$0].name == name && build.instances[$0].beside == beside }
    }

    /// What people call a part.
    func title(of part: Int) -> String? {
        guard build.instances.indices.contains(part) else { return nil }
        return build.instances[part].name.map { partPlace(name: $0).title ?? nameWords(name: $0) }
    }

    /// The first part that is selected.
    func selected(by selection: Range<UInt32>?, parts: Set<String>) -> Int? {
        guard selection != nil || !parts.isEmpty else { return nil }
        return build.instances.firstIndex { $0.isSelected(by: selection, parts: parts) }
    }

    /// The first joint that a hand can work and that moves this part.
    func handle(of part: Int) -> Handle? {
        guard build.instances.indices.contains(part), let name = build.instances[part].name else { return nil }
        return build.handles.first { $0.parts.contains(name) && graspTaken(handle: $0) != nil }
    }

    /// The nearest part beside a point of the picture that `can` be moved and is seen there: where it is nearest, and how far
    /// off in the picture's points. `seen` leads from the scene to the picture, which is as large as `size`.
    func beside(
        _ point: SIMD2<Float>, within: Float, seen: simd_float4x4, size: SIMD2<Float>, from eye: SIMD3<Float>, tried: TrialFrame?, where can: (Int) -> Bool
    ) -> (index: Int, spot: SIMD3<Float>, off: Float)? {
        var found: [(index: Int, spot: SIMD3<Float>, off: Float)] = []
        for (index, instance) in build.instances.enumerated() where instance.mode != .background && can(index) {
            guard let mesh = tried?.shapes[index] ?? meshes[instance.meshKey] else { continue }
            let place = (tried?.places).flatMap { $0.indices.contains(index) ? $0[index] : nil } ?? simd_float4x4(columnMajor: instance.transform)
            guard let near = mesh.beside(point, within: within, seen: seen * place, size: size) else { continue }
            found.append((index, (place * SIMD4(near.point, 1)).direction, near.off))
        }
        // What is behind something else is not what a finger is on.
        return found.sorted { $0.off < $1.off }.prefix(4).first { one in
            let way = one.spot - eye, far = length(way)
            guard far > 0, let hit = nearest(origin: eye, direction: way / far, tried: tried) else { return true }
            return hit.index == one.index || hit.distance > far * 0.998
        }
    }
}
