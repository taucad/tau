import MetalKit
import Observation
import RevZeroCore
import SwiftUI

/// Turns the model on a page of pictures that was touched last, or that a pointer is on, drawn live at the pace of the
/// screen. Every other tile is a still picture and costs nothing.
///
/// There is one surface for all tiles. It begins with exactly the still picture and goes back to it, so neither change can
/// be seen. Which tile has it, and when, is in the core (`spin`).
@Observable
final class Spinner {
    /// What the surface stands for now.
    private(set) var shown: Piece.ID?
    /// It is drawn, and takes the place of the still picture.
    private(set) var isSeen = false
    @ObservationIgnored let surface: SpinSurface?
    @ObservationIgnored private let model: (Piece.ID) async -> ModelScene?
    @ObservationIgnored private var spin = spinInitial()
    /// Those touched since nothing turned. The core knows them by their place here.
    @ObservationIgnored private var tiles: [Piece.ID] = []
    @ObservationIgnored private var reading: Task<Void, Never>?
    /// The model of the tile that is wanted.
    @ObservationIgnored private var next: ModelScene?
    /// The tile that was touched last on this page. It turns again when it comes back into sight.
    @ObservationIgnored private var last: Piece.ID?
    /// While the page moves under a finger no other model comes on the surface, so nothing holds the scroll up.
    @ObservationIgnored var isPageMoving = false { didSet { if !isPageMoving { begin() } } }

    init(renderer: Renderer?, model: @escaping (Piece.ID) async -> ModelScene?) {
        self.model = model
        surface = renderer.map { SpinSurface(renderer: $0) }
        surface?.onSeen = { [weak self] in self?.isSeen = true }
        surface?.onReturned = { [weak self] in self?.send(.returned) }
    }

    /// It turns from now on, also when the finger has gone.
    func touch(_ piece: Piece.ID) {
        last = piece
        start(SpinEvent.touched, piece)
    }

    /// It turns while the pointer is on it.
    func point(at piece: Piece.ID, _ isOn: Bool) {
        if isOn { start(SpinEvent.pointedAt, piece) } else { send(SpinEvent.pointedAway, piece) }
    }

    /// It turns back, because it is opened or put down.
    func letGo(_ piece: Piece.ID) { send(SpinEvent.letGo, piece) }

    func appear(_ piece: Piece.ID) { if last == piece { touch(piece) } }

    /// It is out of sight.
    func leave(_ piece: Piece.ID) { send(SpinEvent.gone, piece) }

    /// Its picture is another one now, and so is its model.
    func renew(_ piece: Piece.ID) {
        guard last == piece else { return }
        leave(piece)
        touch(piece)
    }

    /// At once, as when the person leaves the page, or the app the screen and may not draw any more.
    func stop() {
        last = nil
        for piece in tiles { leave(piece) }
    }

    func shows(_ piece: Piece.ID) -> Bool { isSeen && shown == piece }

    private func start(_ event: (UInt32) -> SpinEvent, _ piece: Piece.ID) {
        guard surface != nil else { return }
        if !tiles.contains(piece) { tiles.append(piece) }
        send(event, piece)
    }

    private func send(_ event: (UInt32) -> SpinEvent, _ piece: Piece.ID) {
        if let tile = tiles.firstIndex(of: piece) { send(event(UInt32(tile))) }
    }

    private func send(_ event: SpinEvent) {
        let before = spin
        spin = spinStep(spin: before, event: event)
        guard spin != before else { return }
        let isNew = spin.stage == .turning && (before.stage == .still || spin.shown != before.shown)
        if isNew, let next {
            surface?.show(next)
            (shown, isSeen) = (tiles[Int(spin.shown)], false)
        }
        if spin.wanted != before.wanted { read(spin.wanted) }
        surface?.isHeld = spin.stage == .turning
        guard spin.stage == .still else { return }
        if before.stage != .still {
            surface?.clear()
            (shown, isSeen) = (nil, false)
        }
        if spin.wanted == nil { tiles = [] }
    }

    private func read(_ tile: UInt32?) {
        reading?.cancel()
        (reading, next) = (nil, nil)
        guard let tile else { return }
        let piece = tiles[Int(tile)]
        reading = Task { [weak self, model] in
            let scene = await model(piece)
            guard !Task.isCancelled, let self else { return }
            next = scene
            if scene == nil { send(.gone(tile: tile)) } else { begin() }
        }
    }

    /// The model that is wanted has been read, and nothing else moves.
    private func begin() {
        if !isPageMoving, next != nil, let tile = spin.wanted { send(.ready(tile: tile)) }
    }
}

/// Draws one model that turns, as large and from the same place as its still picture (`Renderer.portrait`).
// CUSTOM: a video or a set of pictures would have to be drawn ahead for every model, and has only the sides that it holds.
final class SpinSurface: MTKView, MTKViewDelegate {
    /// Radians in a second: once round in six.
    private static let pace = 2 * Float.pi / 6
    /// Seconds until it turns that fast.
    private static let start: Float = 0.25

    private let renderer: Renderer
    private var drawing = Renderer.Drawing()
    private var camera = Camera()
    private var targets: Renderer.Targets?
    /// How far it has turned from its still picture, and how fast it turns.
    private var (turn, speed) = (Float(0), Float(0))
    /// The way back, from where it was let go and with the speed it had.
    private var back: (glide: Glide, turn: Float, speed: Float)?
    private var isDrawing = false
    private var isSeen = false
    private var last = 0.0
    /// A new one for each model, so that what is still being drawn of another says nothing about this one.
    private var run = 0
    var onSeen: () -> Void = {}
    var onReturned: () -> Void = {}
    /// Pictures drawn, and the seconds that the main thread spent on them, for CI.
    private(set) var drawn = (pictures: 0, seconds: 0.0)

    init(renderer: Renderer) {
        self.renderer = renderer
        super.init(frame: .zero, device: renderer.device)
        delegate = self
        colorPixelFormat = Renderer.pixelFormat
        autoResizeDrawable = false
        drawableSize = CGSize(width: Stills.size, height: Stills.size)
        isPaused = true
        enableSetNeedsDisplay = false
        #if os(iOS)
        isOpaque = false
        layer.isOpaque = false
        backgroundColor = .clear
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        #else
        layer?.isOpaque = false
        setAccessibilityElement(false)
        #endif
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("Never loaded from a nib") } // lint: allow required by UIKit, unavailable to call

    #if os(iOS)
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let screen = window?.windowScene?.screen { preferredFramesPerSecond = screen.maximumFramesPerSecond }
    }
    #else
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let screen = window?.screen { preferredFramesPerSecond = screen.maximumFramesPerSecond }
    }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    #endif

    func show(_ scene: ModelScene) {
        (drawing, camera) = renderer.portrait(of: scene)
        (turn, speed, back, isSeen, last) = (0, 0, nil, false, CACurrentMediaTime())
        run += 1
        isPaused = false
    }

    func clear() {
        isPaused = true
        run += 1
        drawing = Renderer.Drawing()
        targets = nil
        releaseDrawables()
    }

    /// Turns while it is held, and otherwise goes back the shorter way.
    var isHeld = false {
        didSet {
            guard isHeld != oldValue else { return }
            // The longest that a glide takes.
            back = isHeld ? nil : (glideStart(gap: .max), remainder(turn, 2 * .pi), speed)
        }
    }

    private func advance(by seconds: Float) {
        guard isSeen || !isHeld else { return }
        guard let way = back else {
            speed = min(speed + Self.pace / Self.start * seconds, Self.pace)
            turn += speed * seconds
            return
        }
        guard let glide = glideTick(glide: way.glide, by: UInt32(seconds * 1_000_000)) else {
            (turn, speed) = (0, 0)
            return
        }
        // At first where it was and as fast, and in the end exactly the still picture, at rest.
        let shares = glideShares(glide: glide)
        back?.glide = glide
        turn = way.turn * shares.offset + way.speed * shares.speed
        speed = way.turn * shares.offsetChange + way.speed * shares.speedChange
    }

    func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

    func draw(in view: MTKView) {
        // While the graphics are behind, asking for more would hold up the page.
        guard !isDrawing, !drawing.isEmpty else { return }
        let now = CACurrentMediaTime()
        guard let drawable = currentDrawable else { return }
        let size = drawable.texture.width
        if targets == nil { targets = Renderer.Targets(device: renderer.device, width: size, height: size) }
        guard let targets else { return }
        advance(by: Float(min(now - last, 0.05)))
        last = now
        var camera = camera
        camera.yaw += turn
        let (run, isBack) = (run, back != nil && turn == 0 && speed == 0)
        let commands = renderer.draw(
            drawing, camera: camera, palette: .light, scale: Renderer.portraitScale, targets: targets, into: drawable.texture, presenting: drawable,
            isOpaque: false, onFinish: { [weak self] _ in self?.finished(run, isBack: isBack) }
        )
        isDrawing = commands != nil
        drawn = (drawn.pictures + 1, drawn.seconds + CACurrentMediaTime() - now)
    }

    private func finished(_ run: Int, isBack: Bool) {
        isDrawing = false
        guard run == self.run else { return }
        if !isSeen {
            isSeen = true
            onSeen()
        }
        if isBack { onReturned() }
    }
}

/// The place of the surface in a tile or on the way to the viewer. It is there only while it draws this model.
struct SpinPicture: View {
    let piece: Piece.ID
    /// Something else has it otherwise.
    var isHere = true
    @Environment(AppModel.self) private var app

    var body: some View {
        if app.spinner.shown == piece, let surface = app.spinner.surface {
            Place(surface: surface, isHere: isHere)
                .opacity(app.spinner.isSeen ? 1 : 0)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .transition(.identity)
        }
    }

    #if os(iOS)
    private struct Place: UIViewRepresentable {
        let surface: SpinSurface
        let isHere: Bool

        func makeUIView(context: Context) -> Holder { Holder() }

        func updateUIView(_ holder: Holder, context: Context) {
            guard isHere, surface.superview !== holder else { return }
            holder.addSubview(surface)
            surface.frame = holder.bounds
        }
    }

    private final class Holder: UIView {
        override func layoutSubviews() {
            super.layoutSubviews()
            for view in subviews { view.frame = bounds }
        }
    }
    #else
    private struct Place: NSViewRepresentable {
        let surface: SpinSurface
        let isHere: Bool

        func makeNSView(context: Context) -> Holder { Holder() }

        func updateNSView(_ holder: Holder, context: Context) {
            guard isHere, surface.superview !== holder else { return }
            holder.addSubview(surface)
            surface.frame = holder.bounds
        }
    }

    private final class Holder: NSView {
        override func layout() {
            super.layout()
            for view in subviews { view.frame = bounds }
        }
    }
    #endif
}
