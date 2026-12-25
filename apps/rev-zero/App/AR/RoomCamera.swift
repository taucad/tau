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
}

#if !targetEnvironment(simulator)
import ARKit
import AVFoundation

/// The camera picture and what ARKit finds in it.
///
/// RealityView finds only whole planes, which a plain white desk may never give, and does not say where the camera
/// is. ARView does both. CI checks this file for a phone by itself, because the simulator has no camera.
@Observable
final class RoomCamera {
    /// Seconds have passed and the camera has given no picture.
    private(set) var isBlind = false

    @ObservationIgnored let view = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
    @ObservationIgnored private var frames: (any Cancellable)?
    @ObservationIgnored private var wait: TimeInterval = 0
    @ObservationIgnored private var tick = 0
    /// Consecutive looks that agree on a surface, and the last of them.
    @ObservationIgnored private var agreed = (count: 0, point: SIMD3<Float>.zero)

    static func isAllowed() async -> Bool { await AVCaptureDevice.requestAccess(for: .video) }

    /// `onFrame` runs before every picture is drawn.
    init(showing content: AnchorEntity, onFrame: @escaping (RoomCamera) -> Void) {
        view.scene.addAnchor(content)
        frames = view.scene.subscribe(to: SceneEvents.Update.self) { [weak self] event in
            guard let self else { return }
            watch(for: event.deltaTime)
            onFrame(self)
        }
        start()
    }

    /// Begin again, forgetting every surface found so far.
    func start() {
        let configuration = ARWorldTrackingConfiguration()
        configuration.planeDetection = .horizontal
        configuration.environmentTexturing = .automatic
        // The depth sensor finds surfaces with nothing on them, such as a white desk.
        if ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh) {
            configuration.sceneReconstruction = .mesh
            view.environment.sceneUnderstanding.options.insert(.receivesLighting)
        }
        agreed.count = 0
        view.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
    }

    func stop() {
        frames?.cancel()
        frames = nil
        view.session.pause()
        view.scene.anchors.removeAll()
    }

    private func watch(for time: TimeInterval) {
        wait = view.session.currentFrame == nil ? wait + time : 0
        if isBlind != (wait > 5) { isBlind = wait > 5 }
    }

    // MARK: - Looking

    private var middle: CGPoint { CGPoint(x: view.bounds.midX, y: view.bounds.midY) }

    var sight: Sight? {
        // Rays through the picture hold however the phone is turned.
        guard !view.bounds.isEmpty,
              let ahead = view.ray(through: middle),
              let side = view.ray(through: CGPoint(x: 0, y: middle.y)),
              let top = view.ray(through: CGPoint(x: middle.x, y: 0)) else { return nil }
        let forward = simd_normalize(ahead.direction)
        let edge = simd_normalize(side.direction), above = simd_normalize(top.direction)
        let up = above - forward * simd_dot(above, forward)
        guard simd_length(up) > 0.001 else { return nil }
        return Sight(
            origin: ahead.origin,
            forward: forward,
            up: simd_normalize(up),
            reach: min(simd_length(simd_cross(forward, edge)), simd_length(simd_cross(forward, above)))
        )
    }

    /// A surface in the middle of the picture, once several looks agree on it.
    func steadySurface() -> SIMD3<Float>? {
        tick += 1
        guard tick.isMultiple(of: 6) else { return nil }
        guard case .normal? = view.session.currentFrame?.camera.trackingState, let point = surface(at: middle) else {
            agreed.count = 0
            return nil
        }
        agreed = (abs(point.y - agreed.point.y) < 0.03 ? agreed.count + 1 : 1, point)
        return agreed.count >= 4 ? point : nil
    }

    /// The level surface behind a point of the picture.
    func surface(at place: CGPoint) -> SIMD3<Float>? {
        if let plane = view.raycast(from: place, allowing: .existingPlaneGeometry, alignment: .horizontal).first {
            return plane.worldTransform.columns.3.xyz
        }
        // Not yet a whole plane: a patch of the depth sensor's mesh, or a few points that lie level.
        let isMeshed = ARWorldTrackingConfiguration.supportsSceneReconstruction(.mesh)
        let patches = view.raycast(from: place, allowing: .estimatedPlane, alignment: isMeshed ? .any : .horizontal)
        return patches.first.flatMap { $0.worldTransform.columns.1.y > 0.9 ? $0.worldTransform.columns.3.xyz : nil }
    }

    /// The surface behind a point of the picture, or else the level `height`.
    func point(at place: CGPoint, height: Float) -> SIMD3<Float>? {
        if let found = surface(at: place) { return found }
        guard let ray = view.ray(through: place), abs(ray.direction.y) > 0.01 else { return nil }
        let distance = (height - ray.origin.y) / ray.direction.y
        return distance > 0 && distance < 50 ? ray.origin + ray.direction * distance : nil
    }
}

/// The camera picture, on the screen.
// CUSTOM: ARView in SwiftUI, for the reasons above.
struct RoomPicture: UIViewRepresentable {
    let camera: RoomCamera

    func makeCoordinator() -> RoomCamera { camera }
    func makeUIView(context: Context) -> ARView { camera.view }
    func updateUIView(_ view: ARView, context: Context) {}
    static func dismantleUIView(_ view: ARView, coordinator: RoomCamera) { coordinator.stop() }
}

private extension SIMD4<Float> {
    var xyz: SIMD3<Float> { [x, y, z] }
}
#else
/// The simulator has no camera: the model hangs in front of a still one, for the photographs.
@Observable
final class RoomCamera {
    let isBlind = false
    /// Nothing to ask for, and the question would cover the photograph.
    static func isAllowed() async -> Bool { true }
    @ObservationIgnored let content = Entity()
    @ObservationIgnored let onFrame: (RoomCamera) -> Void

    init(showing content: AnchorEntity, onFrame: @escaping (RoomCamera) -> Void) {
        self.onFrame = onFrame
        let eye = PerspectiveCamera()
        eye.camera.fieldOfViewInDegrees = 60
        eye.look(at: [0, -0.5, -1], from: .zero, relativeTo: nil)
        self.content.addChild(eye)
        self.content.addChild(content)
    }

    func start() {}
    var sight: Sight? {
        Sight(origin: .zero, forward: simd_normalize([0, -0.5, -1]), up: simd_normalize([0, 1, -0.5]), reach: 0.24)
    }
    func steadySurface() -> SIMD3<Float>? { nil }
    func point(at place: CGPoint, height: Float) -> SIMD3<Float>? { nil }
}

struct RoomPicture: View {
    let camera: RoomCamera
    @State private var frames: EventSubscription?

    var body: some View {
        RealityView { content in // NATIVE
            content.camera = .virtual
            content.add(camera.content)
            frames = content.subscribe(to: SceneEvents.Update.self) { [camera] _ in camera.onFrame(camera) }
        }
    }
}
#endif

extension RoomCamera {
    /// Where on the picture a point in the room is.
    func place(of point: SIMD3<Float>) -> CGPoint? {
        #if targetEnvironment(simulator)
        nil
        #else
        view.project(point)
        #endif
    }

    /// The part of the model under a point of the picture.
    func entity(at place: CGPoint) -> Entity? {
        #if targetEnvironment(simulator)
        nil
        #else
        view.entity(at: place)
        #endif
    }
}
