import Foundation
import Metal
import RevZeroCore
import simd
import UIKit

// What makes one build glide into the next. The core finds where each point of a new mesh was on the old one
// (core/src/morph.rs); the GPU keeps, for each point, how far it is from its new place and how fast it moves. The new
// mesh itself is never changed, so nothing that measures, picks or exports can meet a shape in between.

/// Where the points of a mesh were on the mesh it takes the place of.
nonisolated final class GPUPassage: Sendable {
    nonisolated(unsafe) let origins: any MTLBuffer // lint: allow never written after init
    nonisolated(unsafe) let edges: (any MTLBuffer)? // lint: allow never written after init

    init?(from old: GPUMesh, to new: GPUMesh, device: any MTLDevice) {
        guard let passage = tracePassage(new: PartMesh(new), old: PartMesh(old)) else { return nil }
        func buffer(_ data: Data) -> (any MTLBuffer)? {
            data.withUnsafeBytes { bytes in
                bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
            }
        }
        guard let origins = buffer(passage.origins) else { return nil }
        self.origins = origins
        edges = buffer(passage.edges)
    }
}

nonisolated extension PartMesh {
    /// Read back from the buffers, because the core keeps no copy.
    init(_ mesh: GPUMesh) {
        func data(_ buffer: (any MTLBuffer)?) -> Data { buffer.map { Data(bytes: $0.contents(), count: $0.length) } ?? Data() }
        self.init(
            vertices: data(mesh.vertices), indices: data(mesh.indices), edges: data(mesh.edges), triangleCount: UInt32(mesh.indexCount / 3)
        )
    }
}

/// How the parts of a new scene follow from those of the one before.
nonisolated struct Arrival: Sendable {
    struct Pair: Hashable, Sendable {
        var new: UInt64
        var old: UInt64
    }

    /// The scene it starts from.
    var from: UUID
    /// For each instance, the one it was.
    var partners: [Int?]
    /// None for two meshes that have too little in common.
    var passages: [Pair: GPUPassage] = [:]

    /// The longest that matching may keep a finished build from the screen.
    private static let patience = Duration.milliseconds(25)

    init(of scene: ModelScene, after last: ModelScene, device: any MTLDevice) {
        from = last.id
        partners = Self.partners(scene.build.instances, last.build.instances)
        let clock = ContinuousClock()
        let start = clock.now
        let pairs = Set(partners.enumerated().compactMap { index, partner in
            partner.map { Pair(new: scene.build.instances[index].meshKey, old: last.build.instances[$0].meshKey) }
        })
        let changed = pairs.filter { $0.new != $0.old }.compactMap { pair in
            scene.meshes[pair.new].flatMap { new in last.meshes[pair.old].map { (pair: pair, new: new, old: $0) } }
        }
        // The small ones first, so a large one does not use up the time of all the others.
        for change in changed.sorted(by: { ($0.new.indexCount, $0.pair.new, $0.pair.old) < ($1.new.indexCount, $1.pair.new, $1.pair.old) }) {
            guard clock.now - start < Self.patience else { return }
            passages[change.pair] = GPUPassage(from: change.old, to: change.new, device: device)
        }
    }

    /// Without looking at the meshes, for a scene that was built after another one than is shown.
    init(_ scene: ModelScene, instead last: ModelScene) {
        from = last.id
        partners = Self.partners(scene.build.instances, last.build.instances)
    }

    /// The same number of parts are the same parts. Otherwise each is known by its name, or by the statement that made
    /// it and its place among those from there.
    private static func partners(_ new: [Instance], _ old: [Instance]) -> [Int?] {
        if new.count == old.count { return Array(new.indices) }
        func names(_ instances: [Instance]) -> [String] {
            var seen: [String: Int] = [:]
            return instances.map { instance in
                let name = instance.name ?? "\(instance.sourceStart ?? 0) \(instance.sourceEnd ?? 0)"
                seen[name, default: 0] += 1
                return "\(name) \(seen[name] ?? 0)"
            }
        }
        let known = Dictionary(uniqueKeysWithValues: zip(names(old), old.indices))
        return names(new).map { known[$0] }
    }
}

/// Holds an arrival until it is used, and no longer: it is as large as the meshes, and a model at rest has no use for it.
final class Handover {
    private var arrival: Arrival?

    nonisolated init(_ arrival: Arrival?) { self.arrival = arrival }

    @discardableResult
    func take() -> Arrival? {
        defer { arrival = nil }
        return arrival
    }
}

/// The way of one part from where it was drawn to where it belongs.
nonisolated struct Path {
    /// Turning and moving, about an axis and along it, so a lid swings on its hinge and does not cut the corner.
    private struct Screw {
        var turn: SIMD3<Float>
        var move: SIMD3<Float>

        static func + (one: Screw, other: Screw) -> Screw { Screw(turn: one.turn + other.turn, move: one.move + other.move) }
        static func * (one: Screw, share: Float) -> Screw { Screw(turn: one.turn * share, move: one.move * share) }

        init(turn: SIMD3<Float>, move: SIMD3<Float>) {
            self.turn = turn
            self.move = move
        }

        /// `nil` for a matrix that also stretches or mirrors.
        init?(_ matrix: simd_float4x4) {
            let axes = simd_float3x3(columns: (matrix.columns.0.direction, matrix.columns.1.direction, matrix.columns.2.direction))
            let square = axes.transpose * axes - matrix_identity_float3x3
            guard axes.determinant > 0, [square.columns.0, square.columns.1, square.columns.2].allSatisfy({ simd_reduce_max(simd_abs($0)) < 1e-3 }) else { return nil }
            var rotation = simd_quatf(axes).normalized
            // The short way round.
            if rotation.real < 0 { rotation = simd_quatf(vector: -rotation.vector) }
            let half = length(rotation.imag)
            let angle = 2 * atan2(half, rotation.real)
            turn = half > 1e-6 ? rotation.imag / half * angle : .zero
            move = Self.reach(turn).inverse * matrix.columns.3.direction
        }

        var matrix: simd_float4x4 {
            let angle = length(turn)
            var matrix = angle > 1e-6 ? simd_float4x4(simd_quatf(angle: angle, axis: turn / angle)) : matrix_identity_float4x4
            matrix.columns.3 = SIMD4(Self.reach(turn) * move, 1)
            return matrix
        }

        /// Turns a steady move along a turning part's own way into where it ends up.
        private static func reach(_ turn: SIMD3<Float>) -> simd_float3x3 {
            let angle = length(turn)
            guard angle > 1e-3 else { return matrix_identity_float3x3 }
            let across = simd_float3x3(columns: ([0, turn.z, -turn.y], [-turn.z, 0, turn.x], [turn.y, -turn.x, 0]))
            let once = across * ((1 - cos(angle)) / (angle * angle))
            let twice = (across * across) * ((angle - sin(angle)) / (angle * angle * angle))
            return matrix_identity_float3x3 + once + twice
        }
    }

    private enum Way {
        case screw(Screw, speed: Screw)
        case straight(simd_float4x4, speed: simd_float4x4)
    }

    private let end: simd_float4x4
    private let way: Way
    private let tint: SIMD4<Float>

    /// `before` is where it was drawn a moment of `seconds` earlier than `from`, which gives its speed.
    init(from: simd_float4x4, before: simd_float4x4, seconds: Float, to end: simd_float4x4, color: SIMD4<Float>, endColor: SIMD4<Float>) {
        self.end = end
        tint = color - endColor
        let back = end.inverse
        if let offset = Screw(from * back), let earlier = Screw(before * back) {
            way = .screw(offset, speed: (offset + earlier * -1) * (1 / seconds))
        } else {
            way = .straight(from - end, speed: (from - before) * (1 / seconds))
        }
    }

    func transform(offset: Float, speed: Float) -> simd_float4x4 {
        switch way {
        case .screw(let far, let fast): (far * offset + fast * speed).matrix * end
        case .straight(let far, let fast): end + far * offset + fast * speed
        }
    }

    func color(_ color: SIMD4<Float>, offset: Float) -> SIMD4<Float> { color + tint * offset }
}

/// How far the points of one mesh are from their places, on the GPU.
final class Bend {
    let offsets: any MTLBuffer
    let passage: GPUPassage?
    /// For each end of an edge, a vertex at the same point.
    let edges: (any MTLBuffer)?

    init(offsets: any MTLBuffer, passage: GPUPassage?, edges: (any MTLBuffer)?) {
        self.offsets = offsets
        self.passage = passage
        self.edges = edges
    }
}

/// The picture on its way from one scene to the next. When it ends, everything here is let go.
final class Motion {
    /// Offsets to be worked out by the GPU before the first frame.
    struct Step {
        var bend: Bend
        var new: GPUMesh
        var old: GPUMesh
        var earlier: Bend?
        var shares: GlideShares
    }

    /// Parts that the new scene has no match for, as they were drawn last.
    struct Leaving {
        var scene: ModelScene
        var motion: Motion?
        var parts: Set<Int>
    }

    private(set) var glide: Glide
    private(set) var shares: GlideShares
    private(set) var paths: [Int: Path] = [:]
    private(set) var bends: [Int: Bend] = [:]
    /// Parts that come into view where they are.
    private(set) var arriving: Set<Int> = []
    private(set) var leaving: Leaving?
    var steps: [Step] = []
    /// How far the box around the model is from its new one.
    private var low = SIMD3<Float>.zero
    private var high = SIMD3<Float>.zero

    /// `nil` when nothing would be seen to move. `last` is what the picture was doing, and `gap` the seconds since a scene arrived.
    init?(to scene: ModelScene, from old: ModelScene, arrival: Arrival, last: Motion?, gap: Double, fadesOnly: Bool, palette: Renderer.Palette, device: any MTLDevice) {
        guard arrival.from == old.id, arrival.partners.count == scene.build.instances.count else { return nil }
        glide = glideStart(gap: UInt32(min(max(gap, 0), 10) * 1_000_000))
        shares = glideShares(glide: glide)
        let now = last?.shares ?? glideShares(glide: glide)
        let moment: Float = 0.001
        // Two scenes may arrive between two frames. The second starts from offsets that the first still has to get.
        steps = last?.steps ?? []
        struct Key: Hashable {
            var pair: Arrival.Pair
            var earlier: ObjectIdentifier?
        }
        var made: [Key: Bend] = [:]
        var gone = Set(old.build.instances.indices)
        for (index, instance) in scene.build.instances.enumerated() {
            guard let new = scene.meshes[instance.meshKey] else { continue }
            guard let partner = arrival.partners[index], let before = old.meshes[old.build.instances[partner].meshKey] else {
                arriving.insert(index)
                continue
            }
            let was = old.build.instances[partner]
            let pair = Arrival.Pair(new: instance.meshKey, old: was.meshKey)
            let earlier = last?.bends[partner]
            let end = simd_float4x4(columnMajor: instance.transform)
            let start = simd_float4x4(columnMajor: was.transform)
            let passage = arrival.passages[pair]
            let changes = pair.new != pair.old || end != start
            if (pair.new != pair.old && passage == nil) || (fadesOnly && changes) || instance.mode != was.mode {
                arriving.insert(index)
                continue
            }
            gone.remove(partner)
            if pair.new != pair.old || earlier != nil {
                let key = Key(pair: pair, earlier: earlier.map(ObjectIdentifier.init))
                if made[key] == nil, let offsets = device.makeBuffer(length: new.vertices.length / GPUMesh.vertexStride * 36, options: .storageModePrivate) {
                    let bend = Bend(offsets: offsets, passage: passage, edges: passage?.edges ?? earlier?.edges)
                    made[key] = bend
                    steps.append(Step(bend: bend, new: new, old: before, earlier: earlier, shares: now))
                }
                bends[index] = made[key]
            }
            let path = last?.paths[partner]
            let (color, wasColor) = (Renderer.color(of: instance, palette: palette), Renderer.color(of: was, palette: palette))
            if path != nil || end != start || color != wasColor {
                func drawn(_ ago: Float) -> simd_float4x4 {
                    path?.transform(offset: now.offset - now.offsetChange * ago, speed: now.speed - now.speedChange * ago) ?? start
                }
                paths[index] = Path(
                    from: drawn(0), before: drawn(moment), seconds: moment, to: end,
                    color: path?.color(wasColor, offset: now.offset) ?? wasColor, endColor: color
                )
            }
        }
        if !gone.isEmpty { leaving = Leaving(scene: old, motion: last, parts: gone) }
        guard !paths.isEmpty || !bends.isEmpty || !arriving.isEmpty || leaving != nil else { return nil }
        if let box = Self.box(of: old), let new = Self.box(of: scene) {
            low = box.low + (last?.low ?? .zero) * now.offset - new.low
            high = box.high + (last?.high ?? .zero) * now.offset - new.high
        }
    }

    /// False once the picture is the scene itself.
    func advance(by seconds: Double) -> Bool {
        guard let next = glideTick(glide: glide, by: UInt32(min(max(seconds, 0), 1) * 1_000_000)) else { return false }
        glide = next
        shares = glideShares(glide: next)
        return true
    }

    /// Something is fading. A third picture in it would make a jump, so a new scene waits until this is over.
    var isFading: Bool { leaving != nil || !arriving.isEmpty }

    /// How much of what arrives is there. The rest is still what leaves.
    var arrived: Float { 1 - shares.offset }

    func box(low: SIMD3<Float>, high: SIMD3<Float>) -> (low: SIMD3<Float>, high: SIMD3<Float>) {
        (low + self.low * shares.offset, high + self.high * shares.offset)
    }

    private static func box(of scene: ModelScene) -> (low: SIMD3<Float>, high: SIMD3<Float>)? {
        guard let bounds = scene.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { return nil }
        return (low, high)
    }
}

/// The scene that is shown, and the way there from the one before. The viewer has one and the room another.
final class Glider {
    private(set) var scene: ModelScene?
    private(set) var motion: Motion?
    /// The newest scene, while a fade to the one before it still runs.
    private var waiting: (scene: ModelScene, arrival: Arrival?)?
    private var lastScene = -Double.infinity
    private let device: any MTLDevice

    init(device: any MTLDevice) { self.device = device }

    /// True when `scene` is another one from now on.
    func show(_ next: ModelScene?, palette: Renderer.Palette) -> Bool {
        guard next?.id != (waiting?.scene ?? scene)?.id else { return false }
        waiting = nil
        let arrival = next?.handover.take()
        if let next, motion?.isFading == true {
            waiting = (next, arrival)
            return false
        }
        set(next, arrival: arrival, palette: palette)
        return true
    }

    /// True when a glide ended. From then on it is the scene itself with nothing added, or the next glide.
    func advance(by seconds: Double, palette: Renderer.Palette) -> Bool {
        guard let motion, !motion.advance(by: seconds) else { return false }
        self.motion = nil
        if let next = waiting {
            waiting = nil
            set(next.scene, arrival: next.arrival, palette: palette)
        }
        return true
    }

    func stop() { (scene, motion, waiting) = (nil, nil, nil) }

    /// Glide from what is on screen to a new scene. From one with too little in common, or none, it is simply shown.
    private func set(_ next: ModelScene?, arrival: Arrival?, palette: Renderer.Palette) {
        let now = CACurrentMediaTime()
        if let next, let old = scene, let arrival {
            motion = Motion(
                to: next, from: old, arrival: arrival.from == old.id ? arrival : Arrival(next, instead: old), last: motion,
                gap: now - lastScene, fadesOnly: UIAccessibility.isReduceMotionEnabled, palette: palette, device: device
            )
        } else {
            motion = nil
        }
        lastScene = now
        scene = next
    }
}

nonisolated extension SIMD4<Float> {
    /// Without its last number.
    var direction: SIMD3<Float> { SIMD3(x, y, z) }
}
