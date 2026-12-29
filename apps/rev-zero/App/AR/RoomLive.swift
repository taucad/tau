import CoreVideo
import Metal
import RealityKit
import simd
import UIKit

#if !targetEnvironment(simulator)
import ARKit

extension RoomCamera {
    /// `nil` when the graphics processor is not to be had.
    static func make(showing content: Entity, onFrame: @escaping (RoomCamera, TimeInterval) -> Void) -> RoomCamera? {
        LiveStage(showing: content).map { RoomCamera(on: $0, onFrame: onFrame) }
    }
}

/// The room drawn by `RoomScreen`, from ARKit's pictures and with ARKit's light.
final class LiveStage: RoomStage {
    let session = ARSession()
    private let screen: RoomScreen
    private let around: RoomAround
    private let cache: CVMetalTextureCache
    private var sinceLight: TimeInterval = 0

    init?(showing content: Entity) {
        guard let screen = RoomScreen(showing: content), let around = RoomAround(), let device = MTLCreateSystemDefaultDevice() else { return nil }
        var cache: CVMetalTextureCache?
        CVMetalTextureCacheCreate(nil, nil, device, nil, &cache)
        guard let cache else { return nil }
        self.screen = screen
        self.around = around
        self.cache = cache
    }

    var view: UIView { screen }
    var brightness: Double {
        get { around.brightness }
        set { around.brightness = newValue }
    }

    func start(onFrame: @escaping (TimeInterval) -> Void, moment: @escaping () -> RoomMoment, report: @escaping (RoomReport) -> Void) {
        screen.newest = { [weak self] in self?.shot() }
        screen.moment = moment
        screen.report = report
        screen.onFrame = { [weak self] time in
            self?.light(after: time)
            onFrame(time)
        }
        around.begin(on: screen)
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
        around.advance(by: time)
        sinceLight += time
        guard sinceLight >= 1 else { return }
        sinceLight = 0
        let probes = session.currentFrame?.anchors.compactMap { $0 as? AREnvironmentProbeAnchor } ?? []
        // The nearest to the model, not to the phone: walking round a model must not change its light.
        let here = SIMD4(screen.moment().middle, 1)
        func distance(_ probe: AREnvironmentProbeAnchor) -> Float { simd_distance(probe.transform.columns.3, here) }
        guard let seen = probes.filter({ $0.environmentTexture != nil }).min(by: { distance($0) < distance($1) })?.environmentTexture else { return }
        around.look(at: seen)
    }
}
#else
extension RoomCamera {
    static func make(showing content: Entity, onFrame: @escaping (RoomCamera, TimeInterval) -> Void) -> RoomCamera? {
        let camera = RoomCamera(showing: content, onFrame: onFrame)
        guard let screen = RoomScreen(showing: camera.content), let around = RoomAround(), let still = StillCamera() else { return nil }
        screen.newest = { still.shot() }
        screen.moment = { [weak camera] in camera?.moment() ?? RoomMoment() }
        screen.report = { [weak camera] in camera?.onReport?($0) }
        #if DEBUG
        let dim = Demo.view == "room-dim" ? StillCamera.dimRoom() : nil
        #else
        let dim: (any MTLTexture)? = nil
        #endif
        screen.onFrame = { [weak camera, weak around] time in
            guard let camera else { return }
            if let dim { around?.look(at: dim) }
            around?.advance(by: time)
            camera.onFrame(camera, time)
        }
        around.begin(on: screen)
        camera.screen = screen
        camera.around = around
        return camera
    }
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

    /// All round, a room that is almost dark but for one small lamp, as ARKit's picture of an evening is.
    static func dimRoom() -> (any MTLTexture)? {
        let side = 64
        let descriptor = MTLTextureDescriptor.textureCubeDescriptor(pixelFormat: .rgba16Float, size: side, mipmapped: false)
        guard let room = MTLCreateSystemDefaultDevice()?.makeTexture(descriptor: descriptor) else { return nil }
        for face in 0..<6 {
            var texels = [SIMD4<Float16>](repeating: [0.03, 0.03, 0.03, 1], count: side * side)
            // On the side that faces up.
            if face == 2 { for row in 40..<44 { for column in 40..<44 { texels[row * side + column] = [50, 50, 50, 1] } } }
            room.replace(
                region: MTLRegionMake2D(0, 0, side, side), mipmapLevel: 0, slice: face, withBytes: texels, bytesPerRow: side * 8, bytesPerImage: side * side * 8
            )
        }
        return room
    }

    func shot() -> RoomShot {
        let eye = Entity()
        eye.look(at: RoomCamera.forward, from: .zero, relativeTo: nil)
        // As tall as the simulator's own room is seen, on a picture that is wider than the screen.
        let size = SIMD2<Float>(8, 6), focal = size.y / 2 / tan(RoomCamera.angle / 2)
        // A new one eight times a second, so that a slow Mac too has refreshes between two of them. Their own times are as
        // close as a camera's.
        let time = ((CACurrentMediaTime() - began) * 8).rounded(.down) / 25
        return RoomShot(time: time, camera: eye.transform.matrix, focal: [focal, focal], centre: size / 2, size: size, luma: luma, chroma: chroma)
    }
}
#endif
