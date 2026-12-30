import Metal
import os
import QuartzCore
import RealityKit
import RevZeroCore
import simd
import UIKit

/// The camera's picture with the model in it, as often as the screen can show one.
///
/// The system's own view of a room draws at most 60 times a second, and the camera gives no more than that either. So
/// this draws the model over each camera picture with RealityKit's own renderer, from where the phone was when it was
/// taken. At the refresh between two of them it shows the finished picture again, moved to where the phone is by then
/// (`RoomShot.turned`). Model and room move as one picture, so neither swims against the other, and the refresh costs
/// one read for each point of the screen. `roomBeat`, proved in `core/proofs`, says which it is.
///
/// The main thread never waits for the screen. The system brings the picture to draw on along with the refresh, and
/// leaves refreshes out while it has none, as when a menu's glass over the room keeps it busy. Asking for one instead
/// can take up to a second, in which nothing else would move.
// CUSTOM: no system view shows a room at 120 pictures a second.
final class RoomScreen: UIView {
    /// The camera's newest picture, for the way the phone is held.
    var newest: () -> RoomShot? = { nil }
    /// Runs before the model is drawn, with the seconds since the last time.
    var onFrame: (TimeInterval) -> Void = { _ in }
    var moment: () -> RoomMoment = { RoomMoment() }
    var report: (RoomReport) -> Void = { _ in }
    /// The room's light on the model.
    var lighting: RealityRenderer.ImageBasedLight {
        get { renderer.lighting }
        set { renderer.lighting = newValue }
    }

    /// The camera picture that the model was last drawn on.
    private(set) var shot: RoomShot?
    private var earlier: RoomShot?
    /// The last three, whose textures may still be read: at most two pictures wait to be drawn.
    private var kept: [RoomShot] = []

    private let tools: Tools
    private let renderer: RealityRenderer
    private let eye = Entity()
    private let surface = CAMetalLayer()
    private var picture: (texture: any MTLTexture, plain: any MTLTexture, output: RealityRenderer.CameraOutput)?
    private var link: CAMetalDisplayLink?
    private var beat = roomBeatInitial()
    /// Fewer points for a hot phone or a large model, rather than fewer pictures.
    private var sharpness = RoomScreen.known {
        didSet { Self.known = sharpness.isPointless ? roomSharpnessInitial() : sharpness }
    }
    /// The next visit begins as the last one ended, so that nobody sees it settle each time.
    private static var known = roomSharpnessInitial()
    private var last: TimeInterval?
    /// Time that `onFrame` has not been told of.
    private var owed: TimeInterval = 0
    /// The renderer works on a queue of its own. These numbers put its work between ours.
    private var turn: UInt64 = 0
    private var began: [UInt64: CFTimeInterval] = [:]
    private var hasFailed = false

    /// Made once and kept, like those of RoomLight.
    private struct Tools {
        let device: any MTLDevice
        let queue: any MTLCommandQueue
        let camera: any MTLRenderPipelineState
        let turned: any MTLRenderPipelineState
        let hand: any MTLRenderPipelineState

        init?() {
            guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary()
            else { return nil }
            func pipeline(_ name: String, vertex: String = "room_frame", isOver: Bool = false) throws -> any MTLRenderPipelineState {
                let pipeline = MTLRenderPipelineDescriptor()
                pipeline.label = name
                pipeline.vertexFunction = library.makeFunction(name: vertex)
                pipeline.fragmentFunction = library.makeFunction(name: name)
                pipeline.colorAttachments[0].pixelFormat = isOver ? .bgra8Unorm_srgb : .bgra8Unorm
                if isOver, let color = pipeline.colorAttachments[0] {
                    color.isBlendingEnabled = true
                    (color.sourceRGBBlendFactor, color.sourceAlphaBlendFactor) = (.one, .one)
                    (color.destinationRGBBlendFactor, color.destinationAlphaBlendFactor) = (.oneMinusSourceAlpha, .oneMinusSourceAlpha)
                }
                return try device.makeRenderPipelineState(descriptor: pipeline)
            }
            do {
                camera = try pipeline("room_camera")
                turned = try pipeline("room_turned")
                hand = try pipeline("hand_fragment", vertex: "hand_vertex", isOver: true)
            } catch {
                return nil
            }
            self.device = device
            self.queue = queue
        }
    }

    private static let tools = Tools()
    private let event: any MTLEvent

    init?(showing content: Entity) {
        guard let tools = Self.tools, let event = tools.device.makeEvent(), let renderer = try? RealityRenderer() else { return nil }
        self.tools = tools
        self.event = event
        self.renderer = renderer
        super.init(frame: .zero)
        renderer.cameraSettings.colorBackground = .outputTexture()
        renderer.cameraSettings.antialiasing = .multisample4X
        renderer.entities.append(content)
        renderer.entities.append(eye)
        renderer.activeCamera = eye
        surface.device = tools.device
        surface.pixelFormat = .bgra8Unorm
        surface.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        surface.isOpaque = true
        layer.addSublayer(surface)
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("Never loaded from a nib") } // lint: allow required by UIKit, unavailable to call

    // MARK: - Life cycle

    /// Asks the screen for all it can give. It gives less when the phone is hot or saves power.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        link?.invalidate()
        link = nil
        last = nil
        begin()
    }

    /// There is nothing to draw on before it has a size.
    private func begin() {
        guard link == nil, let screen = window?.windowScene?.screen, surface.drawableSize.width >= 1, surface.drawableSize.height >= 1 else { return }
        let most = Float(screen.maximumFramesPerSecond)
        let link = CAMetalDisplayLink(metalLayer: surface)
        link.delegate = self
        link.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, most), maximum: most, preferred: most)
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    func stop() {
        link?.invalidate()
        link = nil
        renderer.entities.removeAll()
        renderer.activeCamera = nil
        shot = nil
        earlier = nil
        kept = []
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        surface.frame = bounds
        surface.contentsScale = window?.windowScene?.screen.scale ?? 1
        surface.drawableSize = CGSize(width: (bounds.width * surface.contentsScale).rounded(), height: (bounds.height * surface.contentsScale).rounded())
        CATransaction.commit()
        begin()
    }

    // MARK: - Drawing

    private func refresh(at time: TimeInterval, on drawable: any CAMetalDrawable) {
        owed += last.map { time - $0 } ?? 0
        last = time
        let next = newest(), moment = self.moment()
        let isNew = next.map { $0.time != shot?.time } ?? false
        let isLost = !moment.isCarried && !canTurn(for: moment), isFull = beat.waiting >= roomWaiting()
        let step = roomBeat(state: beat, refresh: RoomRefresh(
            at: UInt64(max(time, 0) * 1_000_000), isNew: isNew, isMoving: moment.isMoving, isCarried: moment.isCarried || isLost
        ))
        beat = step.next
        report(.refreshed(step.picture != .keep ? .shown : isFull ? .full : isLost ? .lost : moment.isCarried ? .carried : .same))
        switch step.picture {
        case .keep:
            // Whoever waits for a camera that gives nothing still has to be told that time passes.
            guard owed > 0.25 else { return }
            onFrame(owed)
            owed = 0
        case .draw(let ahead):
            if isNew, let next {
                earlier = shot
                shot = next
                kept = kept.suffix(2) + [next]
            }
            onFrame(owed)
            draw(after: owed)
            owed = 0
            show(ahead: ahead, wasDrawn: true, on: drawable)
        case .turn(let ahead):
            // Nothing moves, so whoever moves the model has nothing to do. The time is told with the next camera picture.
            show(ahead: ahead, wasDrawn: false, on: drawable)
        }
    }

    /// The camera's picture, and the model over it.
    private func draw(after time: TimeInterval) {
        turn += 2
        guard let shot, let picture = target() else { return }
        let reach = shot.reach(aspect: aspect)
        eye.transform = Transform(matrix: shot.camera * shot.hold)
        eye.components.set(PerspectiveCameraComponent(near: 0.01, far: 100, fieldOfViewInDegrees: 2 * atan(reach.y) * 180 / .pi, fieldOfViewOrientation: .vertical))
        guard let commands = tools.queue.makeCommandBuffer() else { return }
        commands.label = "camera"
        fill(picture.plain, in: commands, with: tools.camera, reading: [shot.luma, shot.chroma], map: shot.map(reach: reach))
        commands.encodeSignalEvent(event, value: turn - 1)
        let turn = self.turn
        commands.addCompletedHandler { @Sendable [weak self] done in
            let (start, end) = (done.gpuStartTime, done.gpuEndTime)
            Task { @MainActor in
                self?.began[turn] = start
                if start > 0, end > start { self?.report(.filled(milliseconds: (end - start) * 1_000)) }
            }
        }
        commands.commit()
        let began = CACurrentMediaTime()
        defer { report(.handed(milliseconds: (CACurrentMediaTime() - began) * 1_000)) }
        do {
            try renderer.updateAndRender(
                deltaTime: time, cameraOutput: picture.output,
                actionsBeforeRender: [.wait(for: event, value: turn - 1)], actionsAfterRender: [.signal(event, value: turn)]
            )
        } catch {
            // The camera's picture is shown without the model, rather than nothing.
            if !hasFailed { Logger(subsystem: "com.taucad.revzero", category: "room").error("Not drawn: \(error, privacy: .public)") }
            hasFailed = true
            let commands = tools.queue.makeCommandBuffer()
            commands?.encodeSignalEvent(event, value: turn)
            commands?.commit()
        }
    }

    /// Bring the finished picture to the screen, as the phone sees it so many microseconds later.
    private func show(ahead: UInt32, wasDrawn: Bool, on drawable: any CAMetalDrawable) {
        guard let picture, let shot, let commands = tools.queue.makeCommandBuffer() else {
            beat = roomBeatFinished(state: beat)
            return
        }
        commands.label = "show"
        let turn = self.turn
        commands.encodeWaitForEvent(event, value: turn)
        if wasDrawn, let mark = moment().hand { draw(mark, on: picture.texture, in: commands) }
        let map = ahead > 0 ? turned(after: Float(ahead) / 1_000_000, of: shot, for: moment()) : nil
        fill(drawable.texture, in: commands, with: tools.turned, reading: [picture.plain], map: map ?? matrix_identity_float3x3)
        let rate = self.rate
        drawable.whenShown { [weak self] in self?.report(.shown(at: $0, rate: rate)) }
        commands.present(drawable)
        commands.addCompletedHandler { @Sendable [weak self] done in
            let (start, end) = (done.gpuStartTime, done.gpuEndTime)
            Task { @MainActor in self?.finish(turn, from: start, to: end, wasDrawn: wasDrawn) }
        }
        commands.commit()
    }

    /// The ring and the line of what is in a hand, over the model and in the same picture, so that they stay on it.
    private func draw(_ mark: HandUniforms, on target: any MTLTexture, in commands: any MTLCommandBuffer) {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .load
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        // Over a camera's picture all controls are dark.
        var mark = mark.scaled(by: Float(target.width) / Float(max(bounds.width, 1)), viewport: [Float(target.width), Float(target.height)], palette: .dark)
        encoder.setRenderPipelineState(tools.hand)
        encoder.setVertexBytes(&mark, length: MemoryLayout<HandUniforms>.stride, index: 0)
        encoder.setFragmentBytes(&mark, length: MemoryLayout<HandUniforms>.stride, index: 0)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        encoder.endEncoding()
    }

    private func finish(_ turn: UInt64, from start: CFTimeInterval, to end: CFTimeInterval, wasDrawn: Bool) {
        beat = roomBeatFinished(state: beat)
        let first = wasDrawn ? began[turn] : start
        began = began.filter { $0.key > turn }
        // 0 when the graphics processor was taken away, as when the app goes to the background.
        guard let first, first > 0, end > first else { return }
        report(wasDrawn ? .drawn(milliseconds: (end - first) * 1_000, side: Int(roomSide(state: sharpness))) : .turned(milliseconds: (end - first) * 1_000))
        if wasDrawn, settles { sharpness = roomSharpness(state: sharpness, time: UInt32(min(end - first, 1) * 1_000_000), refresh: UInt32(1_000_000 / rate)) }
    }

    /// Pictures a second that the screen can show.
    private var rate: Int { max(window?.windowScene?.screen.maximumFramesPerSecond ?? 60, 1) }

    /// A Mac draws the simulator's room at its own pace, and CI compares its pictures point by point.
    private var settles: Bool {
        #if DEBUG && targetEnvironment(simulator)
        ["room-camera", "room-dim"].contains(Demo.view)
        #else
        true
        #endif
    }

    private func fill(
        _ target: any MTLTexture, in commands: any MTLCommandBuffer, with pipeline: any MTLRenderPipelineState,
        reading textures: [any MTLTexture], map: simd_float3x3
    ) {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        var map = map
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBytes(&map, length: MemoryLayout<simd_float3x3>.stride, index: 0)
        for (index, texture) in textures.enumerated() { encoder.setFragmentTexture(texture, index: index) }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
    }

    private func target() -> (texture: any MTLTexture, plain: any MTLTexture, output: RealityRenderer.CameraOutput)? {
        let side = Int(roomSide(state: sharpness))
        let (width, height) = (Int(surface.drawableSize.width) * side / 100, Int(surface.drawableSize.height) * side / 100)
        if let picture, picture.texture.width == width, picture.texture.height == height { return picture }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm_srgb, width: width, height: height, mipmapped: false)
        descriptor.usage = [.renderTarget, .shaderRead, .pixelFormatView]
        descriptor.storageMode = .private
        // The camera's colours are written as they are, and RealityKit reckons with light.
        guard let texture = tools.device.makeTexture(descriptor: descriptor), let plain = texture.makeTextureView(pixelFormat: .bgra8Unorm),
              let output = try? RealityRenderer.CameraOutput(.singleProjection(colorTexture: texture)) else { return nil }
        picture = (texture, plain, output)
        return picture
    }

    // MARK: - Between two camera pictures

    /// The phone's way is known, and the next picture will not be far from this one.
    private func canTurn(for moment: RoomMoment) -> Bool {
        guard let shot else { return false }
        return turned(after: Float(roomAhead()) / 1_000_000, of: shot, for: moment) != nil
    }

    private func turned(after seconds: Float, of shot: RoomShot, for moment: RoomMoment) -> simd_float3x3? {
        guard let earlier, shot.isKnown, earlier.isKnown, (0.005...0.05).contains(shot.time - earlier.time) else { return nil }
        let away = -((shot.camera * shot.hold).inverse * SIMD4(moment.middle, 1)).z
        // Out of sight, only the room is seen, and most of a room is about that far.
        let distance = away > 0.1 ? min(away, 5) : 2
        let map = shot.turned(to: shot.camera(after: seconds, since: earlier), distance: distance, reach: shot.reach(aspect: aspect))
        // A leap is ARKit finding its place again, and is not the phone's movement.
        let isNear = [SIMD2<Float>(0, 0), [1, 0], [0, 1], [1, 1]].allSatisfy { corner in
            let place = map * SIMD3(corner, 1)
            return place.z > 0 && simd_length(SIMD2(place.x, place.y) / place.z - corner) < 0.05
        }
        return isNear ? map : nil
    }

    // MARK: - Looking

    private var aspect: Float { Float(max(bounds.width, 1) / max(bounds.height, 1)) }

    func ray(at place: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? {
        guard let shot, !bounds.isEmpty else { return nil }
        let reach = shot.reach(aspect: aspect), eye = shot.camera * shot.hold
        let across = (2 * Float(place.x / bounds.width) - 1) * reach.x, upward = (1 - 2 * Float(place.y / bounds.height)) * reach.y
        let ahead = eye * SIMD4(across, upward, -1, 0)
        return ([eye.columns.3.x, eye.columns.3.y, eye.columns.3.z], simd_normalize(SIMD3(ahead.x, ahead.y, ahead.z)))
    }

    func project(_ point: SIMD3<Float>) -> CGPoint? {
        guard let shot else { return nil }
        let seen = (shot.camera * shot.hold).inverse * SIMD4(point, 1), reach = shot.reach(aspect: aspect)
        guard seen.z < 0 else { return nil }
        let place = SIMD2(seen.x, seen.y) / -seen.z / reach
        return CGPoint(x: CGFloat(place.x + 1) / 2 * bounds.width, y: CGFloat(1 - place.y) / 2 * bounds.height)
    }

    /// The last drawn picture.
    func image() async -> UIImage? {
        guard let picture, let commands = tools.queue.makeCommandBuffer(), let blit = commands.makeBlitCommandEncoder() else { return nil }
        let (width, height) = (picture.plain.width, picture.plain.height)
        guard let buffer = tools.device.makeBuffer(length: width * height * 4, options: .storageModeShared) else { return nil }
        blit.copy(
            from: picture.plain, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
            sourceSize: MTLSize(width: width, height: height, depth: 1),
            to: buffer, destinationOffset: 0, destinationBytesPerRow: width * 4, destinationBytesPerImage: width * height * 4
        )
        blit.endEncoding()
        await withCheckedContinuation { answer in
            commands.addCompletedHandler { @Sendable _ in answer.resume() }
            commands.commit()
        }
        let bytes = Data(bytes: buffer.contents(), count: buffer.length)
        guard let provider = CGDataProvider(data: bytes as CFData), let space = CGColorSpace(name: CGColorSpace.sRGB), let image = CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
        ) else { return nil }
        return UIImage(cgImage: image, scale: CGFloat(width) / max(bounds.width, 1), orientation: .up)
    }
}

extension RoomScreen: CAMetalDisplayLinkDelegate {
    func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) {
        let began = CACurrentMediaTime()
        refresh(at: update.targetPresentationTimestamp, on: update.drawable)
        report(.worked(milliseconds: (CACurrentMediaTime() - began) * 1_000))
    }
}
