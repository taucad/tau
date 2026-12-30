import Foundation
import Metal
import RevZeroCore
import simd

/// One field of a result, ready to be drawn on the scene it was worked out for.
nonisolated final class FieldPaint: Sendable {
    /// One placed part. Two copies of one mesh have a value of their own at each point.
    final class Part: Sendable {
        let mesh: UInt64
        /// What is drawn in place of it.
        let surface: GPUMesh
        // Written once, here, before anyone else can see them, and only read after that.
        nonisolated(unsafe) let values: any MTLBuffer // lint: allow never written after init
        /// Laid out like `Bend` in Shaders.metal.
        nonisolated(unsafe) let moves: (any MTLBuffer)? // lint: allow never written after init
        /// For each end of an edge, a vertex at the same point.
        nonisolated(unsafe) let edges: (any MTLBuffer)? // lint: allow never written after init

        init(mesh: UInt64, surface: GPUMesh, values: any MTLBuffer, moves: (any MTLBuffer)?, edges: (any MTLBuffer)?) {
            (self.mesh, self.surface, self.values, self.moves, self.edges) = (mesh, surface, values, moves, edges)
        }

        func value(_ index: UInt32) -> Float { values.contents().load(fromByteOffset: Int(index) * 4, as: Float.self) }

        func move(_ index: UInt32) -> SIMD3<Float> {
            guard let moves else { return .zero }
            let at = moves.contents().advanced(by: Int(index) * FieldPaint.moveStride).assumingMemoryBound(to: Float.self)
            return SIMD3(at[0], at[1], at[2])
        }
    }

    /// A value at a point of the model, which stays with it when the model bends.
    struct Spot: Sendable, Equatable {
        var value: Double
        var point: SIMD3<Float>
        /// How far the point moves, in the scene.
        var move = SIMD3<Float>.zero

        func place(enlarged by: Float) -> SIMD3<Float> { point + move * by }
    }

    let field: CheckField
    let parts: [Part?]
    /// The value as a share of the scale, and whether there is one.
    nonisolated(unsafe) let inside: (any MTLTexture)? // lint: allow never written after init
    let legend: Legend
    /// How much larger bending is drawn when it is drawn larger.
    let enlarged: UInt32
    let worst: Spot?

    static let moveStride = 36

    var hasSurface: Bool { parts.contains { $0 != nil } }
    var bends: Bool { parts.contains { $0?.moves != nil } }
    /// The value of a line of the scale.
    func line(_ place: Int) -> Double { Double(Int(legend.first) + place * Int(legend.step)) * unit }
    private var unit: Double { pow(10, Double(legend.tens)) }

    /// `nil` when there is nothing to tell apart: the same value everywhere, or none at all.
    init?(_ field: CheckField, of meshes: [UInt64: GPUMesh], finding: CheckFinding?, on scene: ModelScene, device: any MTLDevice) {
        var low = Float.infinity, high = -Float.infinity
        func see(_ value: Float) { if value.isFinite { (low, high) = (min(low, value), max(high, value)) } }
        for part in field.parts { part.onSurface.withUnsafeBytes { $0.bindMemory(to: Float.self).forEach(see) } }
        field.inside?.values.forEach(see)
        let top = min(Double(high), field.top ?? .infinity)
        guard low <= high, let legend = RevZeroCore.legend(low: Double(low), high: top) else { return nil }
        self.field = field
        self.legend = legend

        // How far the farthest point moves, beside the size of the whole.
        var farthest: Float = 0
        parts = scene.build.instances.enumerated().map { index, instance -> Part? in
            guard field.parts.indices.contains(index), let mesh = meshes[instance.meshKey] ?? scene.meshes[instance.meshKey] else { return nil }
            let part = field.parts[index], count = mesh.vertices.length / GPUMesh.vertexStride
            // One that does not fit its mesh would colour the wrong points.
            guard part.onSurface.count == count * 4, let values = Self.buffer(part.onSurface, device) else { return nil }
            guard let moves = part.moves, moves.count == count * 12 else { return Part(mesh: instance.meshKey, surface: mesh, values: values, moves: nil, edges: nil) }
            var bends = Data(count: count * Self.moveStride)
            let place = simd_float4x4(columnMajor: instance.transform)
            bends.withUnsafeMutableBytes { out in
                moves.withUnsafeBytes { bytes in
                    let numbers = bytes.bindMemory(to: Float.self)
                    for point in 0..<count {
                        var move = SIMD3(numbers[point * 3], numbers[point * 3 + 1], numbers[point * 3 + 2])
                        if !(length(move) < .infinity) { move = .zero }
                        farthest = max(farthest, length((place * SIMD4(move, 0)).direction))
                        for axis in 0..<3 { out.storeBytes(of: move[axis], toByteOffset: point * Self.moveStride + axis * 4, as: Float.self) }
                    }
                }
            }
            return Part(mesh: instance.meshKey, surface: mesh, values: values, moves: Self.buffer(bends, device), edges: Self.ends(of: mesh).flatMap { Self.buffer($0, device) })
        }
        var size: Float = 0
        if let bounds = scene.build.bounds, let from = SIMD3<Float>(bounds.min), let to = SIMD3<Float>(bounds.max) { size = simd_distance(from, to) }
        // In hundred-thousandths of a millimetre up to 42 m, which is finer than any bending that is worth a look.
        func units(_ millimetres: Float) -> UInt32 { UInt32(clamping: Int(min(Double(millimetres) * 1e5, 4e9))) }
        enlarged = bendEnlarged(moves: units(farthest), size: units(size))
        inside = field.inside.flatMap { Self.texture($0, legend: legend, device) }
        guard let finding, let at = finding.at else {
            worst = nil
            return
        }
        let near = Self.nearest(to: at, on: scene, parts: parts)
        worst = Spot(value: finding.value, point: near?.point ?? at, move: near?.move ?? .zero)
    }

    @concurrent static func make(
        _ field: CheckField, of meshes: [UInt64: GPUMesh], finding: CheckFinding?, on scene: ModelScene, device: any MTLDevice
    ) async -> FieldPaint? {
        FieldPaint(field, of: meshes, finding: finding, on: scene, device: device)
    }

    /// Whether this belongs on an instance that is drawn, which may be one of some that are shown alone.
    func part(_ index: Int, of scene: ModelScene) -> Part? {
        let place = scene.excerpt?.places[index] ?? index
        guard parts.indices.contains(place), let part = parts[place], part.mesh == scene.build.instances[index].meshKey else { return nil }
        return part
    }

    // MARK: - What the GPU gets

    private static func buffer(_ data: Data, _ device: any MTLDevice) -> (any MTLBuffer)? {
        data.withUnsafeBytes { bytes in bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) } }
    }

    /// An edge has points of its own, at the same places as some of the surface's.
    private static func ends(of mesh: GPUMesh) -> Data? {
        guard let edges = mesh.edges else { return nil }
        let points = mesh.vertices.contents(), count = mesh.vertices.length / GPUMesh.vertexStride
        func point(_ start: UnsafeMutableRawPointer, _ at: Int) -> SIMD3<Float> {
            let base = start.advanced(by: at).assumingMemoryBound(to: Float.self)
            return SIMD3(base[0], base[1], base[2])
        }
        var known: [SIMD3<Float>: UInt32] = Dictionary(minimumCapacity: count)
        for index in 0..<count { known[point(points, index * GPUMesh.vertexStride)] = UInt32(index) }
        var ends: [UInt32] = []
        ends.reserveCapacity(mesh.edgeCount * 2)
        for end in 0..<mesh.edgeCount * 2 {
            // Without its point a line would stay behind while the surface moves, so then there are none.
            guard let index = known[point(edges.contents(), end * 12)] else { return nil }
            ends.append(index)
        }
        return ends.withUnsafeBytes { Data($0) }
    }

    private static func texture(_ inside: CheckField.Inside, legend: Legend, _ device: any MTLDevice) -> (any MTLTexture)? {
        let (across, deep, high) = (inside.cells.x, inside.cells.y, inside.cells.z)
        guard min(across, deep, high) > 0, max(across, deep, high) <= 2_048, inside.values.count == across * deep * high else { return nil }
        let descriptor = MTLTextureDescriptor()
        descriptor.textureType = .type3D
        // The coarsest number that every iPhone also blends between two cubes.
        descriptor.pixelFormat = .rg16Float
        (descriptor.width, descriptor.height, descriptor.depth) = (across, deep, high)
        descriptor.usage = .shaderRead
        descriptor.storageMode = .shared
        guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
        let unit = pow(10, Float(legend.tens)), first = Float(legend.first) * unit, range = Float(Int(legend.bands) * Int(legend.step)) * unit
        let texels = inside.values.map { value -> SIMD2<Float16> in value.isFinite ? [Float16(min(max((value - first) / range, 0), 1)), 1] : [0, 0] }
        texels.withUnsafeBytes { bytes in
            guard let base = bytes.baseAddress else { return }
            texture.replace(
                region: MTLRegionMake3D(0, 0, 0, across, deep, high), mipmapLevel: 0, slice: 0, withBytes: base,
                bytesPerRow: across * 4, bytesPerImage: across * deep * 4
            )
        }
        return texture
    }

    // MARK: - Reading a value

    private static func corner(_ mesh: GPUMesh, _ index: UInt32) -> SIMD3<Float> {
        let base = mesh.vertices.contents().advanced(by: Int(index) * GPUMesh.vertexStride).assumingMemoryBound(to: Float.self)
        return SIMD3(base[0], base[1], base[2])
    }

    private static func nearest(to point: SIMD3<Float>, on scene: ModelScene, parts: [Part?]) -> (point: SIMD3<Float>, move: SIMD3<Float>)? {
        var best: (distance: Float, point: SIMD3<Float>, move: SIMD3<Float>)?
        for (index, instance) in scene.build.instances.enumerated() {
            guard let part = parts[index] else { continue }
            let mesh = part.surface
            let place = simd_float4x4(columnMajor: instance.transform)
            for vertex in 0..<UInt32(mesh.vertices.length / GPUMesh.vertexStride) {
                let at = (place * SIMD4(corner(mesh, vertex), 1)).direction, distance = simd_distance_squared(at, point)
                if distance < best?.distance ?? .infinity { best = (distance, at, (place * SIMD4(part.move(vertex), 0)).direction) }
            }
        }
        return best.map { ($0.point, $0.move) }
    }

    /// The value where a ray meets what is drawn: the surface as it is bent, or the face of a cut.
    func read(origin: SIMD3<Float>, direction: SIMD3<Float>, on scene: ModelScene, enlarged by: Float, cut: SIMD4<Float>?) -> Spot? {
        // On the near side of a cut nothing is drawn.
        var least: Float = 0
        if let cut {
            let normal = cut.direction, slope = dot(direction, normal), height = cut.w - dot(origin, normal)
            if height < 0 {
                guard slope < 0 else { return nil }
                least = height / slope
                let point = origin + direction * least
                if let value = value(at: point) { return Spot(value: Double(value), point: point) }
            }
        }
        var nearest: (distance: Float, spot: Spot)?
        for (index, instance) in scene.build.instances.enumerated() where instance.mode != .background {
            guard let part = part(index, of: scene) else { continue }
            let mesh = part.surface
            let place = simd_float4x4(columnMajor: instance.transform), inverse = place.inverse
            let from = (inverse * SIMD4(origin, 1)).direction, along = (inverse * SIMD4(direction, 0)).direction
            let corners = mesh.indices.contents().bindMemory(to: UInt32.self, capacity: mesh.indexCount)
            for triangle in stride(from: 0, to: mesh.indexCount - 2, by: 3) {
                let ends = (corners[triangle], corners[triangle + 1], corners[triangle + 2])
                let a = Self.corner(mesh, ends.0) + part.move(ends.0) * by
                let ab = Self.corner(mesh, ends.1) + part.move(ends.1) * by - a, ac = Self.corner(mesh, ends.2) + part.move(ends.2) * by - a
                let p = cross(along, ac), determinant = dot(ab, p)
                guard abs(determinant) > 1e-12 else { continue }
                let t = from - a, u = dot(t, p) / determinant
                guard u >= 0, u <= 1 else { continue }
                let q = cross(t, ab), v = dot(along, q) / determinant
                guard v >= 0, u + v <= 1 else { continue }
                let distance = dot(ac, q) / determinant
                guard distance > least, distance < nearest?.distance ?? .infinity else { continue }
                func mixed(_ of: (UInt32) -> SIMD3<Float>) -> SIMD3<Float> { of(ends.0) * (1 - u - v) + of(ends.1) * u + of(ends.2) * v }
                let value = part.value(ends.0) * (1 - u - v) + part.value(ends.1) * u + part.value(ends.2) * v
                guard value.isFinite else { continue }
                let point = mixed { Self.corner(mesh, $0) }, move = mixed(part.move)
                nearest = (distance, Spot(value: Double(value), point: (place * SIMD4(point, 1)).direction, move: (place * SIMD4(move, 0)).direction))
            }
        }
        return nearest?.spot
    }

    /// Whether something is between the eye and a point of what is drawn, or the point is in the half that is cut away.
    func hides(_ point: SIMD3<Float>, from origin: SIMD3<Float>, on scene: ModelScene, enlarged by: Float, cut: SIMD4<Float>?, size: Float) -> Bool {
        if let cut, dot(point, cut.direction) > cut.w + 1e-3 { return true }
        guard let first = read(origin: origin, direction: normalize(point - origin), on: scene, enlarged: by, cut: cut) else { return false }
        // A little nearer is still the same place on a surface that is made of flat pieces.
        return simd_distance(first.place(enlarged: by), origin) < simd_distance(point, origin) - 0.01 * size
    }

    /// Of the cube that a point is in.
    private func value(at point: SIMD3<Float>) -> Float? {
        guard let inside = field.inside, inside.side > 0 else { return nil }
        let cells = inside.size / inside.side, place = inside.share(of: point) * cells
        guard all(place .>= 0), all(place .< cells) else { return nil }
        let cell = Int(place.x) + inside.cells.x * (Int(place.y) + inside.cells.y * Int(place.z))
        guard inside.values.indices.contains(cell), inside.values[cell].isFinite else { return nil }
        return inside.values[cell]
    }
}
