import CoreVideo
import Metal
import RealityKit
import simd
import UIKit

#if !targetEnvironment(simulator)
import ARKit

extension RoomCamera {
    /// `isFast` draws the room with `RoomScreen`. Where that cannot be had, it is the system's view.
    static func make(showing content: AnchorEntity, isFast: Bool, onFrame: @escaping (RoomCamera, TimeInterval) -> Void) -> RoomCamera {
        if isFast, let stage = LiveStage(showing: content) { return RoomCamera(on: stage, onFrame: onFrame) }
        return RoomCamera(on: SystemStage(showing: content), onFrame: onFrame)
    }

    var isFast: Bool { stage is LiveStage }
}

/// The room drawn by `RoomScreen`, from ARKit's pictures and with ARKit's light.
final class LiveStage: RoomStage {
    let session = ARSession()
    private let screen: RoomScreen
    private let around: RoomAround
    private let cache: CVMetalTextureCache
    private var sinceLight: TimeInterval = 0

    init?(showing content: AnchorEntity) {
        // Its place is the room's own origin. Without an anchor nothing has to be found first.
        content.components.remove(AnchoringComponent.self)
        guard let screen = RoomScreen(showing: content), let around = RoomAround(), let device = MTLCreateSystemDefaultDevice() else {
            content.components.set(AnchoringComponent(.world(transform: matrix_identity_float4x4)))
            return nil
        }
        var cache: CVMetalTextureCache?
        CVMetalTextureCacheCreate(nil, nil, device, nil, &cache)
        guard let cache else {
            content.components.set(AnchoringComponent(.world(transform: matrix_identity_float4x4)))
            return nil
        }
        self.screen = screen
        self.around = around
        self.cache = cache
    }

    var view: UIView { screen }
    var exposure: Float {
        get { screen.lighting.intensityExponent }
        set { screen.lighting.intensityExponent = newValue }
    }

    func start(onFrame: @escaping (TimeInterval) -> Void, moment: @escaping () -> RoomMoment, report: @escaping (RoomReport) -> Void) {
        screen.newest = { [weak self] in self?.shot() }
        screen.moment = moment
        screen.report = report
        screen.onFrame = { [weak self] time in
            self?.light(after: time)
            onFrame(time)
        }
        around.onLight = { [weak self] in self?.screen.lighting.resource = $0 }
        around.beginPlain()
    }

    func stop() {
        screen.stop()
        around.stop()
    }

    func ray(at place: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? { screen.ray(at: place) }
    func project(_ point: SIMD3<Float>) -> CGPoint? { screen.project(point) }

    func raycast(from place: CGPoint, allowing target: ARRaycastQuery.Target, alignment: ARRaycastQuery.TargetAlignment) -> [ARRaycastResult] {
        guard let ray = ray(at: place) else { return [] }
        return session.raycast(ARRaycastQuery(origin: ray.origin, direction: ray.direction, allowing: target, alignment: alignment))
    }

    func picture() async -> UIImage? { await screen.image() }

    // MARK: - The camera

    /// The newest picture, or the one there was if it is still the newest.
    private func shot() -> RoomShot? {
        guard let frame = session.currentFrame else { return nil }
        if let shot = screen.shot, shot.time == frame.timestamp { return shot }
        let camera = frame.camera, pixels = frame.capturedImage
        guard CVPixelBufferGetPlaneCount(pixels) == 2, let luma = texture(of: pixels, plane: 0, as: .r8Unorm),
              let chroma = texture(of: pixels, plane: 1, as: .rg8Unorm),
              let lumaTexture = CVMetalTextureGetTexture(luma), let chromaTexture = CVMetalTextureGetTexture(chroma) else { return nil }
        let isKnown = if case .normal = camera.trackingState { true } else { false }
        let (right, up) = hold
        return RoomShot(
            time: frame.timestamp, camera: camera.transform,
            focal: [camera.intrinsics.columns.0.x, camera.intrinsics.columns.1.y],
            centre: [camera.intrinsics.columns.2.x, camera.intrinsics.columns.2.y],
            size: [Float(camera.imageResolution.width), Float(camera.imageResolution.height)],
            right: right, up: up, isKnown: isKnown, luma: lumaTexture, chroma: chromaTexture, source: [luma, chroma]
        )
    }

    /// The camera's X runs along the phone, from its top to its bottom.
    private var hold: (right: SIMD2<Float>, up: SIMD2<Float>) {
        switch screen.window?.windowScene?.effectiveGeometry.interfaceOrientation {
        case .landscapeRight: ([1, 0], [0, 1])
        case .landscapeLeft: ([-1, 0], [0, -1])
        case .portraitUpsideDown: ([0, -1], [1, 0])
        default: ([0, 1], [-1, 0])
        }
    }

    private func texture(of pixels: CVPixelBuffer, plane: Int, as format: MTLPixelFormat) -> CVMetalTexture? {
        var texture: CVMetalTexture?
        CVMetalTextureCacheCreateTextureFromImage(
            nil, cache, pixels, nil, format, CVPixelBufferGetWidthOfPlane(pixels, plane), CVPixelBufferGetHeightOfPlane(pixels, plane), plane, &texture
        )
        return texture
    }

    // MARK: - Light

    private func light(after time: TimeInterval) {
        sinceLight += time
        guard sinceLight >= 1 else { return }
        sinceLight = 0
        let probes = session.currentFrame?.anchors.compactMap { $0 as? AREnvironmentProbeAnchor } ?? []
        // The one that sees the whole room, or the nearest: the model is close to the phone.
        guard let here = screen.shot?.camera.columns.3 else { return }
        func distance(_ probe: AREnvironmentProbeAnchor) -> Float { simd_distance(probe.transform.columns.3, here) }
        guard let seen = probes.filter({ $0.environmentTexture != nil }).min(by: { distance($0) < distance($1) })?.environmentTexture else { return }
        around.look(at: seen)
    }
}
#else
extension RoomCamera {
    static func make(showing content: AnchorEntity, isFast: Bool, onFrame: @escaping (RoomCamera, TimeInterval) -> Void) -> RoomCamera {
        let camera = RoomCamera(showing: content, onFrame: onFrame)
        guard isFast, let screen = RoomScreen(showing: camera.content), let around = RoomAround(), let still = StillCamera() else { return camera }
        content.components.remove(AnchoringComponent.self)
        screen.newest = { still.shot() }
        screen.moment = { [weak camera] in camera?.moment() ?? RoomMoment() }
        screen.report = { [weak camera] in camera?.onReport?($0) }
        screen.onFrame = { [weak camera] time in
            guard let camera else { return }
            camera.onFrame(camera, time)
        }
        around.onLight = { [weak screen] in screen?.lighting.resource = $0 }
        around.beginPlain()
        camera.screen = screen
        camera.around = around
        // TEMPORARY
        let ball = ModelEntity(mesh: .generateSphere(radius: 0.045), materials: [SimpleMaterial(color: .white, roughness: 0, isMetallic: true)])
        ball.position = [0, -0.3, -0.33]
        camera.content.addChild(ball)
        return camera
    }

    var isFast: Bool { screen != nil }
}

/// A camera whose picture is known point by point: eight by six fields in the four greys and colours of `fields`. It
/// looks where the simulator's room is looked at from.
final class StillCamera {
    /// Brightness, then the two parts of the colour.
    static let fields: [SIMD3<UInt8>] = [[60, 128, 128], [128, 128, 128], [200, 128, 128], [128, 100, 170]]
    private let luma: any MTLTexture
    private let chroma: any MTLTexture
    private let began = CACurrentMediaTime()

    init?() {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r8Unorm, width: 8, height: 6, mipmapped: false)
        guard let device = MTLCreateSystemDefaultDevice(), let luma = device.makeTexture(descriptor: descriptor) else { return nil }
        descriptor.pixelFormat = .rg8Unorm
        guard let chroma = device.makeTexture(descriptor: descriptor) else { return nil }
        let all = (0..<48).map { Self.fields[($0 % 8 + $0 / 8) % 4] }
        luma.replace(region: MTLRegionMake2D(0, 0, 8, 6), mipmapLevel: 0, withBytes: all.map(\.x), bytesPerRow: 8)
        chroma.replace(region: MTLRegionMake2D(0, 0, 8, 6), mipmapLevel: 0, withBytes: all.flatMap { [$0.y, $0.z] }, bytesPerRow: 16)
        self.luma = luma
        self.chroma = chroma
    }

    func shot() -> RoomShot {
        let eye = Entity()
        eye.look(at: RoomCamera.forward, from: .zero, relativeTo: nil)
        // As tall as the simulator's own room is seen, on a picture that is wider than the screen.
        let size = SIMD2<Float>(8, 6), focal = size.y / 2 / tan(RoomCamera.angle / 2)
        // Fewer than a phone's, so that a slow Mac too has refreshes between two of them.
        let time = ((CACurrentMediaTime() - began) * 25).rounded(.down) / 25
        return RoomShot(time: time, camera: eye.transform.matrix, focal: [focal, focal], centre: size / 2, size: size, luma: luma, chroma: chroma)
    }
}
#endif
