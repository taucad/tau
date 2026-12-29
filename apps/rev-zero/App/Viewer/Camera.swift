import simd

/// Where to look from, in words the assistant can use too.
nonisolated enum ViewDirection: String, CaseIterable, Codable, Sendable {
    case corner, front, back, left, right, top, bottom
    /// Cut through the middle, with the near half taken away.
    case insideFromFront = "inside_from_front"
    case insideFromRight = "inside_from_right"
    case insideFromTop = "inside_from_top"

    /// Turn around the vertical axis, then tilt up, in radians.
    var angles: (yaw: Float, pitch: Float) {
        switch self {
        case .corner: (-.pi / 5, .pi / 7)
        case .front, .insideFromFront: (0, 0)
        case .back: (.pi, 0)
        case .left: (-.pi / 2, 0)
        case .right, .insideFromRight: (.pi / 2, 0)
        case .top, .insideFromTop: (0, .pi / 2 - 0.001)
        case .bottom: (0, -.pi / 2 + 0.001)
        }
    }

    /// Towards the viewer, for the views that cut the model open.
    var cut: SIMD3<Float>? {
        switch self {
        case .insideFromFront: [0, -1, 0]
        case .insideFromRight: [1, 0, 0]
        case .insideFromTop: [0, 0, 1]
        case .corner, .front, .back, .left, .right, .top, .bottom: nil
        }
    }

    /// Which way the axes run in the picture, after the subject of a sentence.
    var caption: String {
        switch self {
        case .corner: "from above its front left corner: +X runs right, +Y away, +Z up"
        case .front: "from the front: +X runs right, +Z up"
        case .back: "from the back: -X runs right, +Z up"
        case .left: "from the left: -Y runs right, +Z up"
        case .right: "from the right: +Y runs right, +Z up"
        case .top: "from above: +X runs right, +Y up"
        case .bottom: "from below: +X runs right, -Y up"
        case .insideFromFront: "cut open at its middle along Y, seen from the front: +X runs right, +Z up. Cut material is orange"
        case .insideFromRight: "cut open at its middle along X, seen from the right: +Y runs right, +Z up. Cut material is orange"
        case .insideFromTop: "cut open at its middle along Z, seen from above: +X runs right, +Y up. Cut material is orange"
        }
    }
}

/// Where a picture was taken from, and of what: enough to show the same thing again in the viewer.
nonisolated struct Vantage: Codable, Hashable, Sendable {
    /// Of the scene.
    var version: String
    var direction: ViewDirection
    /// The box that filled the picture.
    var low: SIMD3<Float>
    var high: SIMD3<Float>

    /// Normal and offset of the plane whose far side is not drawn.
    var cut: SIMD4<Float>? { direction.cut.map { SIMD4($0, dot($0, (low + high) / 2)) } }
}

/// A turntable around a point, Z up, as OpenSCAD models are.
nonisolated struct Camera: Equatable, Sendable {
    var target = SIMD3<Float>(0, 0, 10)
    var distance: Float = 160
    var yaw = ViewDirection.corner.angles.yaw
    var pitch = ViewDirection.corner.angles.pitch

    static let fieldOfView: Float = 32 * .pi / 180
    /// The tangent of half the angle that the view's height covers.
    var rise = tan(Camera.fieldOfView / 2)
    /// How far up the picture is moved, from 0 to 1 for half its height. Unlike `pan`, it shows the model from no other side.
    var lift: Float = 0

    var forward: SIMD3<Float> { SIMD3(-sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), -sin(pitch)) }
    var right: SIMD3<Float> { SIMD3(cos(yaw), sin(yaw), 0) }
    var up: SIMD3<Float> { cross(right, forward) }
    var position: SIMD3<Float> { target - forward * distance }

    mutating func orbit(by delta: SIMD2<Float>) {
        yaw -= delta.x
        pitch = min(max(pitch + delta.y, -.pi / 2 + 0.001), .pi / 2 - 0.001)
    }

    /// Slide so the point under the finger stays under it. `points` is the drag, `height` the view's height.
    mutating func pan(by points: SIMD2<Float>, height: Float) {
        let scale = 2 * distance * rise / max(height, 1)
        target += (up * points.y - right * points.x) * scale
    }

    /// See more at once from nearer by, so that what is at the target keeps its size.
    mutating func widen(to rise: Float) {
        distance *= self.rise / rise
        self.rise = rise
    }

    mutating func zoom(by factor: Float) { distance = min(max(distance / max(factor, 0.01), 0.5), 100_000) }

    /// Frame a box from the current direction, with room around it.
    func framing(low: SIMD3<Float>, high: SIMD3<Float>, aspect: Float) -> Camera {
        var camera = self
        camera.target = (low + high) / 2
        let radius = max(length(high - low) / 2, 0.5)
        let half = Self.fieldOfView / 2
        // The narrower side of the view decides.
        let narrow = atan(tan(half) * min(aspect, 1))
        camera.distance = radius / sin(narrow) * 1.05
        return camera
    }

    func facing(_ direction: ViewDirection) -> Camera {
        var camera = self
        (camera.yaw, camera.pitch) = direction.angles
        return camera
    }

    /// The same side of the model, by the shorter way round from another camera.
    func nearest(to other: Camera) -> Camera {
        var camera = self
        camera.yaw += ((other.yaw - yaw) / (2 * .pi)).rounded() * 2 * .pi
        return camera
    }

    /// Reversed depth with an infinite far plane: precise near and far, and nothing is ever cut off behind.
    func viewProjection(aspect: Float) -> simd_float4x4 {
        let (r, u, f, p) = (right, up, forward, position)
        let view = simd_float4x4(rows: [
            SIMD4(r, -dot(r, p)), SIMD4(u, -dot(u, p)), SIMD4(-f, dot(f, p)), SIMD4(0, 0, 0, 1),
        ])
        let scale = 1 / rise
        let near = max(distance * 0.01, 0.01)
        let projection = simd_float4x4(rows: [
            SIMD4(scale / aspect, 0, 0, 0), SIMD4(0, scale, -lift, 0), SIMD4(0, 0, 0, near), SIMD4(0, 0, -1, 0),
        ])
        return projection * view
    }

    /// The ray through a point of the view, from -1 to 1 on both axes.
    func ray(through point: SIMD2<Float>, aspect: Float) -> (origin: SIMD3<Float>, direction: SIMD3<Float>) {
        let scale = rise
        return (position, normalize(forward + right * (point.x * scale * aspect) + up * ((point.y - lift) * scale)))
    }

    /// Part of the way to another camera, turning the short way round.
    func moved(towards goal: Camera, by amount: Float) -> Camera {
        var camera = self
        camera.target = mix(target, goal.target, t: amount)
        camera.distance += (goal.distance - distance) * amount
        camera.yaw += remainder(goal.yaw - yaw, 2 * .pi) * amount
        camera.pitch += (goal.pitch - pitch) * amount
        return camera
    }

    func isClose(to goal: Camera) -> Bool {
        length(goal.target - target) < distance * 0.0005 && abs(goal.distance - distance) < distance * 0.0005
            && abs(remainder(goal.yaw - yaw, 2 * .pi)) < 0.0005 && abs(goal.pitch - pitch) < 0.0005
    }
}
