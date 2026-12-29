import RevZeroCore
import simd

/// What a picture keeps solid while the rest is faded.
nonisolated enum Focus: Sendable {
    /// A part of the project's own model, as it was measured.
    case part(InspectedPart)
    /// A whole thing in the scene. `nil` is the project's own model.
    case thing(String?)

    func includes(_ instance: Instance) -> Bool {
        switch self {
        case .part(let part): instance.belongs(to: part)
        case .thing(let item): instance.beside == item
        }
    }
}

/// Where an agent wants a picture taken from. What it leaves out stays as it was in the picture it starts from, or shows
/// the whole model from its corner.
nonisolated struct Steering: Sendable {
    /// A plane across an axis, at a place on it. Without a place it goes through the middle of what is looked at.
    struct Cut: Sendable {
        var axis: AimAxis
        var at: Double?
    }

    struct Failure: Error { var words: String }

    var direction: ViewDirection?
    var former: Vantage?
    /// What it is called, which is kept with the picture.
    var focus: (name: String, what: Focus)?
    /// Whether the camera goes to what is in focus. It is there already when that comes from the picture before.
    var goesToFocus = false
    /// Hundredths of a degree.
    var right: Int32 = 0
    var up: Int32 = 0
    var closer: Double?
    var point: SIMD3<Float>?
    /// How much of the model the picture is to cover, in millimetres.
    var width: Double?
    /// `nil` when nothing was said of a cut, and an empty one to close it.
    var cut: Cut??

    /// The place of the camera. `box` is around what is in focus, or around everything.
    func vantage(of version: String, around box: (low: SIMD3<Float>, high: SIMD3<Float>)) -> Result<Vantage, Failure> {
        let direction = direction ?? (former == nil ? .corner : nil)
        var sight = former ?? Vantage(version: version, direction: .corner, low: box.low, high: box.high)
        sight.version = version
        if let direction { sight.aim = direction.aim }
        // Another part is a new subject, so nothing of the old cut is left.
        if goesToFocus { (sight.target, sight.radius, sight.cut) = ((box.low + box.high) / 2, Vantage.radius(box.low, box.high), nil) }
        sight.focus = focus?.name
        if let point { sight.target = point }
        if let width { sight.radius = Vantage.radius(showing: Float(width)) }
        if let closer { sight.radius /= Float(closer) }
        guard sight.radius.isFinite, (0.01...1e7).contains(sight.radius), sight.target.max() < 1e7, sight.target.min() > -1e7 else {
            return .failure(.init(words: "That is too close or too far away to see anything."))
        }
        sight.aim = aimTurned(aim: sight.aim, right: right, up: up)
        if let side = direction?.cut { sight.cut = SIMD4(side, dot(side, sight.target)) }
        if let cut {
            guard let cut else {
                sight.cut = nil
                return .success(sight)
            }
            guard let isPositive = aimSide(aim: sight.aim, axis: cut.axis) else {
                return .failure(.init(words: "From there you look along that cut and would see nothing of it. Look from another side, or cut across another axis."))
            }
            let axis = cut.axis.unit
            let place = cut.at.map { Float($0) } ?? dot(axis, sight.target)
            sight.cut = SIMD4(isPositive ? axis : -axis, isPositive ? place : -place)
        }
        return .success(sight)
    }
}

nonisolated extension AimAxis {
    init?(name: String) {
        switch name {
        case "x": self = .x
        case "y": self = .y
        case "z": self = .z
        default: return nil
        }
    }

    var unit: SIMD3<Float> {
        switch self {
        case .x: [1, 0, 0]
        case .y: [0, 1, 0]
        case .z: [0, 0, 1]
        }
    }
}

nonisolated extension Vantage {
    /// How wide the picture is at its target, in millimetres.
    var width: Float { 2 * Camera().facing(aim).framing(target: target, radius: radius, aspect: 1).distance * tan(Camera.fieldOfView / 2) }

    /// The ball that a picture of this width shows whole.
    static func radius(showing width: Float) -> Float { width / 2 * cos(Camera.fieldOfView / 2) / Camera.room }

    static func radius(_ low: SIMD3<Float>, _ high: SIMD3<Float>) -> Float { max(length(high - low) / 2, 0.5) }

    /// Where the camera is and which way the axes run in the picture, after the subject of a sentence.
    var caption: String {
        var words = ViewDirection.allCases.first { $0.cut == nil && $0.aim == aim }?.caption ?? asides
        if let cut {
            let axis = abs(cut.x) > 0.5 ? "X" : abs(cut.y) > 0.5 ? "Y" : "Z"
            let sign = cut.x + cut.y + cut.z
            words += ". It is cut open at \(axis) = \(Literal.format(Double((cut.w * sign * 100).rounded() / 100))) mm, and cut material is orange"
        }
        return words
    }

    private var asides: String {
        let sides = ["the front", "the front right", "the right", "the back right", "the back", "the back left", "the left", "the front left"]
        let side = sides[Int((aim.yaw + 2_250) / 4_500) % 8]
        let pitch = Double(aim.pitch) / 100
        let height = aim.pitch == 0 ? "level" : "\(Literal.format(abs(pitch).rounded()))° \(pitch > 0 ? "above" : "below")"
        let yaw = Float(aim.yaw) / 100 * .pi / 180
        // Seen from high up, what is farther away is higher in the picture, and from far below it is lower.
        let away = pitch > 60 ? ("up", "down") : pitch < -60 ? ("down", "up") : ("away", "towards you")
        func runs(_ right: Float, _ back: Float) -> String {
            var ways: [String] = []
            if abs(right) > 0.25 { ways.append(right > 0 ? "right" : "left") }
            if abs(back) > 0.25 { ways.append(back > 0 ? away.0 : away.1) }
            return ways.joined(separator: " and ")
        }
        let axes = "+X runs \(runs(cos(yaw), -sin(yaw))), +Y \(runs(sin(yaw), cos(yaw)))"
        return "from \(side), \(height): \(axes)" + (abs(pitch) > 60 ? "" : ", +Z up")
    }
}
