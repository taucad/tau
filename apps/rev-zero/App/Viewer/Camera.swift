import RevZeroCore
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

    /// The same in whole hundredths of a degree, as the core counts them.
    var aim: Aim {
        let angles = angles
        func hundredths(_ angle: Float) -> Int32 { Int32((angle * 18_000 / .pi).rounded()) }
        // Straight down and up, which the angles miss by a hair, so that the camera knows which way is up.
        let pitch: Int32 = switch self {
        case .top, .insideFromTop: 9_000
        case .bottom: -9_000
        default: hundredths(angles.pitch)
        }
        return aimTurned(aim: Aim(yaw: hundredths(angles.yaw), pitch: pitch), right: 0, up: 0)
    }

    /// The same for the core, which works out where a camera goes.
    var side: AimSide {
        let axis: AimAxis? = switch self {
        case .insideFromFront: .y
        case .insideFromRight: .x
        case .insideFromTop: .z
        case .corner, .front, .back, .left, .right, .top, .bottom: nil
        }
        return AimSide(aim: aim, cut: axis)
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

/// Where a picture was taken from, and of what: enough to take it again, to go on from it and to show the same thing in the
/// viewer.
nonisolated struct Vantage: Hashable, Sendable {
    /// Of the scene.
    var version: String
    var aim: Aim
    var target: SIMD3<Float>
    /// Of the ball around the target that filled the picture.
    var radius: Float
    /// Normal and offset of the plane whose far side is not drawn.
    var cut: SIMD4<Float>?
    /// The part or the thing that the rest was faded for.
    var focus: String?

    init(version: String, direction: ViewDirection, low: SIMD3<Float>, high: SIMD3<Float>) {
        self.version = version
        aim = direction.aim
        target = (low + high) / 2
        radius = Self.radius(low, high)
        cut = direction.cut.map { [target] in SIMD4($0, dot($0, target)) }
    }
}

nonisolated extension Vantage {
    /// What the core worked out for a version.
    init(_ sight: AimSight, of version: String, focus: String?) {
        (self.version, self.focus) = (version, focus)
        aim = sight.aim
        target = SIMD3(sight.target.x, sight.target.y, sight.target.z)
        radius = sight.radius
        cut = sight.cut.map { $0.side ? SIMD4($0.axis.unit, $0.at) : SIMD4(-$0.axis.unit, -$0.at) }
    }

    var sight: AimSight {
        AimSight(aim: aim, target: AimPoint(target), radius: radius, cut: cut.map { cut in
            let axis: AimAxis = abs(cut.x) > 0.5 ? .x : abs(cut.y) > 0.5 ? .y : .z
            let isPositive = cut.x + cut.y + cut.z > 0
            return AimCut(axis: axis, side: isPositive, at: isPositive ? cut.w : -cut.w)
        })
    }

    /// How wide the picture is at its target, in millimetres.
    var width: Float { 2 * Camera().facing(aim).framing(target: target, radius: radius, aspect: 1).distance * tan(Camera.fieldOfView / 2) }

    /// The ball that a picture of this width shows whole.
    static func radius(showing width: Double) -> Double { width / 2 * Double(cos(Camera.fieldOfView / 2) / Camera.room) }

    static func radius(_ low: SIMD3<Float>, _ high: SIMD3<Float>) -> Float { max(length(high - low) / 2, 0.5) }

    /// Where the camera is and which way the axes run in the picture, after the subject of a sentence.
    var caption: String {
        let side = ViewDirection.allCases.first { $0.cut == nil && $0.aim == aim }?.caption ?? aimWords(aim: aim)
        return side + (sight.cut.map(aimCutWords) ?? "")
    }
}

nonisolated extension AimPoint {
    init(_ point: SIMD3<Float>) { self.init(x: point.x, y: point.y, z: point.z) }
}

nonisolated extension AimAxis {
    var unit: SIMD3<Float> {
        switch self {
        case .x: [1, 0, 0]
        case .y: [0, 1, 0]
        case .z: [0, 0, 1]
        }
    }
}

nonisolated extension Vantage: Codable {
    private enum CodingKeys: CodingKey { case version, yaw, pitch, target, radius, cut, focus, direction, low, high }

    init(from decoder: any Decoder) throws {
        let kept = try decoder.container(keyedBy: CodingKeys.self)
        let version = try kept.decode(String.self, forKey: .version)
        // Before a camera could be moved, a picture kept its side and what filled it.
        self.init(
            version: version, direction: try kept.decodeIfPresent(ViewDirection.self, forKey: .direction) ?? .corner,
            low: try kept.decodeIfPresent(SIMD3<Float>.self, forKey: .low) ?? .zero, high: try kept.decodeIfPresent(SIMD3<Float>.self, forKey: .high) ?? .zero
        )
        guard let yaw = try kept.decodeIfPresent(Int32.self, forKey: .yaw) else { return }
        aim = Aim(yaw: yaw, pitch: try kept.decode(Int32.self, forKey: .pitch))
        target = try kept.decode(SIMD3<Float>.self, forKey: .target)
        radius = try kept.decode(Float.self, forKey: .radius)
        cut = try kept.decodeIfPresent(SIMD4<Float>.self, forKey: .cut)
        focus = try kept.decodeIfPresent(String.self, forKey: .focus)
    }

    func encode(to encoder: any Encoder) throws {
        var kept = encoder.container(keyedBy: CodingKeys.self)
        try kept.encode(version, forKey: .version)
        try kept.encode(aim.yaw, forKey: .yaw)
        try kept.encode(aim.pitch, forKey: .pitch)
        try kept.encode(target, forKey: .target)
        try kept.encode(radius, forKey: .radius)
        try kept.encodeIfPresent(cut, forKey: .cut)
        try kept.encodeIfPresent(focus, forKey: .focus)
    }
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
        framing(target: (low + high) / 2, radius: Vantage.radius(low, high), aspect: aspect)
    }

    /// How much more than the ball a picture shows.
    static let room: Float = 1.05

    /// Frame a ball.
    func framing(target: SIMD3<Float>, radius: Float, aspect: Float) -> Camera {
        var camera = self
        camera.target = target
        let half = Self.fieldOfView / 2
        // The narrower side of the view decides.
        let narrow = atan(tan(half) * min(aspect, 1))
        camera.distance = radius / sin(narrow) * Self.room
        return camera
    }

    func facing(_ direction: ViewDirection) -> Camera {
        var camera = self
        (camera.yaw, camera.pitch) = direction.angles
        return camera
    }

    func facing(_ aim: Aim) -> Camera {
        var camera = self
        camera.yaw = Float(aim.yaw) / 18_000 * .pi
        camera.pitch = min(max(Float(aim.pitch) / 18_000 * .pi, -.pi / 2 + 0.001), .pi / 2 - 0.001)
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
