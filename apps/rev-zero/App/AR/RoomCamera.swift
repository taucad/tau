import Combine
import RealityKit
import SwiftUI

/// Where the camera is and what it can see, in metres.
struct Sight {
    var origin: SIMD3<Float>
    var forward: SIMD3<Float>
    var up: SIMD3<Float>
    /// The sine of the angle from the middle of the picture to its nearest edge.
    var reach: Float
    /// The tangent of the angle from the middle of the picture to its top.
    var rise: Float

    var right: SIMD3<Float> { simd_cross(forward, up) }
}

/// A level place in the room.
struct Surface {
    var point: SIMD3<Float>
    /// A plane ARKit has found, not a patch it guesses.
    var isWhole: Bool
}

/// How well the phone knows where it is.
enum Sense {
    case starting, good
    case hurried, blank
    /// It has lost its place, as after a call, and looks for it.
    case lost
}

/// What the model does just now. It says how the room is drawn between two pictures of the camera.
struct RoomMoment {
    /// By itself or by a hand.
    var isMoving = false
    /// It goes along with the phone.
    var isCarried = false
    /// The middle of the model, in the room.
    var middle = SIMD3<Float>.zero
}

/// What `RoomScreen` counts. ARView says none of it.
enum RoomReport {
    /// A picture reached the screen, on one that shows `rate` a second.
    case shown(at: Double, rate: Int)
    /// Work of the graphics processor on one picture, from its beginning to its end.
    case drawn(milliseconds: Double)
    case turned(milliseconds: Double)
}

#if !targetEnvironment(simulator)
import ARKit
import AVFoundation

/// The camera picture and what ARKit finds in it.
///
/// RealityView finds only whole planes, which a plain white desk may never give, and does not say where the camera
/// is. ARKit's session does both, and a `RoomStage` puts it on the screen. CI checks this file for a phone by itself,
/// because the simulator has no camera.
@Observable
final class RoomCamera {
    /// Seconds have passed and the camera has given no picture.
    private(set) var isBlind = false
    /// The camera gives a picture.
    @ObservationIgnored private(set) var isSeeing = false
    /// Points covered at the bottom, so that "the middle" is the middle of what is left.
    @ObservationIgnored var bottomInset: CGFloat = 0
    private(set) var sense = Sense.starting

    /// Counted by `RoomScreen` alone.
    @ObservationIgnored var onReport: ((RoomReport) -> Void)?
    /// What the model does, for `RoomScreen`.
    @ObservationIgnored var moment: () -> RoomMoment = { RoomMoment() }

    @ObservationIgnored let stage: any RoomStage
    @ObservationIgnored private let watcher = SessionWatcher()
    @ObservationIgnored private var wait: TimeInterval = 0
    /// Holds the model's place in the room.
    @ObservationIgnored private var held: ARAnchor?
    @ObservationIgnored private var onMove: ((simd_float4x4) -> Void)?

    /// A Mac runs the iPad app and has no room to show.
    static var isSupported: Bool { ARWorldTrackingConfiguration.isSupported }
    static func isAllowed() async -> Bool { await AVCaptureDevice.requestAccess(for: .video) }

    /// `onFrame` runs before every picture is drawn, with the seconds since the last.
    init(on stage: any RoomStage, onFrame: @escaping (RoomCamera, TimeInterval) -> Void) {
        self.stage = stage
        watcher.onSense = { [weak self] sense in
            guard let self, self.sense != sense else { return }
            self.sense = sense
        }
        watcher.onAnchors = { [weak self] anchors in
            guard let self, let held, let anchor = anchors.first(where: { $0.identifier == held.identifier }) else { return }
            onMove?(anchor.transform)
        }
        stage.session.delegate = watcher
        stage.start(
            onFrame: { [weak self] time in
                guard let self else { return }
                watch(for: time)
                onFrame(self, time)
            },
            moment: { [weak self] in self?.moment() ?? RoomMoment() },
            report: { [weak self] in self?.onReport?($0) }
        )
        run(looksHard: true, options: [])
    }

    private func run(looksHard: Bool, options: ARSession.RunOptions) {
        let configuration = ARWorldTrackingConfiguration()
        configuration.planeDetection = .horizontal
        configuration.environmentTexturing = .automatic
        // The depth sensor finds surfaces with nothing on them, such as a white desk.
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) {
            if looksHard { configuration.sceneReconstruction = .mesh }
        }
        stage.session.run(configuration, options: options)
    }

    /// Look for a surface. What ARKit knows of the room is kept, because starting over is when it is least steady;
    /// only a phone that has lost its place begins again.
    func search() {
        unpin()
        let isLost = sense == .lost || isBlind
        run(looksHard: true, options: isLost ? [.resetTracking, .removeExistingAnchors] : [])
    }

    /// The model stands. Measuring the whole room on and on would only heat the phone and slow the picture. Planes are
    /// still followed.
    func rest() {
        guard ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) else { return }
        run(looksHard: false, options: [])
    }

    func stop() {
        onMove = nil
        stage.session.delegate = nil
        stage.session.pause()
        stage.stop()
    }

    private func watch(for time: TimeInterval) {
        isSeeing = stage.session.currentFrame != nil
        wait = isSeeing ? 0 : wait + time
        if isBlind != (wait > 5) { isBlind = wait > 5 }
    }

    // MARK: - Holding a place

    /// ARKit corrects where it thinks things are as it learns the room, and tells only its anchors.
    func pin(at point: SIMD3<Float>, onMove: @escaping (simd_float4x4) -> Void) {
        unpin()
        var place = matrix_identity_float4x4
        place.columns.3 = SIMD4(point, 1)
        let anchor = ARAnchor(name: "model", transform: place)
        held = anchor
        self.onMove = onMove
        stage.session.add(anchor: anchor)
    }

    private func unpin() {
        if let held { stage.session.remove(anchor: held) }
        held = nil
        onMove = nil
    }

    // MARK: - Looking

    var middle: CGPoint { CGPoint(x: stage.view.bounds.midX, y: (stage.view.bounds.height - bottomInset) / 2) }

    func ray(at place: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? {
        stage.ray(at: place)
    }

    /// Where on the picture a point in the room is.
    func place(of point: SIMD3<Float>) -> CGPoint? {
        // A point behind the camera has a place on the picture too.
        guard let sight, simd_dot(point - sight.origin, sight.forward) > 0 else { return nil }
        return stage.project(point)
    }

    var sight: Sight? {
        // Rays through the picture hold however the phone is turned.
        let centre = CGPoint(x: stage.view.bounds.midX, y: stage.view.bounds.midY)
        guard !stage.view.bounds.isEmpty,
              let ahead = stage.ray(at: centre),
              let side = stage.ray(at: CGPoint(x: 0, y: centre.y)),
              let top = stage.ray(at: CGPoint(x: centre.x, y: 0)) else { return nil }
        let forward = simd_normalize(ahead.direction)
        let edge = simd_normalize(side.direction), above = simd_normalize(top.direction)
        let up = above - forward * simd_dot(above, forward)
        guard simd_length(up) > 0.001 else { return nil }
        return Sight(
            origin: ahead.origin,
            forward: forward,
            up: simd_normalize(up),
            reach: min(simd_length(simd_cross(forward, edge)), simd_length(simd_cross(forward, above))),
            rise: simd_length(simd_cross(forward, above)) / max(simd_dot(forward, above), 0.01)
        )
    }

    /// The level surface behind a point of the picture.
    func surface(at place: CGPoint) -> Surface? {
        guard stage.view.bounds.contains(place) else { return nil }
        if let plane = stage.raycast(from: place, allowing: .existingPlaneGeometry, alignment: .horizontal).first {
            return Surface(point: plane.worldTransform.columns.3.xyz, isWhole: true)
        }
        // Not yet a whole plane: a patch of the depth sensor's mesh, or a few points that lie level.
        let isMeshed = ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
        let patches = stage.raycast(from: place, allowing: .estimatedPlane, alignment: isMeshed ? .any : .horizontal)
        return patches.first.flatMap {
            $0.worldTransform.columns.1.y > 0.9 ? Surface(point: $0.worldTransform.columns.3.xyz, isWhole: false) : nil
        }
    }

    /// The height of the plane that a point stands on or hovers a little above, wherever the camera looks.
    func floor(under point: SIMD3<Float>) -> Float? {
        let query = ARRaycastQuery(
            origin: point + [0, 0.15, 0], direction: [0, -1, 0], allowing: .existingPlaneGeometry, alignment: .horizontal
        )
        return stage.session.raycast(query).first?.worldTransform.columns.3.y
    }

    // MARK: - Light

    /// ARKit's picture of everything around a point, pieced together from what the camera has seen.
    func surroundings(of point: SIMD3<Float>) -> (any MTLTexture)? {
        let probes = stage.session.currentFrame?.anchors.compactMap { $0 as? AREnvironmentProbeAnchor } ?? []
        func distance(_ probe: AREnvironmentProbeAnchor) -> Float { simd_distance(probe.transform.columns.3.xyz, point) }
        return probes.filter { $0.environmentTexture != nil }.min { distance($0) < distance($1) }?.environmentTexture
    }

    /// Light the model more than that picture does, in powers of two.
    func brighten(by exposure: Float) {
        guard abs(stage.exposure - exposure) > 0.01 else { return }
        stage.exposure = exposure
    }

    /// What the person sees, with the model in it.
    func picture() async -> UIImage? { await stage.picture() }
}

/// What puts the camera's picture on the screen, with the model in it.
protocol RoomStage: AnyObject {
    var view: UIView { get }
    var session: ARSession { get }
    /// How much brighter than its surroundings the model is lit, in powers of two.
    var exposure: Float { get set }
    /// `onFrame` runs before every picture is drawn, with the seconds since the last.
    func start(onFrame: @escaping (TimeInterval) -> Void, moment: @escaping () -> RoomMoment, report: @escaping (RoomReport) -> Void)
    func stop()
    func ray(at place: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)?
    func project(_ point: SIMD3<Float>) -> CGPoint?
    func raycast(from place: CGPoint, allowing target: ARRaycastQuery.Target, alignment: ARRaycastQuery.TargetAlignment) -> [ARRaycastResult]
    func picture() async -> UIImage?
}

/// The system's own view of a room. It draws at most 60 pictures a second.
final class SystemStage: RoomStage {
    private let arView = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
    private var frames: (any Cancellable)?

    init(showing content: AnchorEntity) {
        arView.scene.addAnchor(content)
        // Each costs a pass over the whole picture, and blurs a model that should look crisp.
        arView.renderOptions.formUnion([.disableMotionBlur, .disableDepthOfField, .disableFaceMesh, .disablePersonOcclusion, .disableGroundingShadows])
    }

    var view: UIView { arView }
    var session: ARSession { arView.session }
    var exposure: Float {
        get { arView.environment.lighting.intensityExponent }
        set { arView.environment.lighting.intensityExponent = newValue }
    }

    func start(onFrame: @escaping (TimeInterval) -> Void, moment: @escaping () -> RoomMoment, report: @escaping (RoomReport) -> Void) {
        frames = arView.scene.subscribe(to: SceneEvents.Update.self) { onFrame($0.deltaTime) }
    }

    func stop() {
        frames?.cancel()
        frames = nil
        arView.scene.anchors.removeAll()
    }

    func ray(at place: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? {
        arView.ray(through: place).map { ($0.origin, simd_normalize($0.direction)) }
    }

    func project(_ point: SIMD3<Float>) -> CGPoint? { arView.project(point) }

    func raycast(from place: CGPoint, allowing target: ARRaycastQuery.Target, alignment: ARRaycastQuery.TargetAlignment) -> [ARRaycastResult] {
        arView.raycast(from: place, allowing: target, alignment: alignment)
    }

    func picture() async -> UIImage? {
        await withCheckedContinuation { answer in arView.snapshot(saveToHDR: false) { answer.resume(returning: $0) } }
    }
}

/// Passes on what the session says about its tracking and its anchors.
private final class SessionWatcher: NSObject, ARSessionDelegate {
    var onSense: ((Sense) -> Void)?
    var onAnchors: (([ARAnchor]) -> Void)?

    func session(_ session: ARSession, didUpdate anchors: [ARAnchor]) { onAnchors?(anchors) }

    func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
        let state = camera.trackingState
        let sense: Sense = if case .normal = state { .good }
            else if case .limited(.excessiveMotion) = state { .hurried }
            else if case .limited(.insufficientFeatures) = state { .blank }
            else if case .limited(.relocalizing) = state { .lost }
            else { .starting }
        onSense?(sense)
    }

    /// Find the old place again after a call or another app, instead of beginning a new room with the model astray.
    func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool { true }
}

/// The camera picture, on the screen.
// CUSTOM: a UIKit view in SwiftUI, for the reasons above.
struct RoomPicture: UIViewRepresentable {
    let camera: RoomCamera

    func makeCoordinator() -> RoomCamera { camera }
    func makeUIView(context: Context) -> UIView { camera.stage.view }
    func updateUIView(_ view: UIView, context: Context) {}
    static func dismantleUIView(_ view: UIView, coordinator: RoomCamera) { coordinator.stop() }
}

private extension SIMD4<Float> {
    var xyz: SIMD3<Float> { [x, y, z] }
}
#else
/// The simulator has no camera: a still one looks down at a plain floor, for the photographs.
@Observable
final class RoomCamera {
    let isBlind = false
    let isSeeing = true
    @ObservationIgnored var bottomInset: CGFloat = 0
    var sense = Sense.good
    static let isSupported = true
    /// Nothing to ask for, and the question would cover the photograph.
    static func isAllowed() async -> Bool { true }
    @ObservationIgnored let content = Entity()
    @ObservationIgnored let onFrame: (RoomCamera, TimeInterval) -> Void
    @ObservationIgnored var onReport: ((RoomReport) -> Void)?
    @ObservationIgnored var moment: () -> RoomMoment = { RoomMoment() }
    /// Drawn by `RoomScreen` over a camera picture of its own making, instead of by the system.
    @ObservationIgnored var screen: RoomScreen?
    @ObservationIgnored var around: RoomAround?
    @ObservationIgnored var size = CGSize(width: 400, height: 800)
    /// `nil` before a surface is found.
    @ObservationIgnored var floorHeight: Float? = -0.35
    @ObservationIgnored private(set) var onMove: ((simd_float4x4) -> Void)?

    static let angle: Float = 60 * .pi / 180
    static let forward = simd_normalize(SIMD3<Float>(0, -0.6, -1))
    private static let up = simd_normalize(SIMD3<Float>(0, 1, -0.6))

    init(showing content: AnchorEntity, onFrame: @escaping (RoomCamera, TimeInterval) -> Void) {
        self.onFrame = onFrame
        let eye = PerspectiveCamera()
        eye.camera.fieldOfViewInDegrees = 60
        eye.look(at: Self.forward, from: .zero, relativeTo: nil)
        self.content.addChild(eye)
        self.content.addChild(content)
        // Something for a shadow to fall on.
        let floor = ModelEntity(mesh: .generatePlane(width: 4, depth: 4), materials: [UnlitMaterial(color: UIColor(white: 0.72, alpha: 1))])
        floor.position = [0, -0.351, -1]
        self.content.addChild(floor)
    }

    func search() { onMove = nil }
    func rest() {}
    func pin(at point: SIMD3<Float>, onMove: @escaping (simd_float4x4) -> Void) { self.onMove = onMove }
    func picture() async -> UIImage? { await screen?.image() }
    func surroundings(of point: SIMD3<Float>) -> (any MTLTexture)? { nil }
    func brighten(by exposure: Float) {}

    var middle: CGPoint { CGPoint(x: size.width / 2, y: (size.height - bottomInset) / 2) }
    var sight: Sight? { Sight(origin: .zero, forward: Self.forward, up: Self.up, reach: 0.24, rise: tan(Self.angle / 2)) }

    func ray(at place: CGPoint) -> (origin: SIMD3<Float>, direction: SIMD3<Float>)? {
        let unit = 2 * tan(Self.angle / 2) / Float(size.height)
        let across = Float(place.x - size.width / 2) * unit, upward = Float(size.height / 2 - place.y) * unit
        return (.zero, simd_normalize(Self.forward + SIMD3(across, 0, 0) + Self.up * upward))
    }

    func place(of point: SIMD3<Float>) -> CGPoint? {
        let depth = simd_dot(point, Self.forward)
        guard depth > 0 else { return nil }
        let unit = depth * 2 * tan(Self.angle / 2) / Float(size.height)
        return CGPoint(x: size.width / 2 + CGFloat(point.x / unit), y: size.height / 2 - CGFloat(simd_dot(point, Self.up) / unit))
    }

    func surface(at place: CGPoint) -> Surface? {
        guard let floorHeight, let ray = ray(at: place), ray.direction.y < 0 else { return nil }
        return Surface(point: ray.direction * (floorHeight / ray.direction.y), isWhole: true)
    }

    func floor(under point: SIMD3<Float>) -> Float? { floorHeight }
}

struct RoomPicture: View {
    let camera: RoomCamera
    @State private var frames: EventSubscription?

    var body: some View {
        Group {
            if let screen = camera.screen { Drawn(screen: screen) } else { system }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { camera.size = $0 }
    }

    private struct Drawn: UIViewRepresentable {
        let screen: RoomScreen
        func makeUIView(context: Context) -> RoomScreen { screen }
        func updateUIView(_ view: RoomScreen, context: Context) {}
        static func dismantleUIView(_ view: RoomScreen, coordinator: ()) { view.stop() }
    }

    private var system: some View {
        RealityView { content in // NATIVE
            content.camera = .virtual
            content.add(camera.content)
            frames = content.subscribe(to: SceneEvents.Update.self) { [camera] in camera.onFrame(camera, $0.deltaTime) }
        }
    }
}
#endif
