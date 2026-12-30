import RevZeroCore
import simd
import UIKit

/// A trial of the model in the room (D355): its parts are where the trial has them, and a finger pulls at them.
///
/// The trial is the same as in the viewer (`App/Trial/TrialDesk.swift`). Its floor is under the model's foot, which in the
/// room is the table that the model stands on.
final class RoomTrial {
    weak var desk: TrialDesk?
    /// Where the trial had the parts in the last picture, by their place in the scene. The scene has them itself while
    /// there is none.
    private(set) var places: [simd_float4x4]?
    /// Seconds since the light was last worked out for the parts where they are.
    private var sinceLight = 0.0
    private var isLit = false
    private var finger: Finger?

    private struct Finger {
        var hand: TrialHand
        var place: CGPoint
        /// How far from the phone it took hold, in metres. The finger moves it across the picture and never towards the phone.
        var depth: Float
    }

    var isOn: Bool { places != nil }
    /// The picture changes without the camera's.
    var isMoving: Bool { isOn && desk?.isMoving == true }

    /// Such a part cannot be drawn together with others that stay.
    func moves(_ part: Int, of scene: UUID?) -> Bool { scene.map { isOn && desk?.isLoose(part, of: $0) == true } ?? false }

    // MARK: - Time

    /// Where the parts of a scene are after some more time, if a trial of it is on.
    func go(on scene: UUID?, after time: TimeInterval) -> [simd_float4x4]? {
        sinceLight += time
        guard let now = desk?.places(of: scene, after: time) else { return nil }
        places = now
        return now
    }

    /// Whether what is seen is the newest scene. The way back leads nowhere else.
    func isNewest(_ scene: UUID) -> Bool { desk?.isNewest(scene) != false }

    func end() {
        (places, finger, isLit) = (nil, nil, false)
    }

    /// Whether light and shadow are to follow the parts now: often while they move, and once when they have come to rest.
    func wantsLight() -> Bool {
        guard isOn else { return false }
        if isMoving {
            guard sinceLight >= 0.15 else { return false }
        } else if isLit {
            return false
        }
        (sinceLight, isLit) = (0, !isMoving)
        return true
    }

    /// The box around parts where the trial has them.
    static func box(around parts: [(place: simd_float4x4, mesh: GPUMesh)]) -> (low: SIMD3<Float>, high: SIMD3<Float>)? {
        var box: (low: SIMD3<Float>, high: SIMD3<Float>)?
        for (place, mesh) in parts {
            for corner in 0..<8 {
                let point = SIMD3(
                    corner & 1 == 0 ? mesh.low.x : mesh.high.x, corner & 2 == 0 ? mesh.low.y : mesh.high.y, corner & 4 == 0 ? mesh.low.z : mesh.high.z
                )
                let at = (place * SIMD4(point, 1)).direction
                box = (simd_min(box?.low ?? at, at), simd_max(box?.high ?? at, at))
            }
        }
        return box
    }

    // MARK: - A finger

    /// Take hold of what a finger is on. False when nothing there can be pulled.
    func take(_ hit: (index: Int, at: SIMD3<Float>), in scene: UUID, under place: CGPoint, depth: Float) -> Bool {
        guard let places, places.indices.contains(hit.index), desk?.canPull(hit.index, of: scene) == true else { return false }
        let own = (places[hit.index].inverse * SIMD4(hit.at, 1)).direction
        finger = Finger(hand: TrialHand(part: hit.index, point: own, target: hit.at), place: place, depth: depth)
        return true
    }

    func pull(to place: CGPoint) { finger?.place = place }

    func letGo() {
        guard finger != nil else { return }
        finger = nil
        desk?.letGo()
    }

    /// The finger rests on the glass and the phone moves, so where it pulls to is asked again for each picture.
    func pull(with camera: RoomCamera, into model: (SIMD3<Float>) -> SIMD3<Float>) {
        guard var finger, let sight = camera.sight, let ray = camera.ray(at: finger.place) else { return }
        let along = simd_dot(ray.direction, sight.forward)
        guard along > 0.01 else { return }
        finger.hand.target = model(ray.origin + ray.direction * (finger.depth / along))
        self.finger = finger
        desk?.hold(finger.hand, finger: finger.place)
    }
}
