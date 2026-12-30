import Metal
import RevZeroCore
import simd

/// One part's triangles and feature edges in buffers both the CPU and GPU can read.
nonisolated final class GPUMesh: Sendable {
    // Written once, here, before anyone else can see them, and only read after that.
    nonisolated(unsafe) let vertices: any MTLBuffer // lint: allow never written after init
    nonisolated(unsafe) let indices: any MTLBuffer // lint: allow never written after init
    nonisolated(unsafe) let edges: (any MTLBuffer)? // lint: allow never written after init
    let indexCount: Int
    let edgeCount: Int
    let byteCount: Int
    let low: SIMD3<Float>
    let high: SIMD3<Float>

    static let vertexStride = 24

    convenience init?(_ mesh: PartMesh, device: any MTLDevice) {
        guard let indices = Self.buffer(mesh.indices, device) else { return nil }
        self.init(vertices: mesh.vertices, edges: mesh.edges, indices: indices, device: device)
    }

    /// Another mesh with its points somewhere else. Both have the same triangles, in one buffer.
    convenience init?(_ mesh: GPUMesh, vertices: Data, edges: Data) {
        guard vertices.count == mesh.vertices.length else { return nil }
        self.init(vertices: vertices, edges: edges, indices: mesh.indices, device: mesh.vertices.device)
    }

    private static func buffer(_ data: Data, _ device: any MTLDevice) -> (any MTLBuffer)? {
        data.withUnsafeBytes { bytes in
            bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
        }
    }

    private init?(vertices data: Data, edges lines: Data, indices: any MTLBuffer, device: any MTLDevice) {
        guard let vertices = Self.buffer(data, device) else { return nil }
        self.vertices = vertices
        self.indices = indices
        edges = Self.buffer(lines, device)
        indexCount = indices.length / 4
        edgeCount = edges == nil ? 0 : lines.count / 24
        byteCount = data.count + indices.length + lines.count
        var low = SIMD3<Float>(repeating: .infinity)
        var high = -low
        data.withUnsafeBytes { bytes in
            for offset in stride(from: 0, to: bytes.count, by: Self.vertexStride) {
                let point = SIMD3<Float>(
                    bytes.loadUnaligned(fromByteOffset: offset, as: Float.self),
                    bytes.loadUnaligned(fromByteOffset: offset + 4, as: Float.self),
                    bytes.loadUnaligned(fromByteOffset: offset + 8, as: Float.self)
                )
                low = simd_min(low, point)
                high = simd_max(high, point)
            }
        }
        self.low = low
        self.high = high
    }

    /// Distance along a ray to the nearest triangle, both in the mesh's own space.
    func hit(origin: SIMD3<Float>, direction: SIMD3<Float>) -> Float? {
        guard meets(origin: origin, direction: direction) != nil else { return nil }
        let points = vertices.contents()
        let index = indices.contents().bindMemory(to: UInt32.self, capacity: indexCount)
        func point(_ i: UInt32) -> SIMD3<Float> {
            let base = points.advanced(by: Int(i) * Self.vertexStride).assumingMemoryBound(to: Float.self)
            return SIMD3(base[0], base[1], base[2])
        }
        var nearest: Float?
        for triangle in stride(from: 0, to: indexCount - 2, by: 3) {
            let a = point(index[triangle])
            let ab = point(index[triangle + 1]) - a
            let ac = point(index[triangle + 2]) - a
            let p = cross(direction, ac)
            let determinant = dot(ab, p)
            guard abs(determinant) > 1e-12 else { continue }
            let t = origin - a
            let u = dot(t, p) / determinant
            guard u >= 0, u <= 1 else { continue }
            let q = cross(t, ab)
            let v = dot(direction, q) / determinant
            guard v >= 0, u + v <= 1 else { continue }
            let distance = dot(ac, q) / determinant
            if distance > 0, distance < nearest ?? .infinity { nearest = distance }
        }
        return nearest
    }

    /// How far along a ray the box around the mesh begins, 0 from inside it, or `nil` when the ray misses it.
    func meets(origin: SIMD3<Float>, direction: SIMD3<Float>) -> Float? {
        let a = (low - origin) / direction
        let b = (high - origin) / direction
        let near = simd_min(a, b).max()
        let far = simd_max(a, b).min()
        // A ray parallel to a flat part gives NaN; let the triangles decide.
        guard !(near > far), !(far < 0) else { return nil }
        return near > 0 ? near : 0
    }
}
