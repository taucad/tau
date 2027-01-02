import Foundation
import Metal
import RevZeroCore
import simd

// What makes one build glide into the next. The core finds where each point of a new mesh was on the old one
// (core/src/morph.rs); the GPU keeps, for each point, how far it is from its new place and how fast it moves. The new
// mesh itself is never changed, so nothing that measures, picks or exports can meet a shape in between.

/// Where the points of a mesh were on the mesh it takes the place of.
nonisolated final class GPUPassage: Sendable {
    nonisolated(unsafe) let origins: any MTLBuffer // lint: allow never written after init
    nonisolated(unsafe) let edges: (any MTLBuffer)? // lint: allow never written after init

    init?(from old: GPUMesh, to new: GPUMesh, within: Duration, device: any MTLDevice) {
        let limit = UInt32(clamping: Int(within / .microseconds(1)))
        guard limit > 0, let passage = tracePassage(new: PartMesh(new), old: PartMesh(old), within: limit) else { return nil }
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
    /// None for two meshes that have too little in common, or that could not be matched in time.
    var passages: [Pair: GPUPassage] = [:]

    /// Matching keeps a finished build from the screen for `patience` at most. Without one, the core says how long.
    init(of scene: ModelScene, after last: ModelScene, patience: Duration? = nil, device: any MTLDevice) {
        from = last.id
        partners = Self.partners(scene, last)
        let clock = ContinuousClock()
        let end = clock.now + (patience ?? .microseconds(Int64(glidePatience(build: UInt32(clamping: Int(scene.build.milliseconds * 1_000))))))
        let pairs = Set(partners.enumerated().compactMap { index, partner in
            partner.map { Pair(new: scene.build.instances[index].meshKey, old: last.build.instances[$0].meshKey) }
        })
        let changed = pairs.filter { $0.new != $0.old }.compactMap { pair in
            scene.meshes[pair.new].flatMap { new in last.meshes[pair.old].map { (pair: pair, new: new, old: $0) } }
        }
        // The small ones first, so a large one does not use up the time of all the others.
        for change in changed.sorted(by: { ($0.new.indexCount, $0.pair.new, $0.pair.old) < ($1.new.indexCount, $1.pair.new, $1.pair.old) }) {
            guard clock.now < end else { return }
            passages[change.pair] = GPUPassage(from: change.old, to: change.new, within: end - clock.now, device: device)
        }
    }

    /// Without looking at the meshes, for a scene that was built after another one than is shown.
    init(_ scene: ModelScene, instead last: ModelScene) {
        from = last.id
        partners = Self.partners(scene, last)
    }

    /// What did not change is itself, whatever came or went beside it. The core has the rule for the rest.
    private static func partners(_ scene: ModelScene, _ last: ModelScene) -> [Int?] {
        let (new, old) = (scene.build.instances, last.build.instances)
        // What each part has as a number, the same for both scenes.
        var spots: [[Float]: UInt64] = [:]
        var kinds: [String: UInt64] = [:]
        func number<Key>(_ key: Key, in known: inout [Key: UInt64]) -> UInt64 {
            if let number = known[key] { return number }
            let number = UInt64(known.count)
            known[key] = number
            return number
        }
        var size: Float = 1
        if let bounds = scene.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) {
            size = max(simd_distance(low, high), .leastNormalMagnitude)
        }
        func marks(_ scene: ModelScene) -> [PartMark] {
            scene.build.instances.enumerated().map { index, instance in
                var (low, high) = (SIMD3<Float>.zero, SIMD3<Float>.zero)
                if let mesh = scene.meshes[instance.meshKey] {
                    let place = simd_float4x4(columnMajor: instance.transform)
                    let middle = (place * SIMD4((mesh.low + mesh.high) / 2, 1)).direction
                    let half = (mesh.high - mesh.low) / 2
                    let reach = simd_abs(place.columns.0.direction) * half.x + simd_abs(place.columns.1.direction) * half.y
                        + simd_abs(place.columns.2.direction) * half.z
                    (low, high) = (middle - reach, middle + reach)
                }
                // `nil` for what is no number or too large for one.
                func share(_ value: Float) -> Int32 { Int32(exactly: (value / size * 1_000).rounded()) ?? 0 }
                return PartMark(
                    mesh: instance.meshKey, spot: number(instance.transform, in: &spots),
                    kind: number(instance.name ?? "\(instance.sourceStart ?? 0) \(instance.sourceEnd ?? 0)", in: &kinds), place: UInt32(scene.excerpt?.places[index] ?? index),
                    lowX: share(low.x), lowY: share(low.y), lowZ: share(low.z), highX: share(high.x), highY: share(high.y), highZ: share(high.z)
                )
            }
        }
        // Of parts shown alone it is their place in the whole model that counts, and how many that has.
        let isAsMany = (scene.excerpt?.count ?? new.count) == (last.excerpt?.count ?? old.count)
        return pairParts(new: marks(scene), old: marks(last), isAsMany: isAsMany).map { $0.map(Int.init) }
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
nonisolated struct GlidePath {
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
    private(set) var paths: [Int: GlidePath] = [:]
    private(set) var bends: [Int: Bend] = [:]
    /// Parts that come into view where they are.
    private(set) var arriving: Set<Int> = []
    private(set) var leaving: Leaving?
    var steps: [Step] = []
    /// How far the box around the model is from its new one.
    private var low = SIMD3<Float>.zero
    private var high = SIMD3<Float>.zero
    /// The same for the height of the grid.
    private var footing: Float = 0

    /// `nil` when nothing would be seen to move. `last` is what the picture was doing, and `gap` the seconds since a scene arrived.
    /// `before` and `now` are where a hand has parts of the old scene and of the new one. Those are there already, and a build
    /// that only says the same moves none of them.
    init?(
        to scene: ModelScene, from old: ModelScene, arrival: Arrival, last: Motion?, before held: TrialFrame? = nil, now: TrialFrame? = nil, gap: Double, fadesOnly: Bool,
        palette: Renderer.Palette, device: any MTLDevice
    ) {
        guard arrival.from == old.id, arrival.partners.count == scene.build.instances.count else { return nil }
        glide = glideStart(gap: UInt32(min(max(gap, 0), 10) * 1_000_000))
        shares = glideShares(glide: glide)
        let then = last?.shares ?? glideShares(glide: glide)
        let moment: Float = 0.001
        // Two scenes may arrive between two frames. The second starts from offsets that the first still has to get.
        steps = last?.steps ?? []
        struct Key: Hashable {
            var pair: Arrival.Pair
            var earlier: ObjectIdentifier?
            var shape: ObjectIdentifier?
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
            let end = now?.place(of: index) ?? simd_float4x4(columnMajor: instance.transform)
            var start = held?.place(of: partner) ?? simd_float4x4(columnMajor: was.transform)
            if now?.place(of: index) != nil || held?.place(of: partner) != nil && start.isNear(end) { start = end }
            let passage = arrival.passages[pair]
            // A cord that a hand has drawn with it goes on from there, and one that it has now is there already.
            let shape = held?.shapes[partner].flatMap { $0.vertices.length == new.vertices.length ? $0 : nil }
            let isDrawn = now?.shapes[index] != nil
            let isReshaped = !isDrawn && (shape == nil ? pair.new != pair.old : !fadesOnly)
            let changes = isReshaped || end != start
            if (isReshaped && passage == nil && shape == nil) || (fadesOnly && changes) || instance.mode != was.mode {
                arriving.insert(index)
                continue
            }
            gone.remove(partner)
            if isReshaped || (earlier != nil && !isDrawn && shape == nil) {
                let (known, way): (Bend?, GPUPassage?) = shape == nil ? (earlier, passage) : (nil, nil)
                let key = Key(pair: pair, earlier: known.map(ObjectIdentifier.init), shape: shape.map(ObjectIdentifier.init))
                if made[key] == nil, let offsets = device.makeBuffer(length: new.vertices.length / GPUMesh.vertexStride * 36, options: .storageModePrivate) {
                    let bend = Bend(offsets: offsets, passage: way, edges: way?.edges ?? known?.edges)
                    made[key] = bend
                    steps.append(Step(bend: bend, new: new, old: shape ?? before, earlier: known, shares: then))
                }
                bends[index] = made[key]
            }
            let path = held?.place(of: partner) == nil ? last?.paths[partner] : nil
            let (color, wasColor) = (Renderer.color(of: instance, palette: palette), Renderer.color(of: was, palette: palette))
            if path != nil || end != start || color != wasColor {
                func drawn(_ ago: Float) -> simd_float4x4 {
                    path?.transform(offset: then.offset - then.offsetChange * ago, speed: then.speed - then.speedChange * ago) ?? start
                }
                paths[index] = GlidePath(
                    from: drawn(0), before: drawn(moment), seconds: moment, to: end,
                    color: path?.color(wasColor, offset: then.offset) ?? wasColor, endColor: color
                )
            }
        }
        if !gone.isEmpty { leaving = Leaving(scene: old, motion: last, parts: gone) }
        footing = old.foot + (last?.footing ?? 0) * then.offset - scene.foot
        if let box = Self.box(of: old), let new = Self.box(of: scene) {
            low = box.low + (last?.low ?? .zero) * then.offset - new.low
            high = box.high + (last?.high ?? .zero) * then.offset - new.high
        }
        // Parts that a hand has moved are where they belong, and what goes by the size of the model still has to follow.
        let isResized = held != nil && (footing != 0 || low != .zero || high != .zero)
        guard !paths.isEmpty || !bends.isEmpty || !arriving.isEmpty || leaving != nil || isResized else { return nil }
    }

    /// Back to the scene from where a trial had its parts. `nil` when nothing was moved.
    init?(backTo scene: ModelScene, from trial: TrialFrame, palette: Renderer.Palette, device: any MTLDevice) {
        let places = trial.places
        // As long as after a single change.
        glide = glideStart(gap: .max)
        shares = glideShares(glide: glide)
        guard places.count == scene.build.instances.count else { return nil }
        for (index, instance) in scene.build.instances.enumerated() {
            let end = simd_float4x4(columnMajor: instance.transform)
            if let old = trial.shapes[index], let new = scene.meshes[instance.meshKey],
               let offsets = device.makeBuffer(length: new.vertices.length / GPUMesh.vertexStride * 36, options: .storageModePrivate) {
                let bend = Bend(offsets: offsets, passage: nil, edges: nil)
                bends[index] = bend
                steps.append(Step(bend: bend, new: new, old: old, earlier: nil, shares: shares))
            }
            guard trial.only == nil ? places[index] != end : !places[index].isNear(end) else { continue }
            let color = Renderer.color(of: instance, palette: palette)
            paths[index] = GlidePath(from: places[index], before: places[index], seconds: 1, to: end, color: color, endColor: color)
        }
        guard !paths.isEmpty || !bends.isEmpty else { return nil }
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

    /// Whether a part is not simply where it belongs, as it is.
    func moves(_ index: Int) -> Bool { paths[index] != nil || bends[index] != nil || arriving.contains(index) }

    /// How much of what arrives is there. The rest is still what leaves.
    var arrived: Float { 1 - shares.offset }

    func box(low: SIMD3<Float>, high: SIMD3<Float>) -> (low: SIMD3<Float>, high: SIMD3<Float>) {
        (low + self.low * shares.offset, high + self.high * shares.offset)
    }

    /// Where the grid is on its way to this height.
    func foot(_ foot: Float) -> Float { foot + footing * shares.offset }

    private static func box(of scene: ModelScene) -> (low: SIMD3<Float>, high: SIMD3<Float>)? {
        guard let bounds = scene.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { return nil }
        return (low, high)
    }
}

nonisolated extension SIMD4<Float> {
    /// Without its last number.
    var direction: SIMD3<Float> { SIMD3(x, y, z) }
}
