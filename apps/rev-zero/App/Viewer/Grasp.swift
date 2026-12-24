import Foundation
import RevZeroCore
import simd

/// A hand on a part that a joint moves: where it took hold, and where the joint has to go to keep that point
/// under the finger.
nonisolated struct Grasp {
    let handle: Handle
    private let point: SIMD3<Float>
    private let pivot: SIMD3<Float>
    private let axis: SIMD3<Float>
    private(set) var position: Double

    init?(_ handle: Handle, at point: SIMD3<Float>) {
        guard let pivot = SIMD3<Float>(handle.pivot), let axis = SIMD3<Float>(handle.axis), handle.min < handle.max else { return nil }
        self.handle = handle
        self.point = point
        self.pivot = pivot
        self.axis = axis
        position = handle.position
    }

    var isAtLimit: Bool { position <= handle.min || position >= handle.max }

    /// The point that was taken hold of, with the joint somewhere else.
    private func point(at position: Double) -> SIMD3<Float> {
        let moved = Float((position - handle.position) * handle.ratio)
        guard handle.turns else { return point + axis * moved }
        return pivot + simd_quatf(angle: moved * .pi / 180, axis: axis).act(point - pivot)
    }

    /// Follow the finger, in the view's points. A few steps of damped least squares: they hold still where the part
    /// can only move towards the eye, where the finger says nothing.
    mutating func follow(_ finger: SIMD2<Float>, camera: Camera, size: SIMD2<Float>) {
        let projection = camera.viewProjection(aspect: size.x / max(size.y, 1))
        func seen(_ position: Double) -> SIMD2<Float> {
            let place = projection * SIMD4(point(at: position), 1)
            return SIMD2(place.x / place.w + 1, 1 - place.y / place.w) / 2 * size
        }
        let range = handle.max - handle.min
        let little = range * 0.001
        let arm = point - pivot
        // How far the point moves for each step, in millimetres, and the finger's points for each of those.
        let reach = handle.turns ? max(length(arm - axis * dot(arm, axis)), 3) * .pi / 180 : 1
        let scale = size.y / (2 * camera.distance * tan(Camera.fieldOfView / 2))
        let most = reach * abs(Float(handle.ratio)) * scale
        let damping = most * most * 0.02
        for _ in 0..<8 {
            let slope = (seen(position + little) - seen(position - little)) / Float(2 * little)
            let step = Double(dot(finger - seen(position), slope) / (dot(slope, slope) + damping))
            guard step.isFinite else { return }
            position = min(max(position + min(max(step, -range / 8), range / 8), handle.min), handle.max)
        }
    }

    /// The position in steps a person would choose: whole degrees, or a five-hundredth of the way in round numbers.
    var rounded: Double {
        let step = handle.turns && abs(handle.ratio) >= 0.99 ? 1 : pow(10, log10((handle.max - handle.min) / 500).rounded(.up))
        return min(max((position / step).rounded() * step, handle.min), handle.max)
    }
}
