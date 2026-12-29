import Foundation
import Metal
import RevZeroCore
import simd

/// What an analysis of a model found. It has the shape of `Outcome` in the core's studies.
nonisolated struct CheckOutcome: Sendable {
    /// What was asked, in the person's words: "300 N on the shelf".
    var name: String
    var findings: [CheckFinding]
    var fields: [CheckField]
    /// The parts' meshes as they were looked at, by `meshKey`: with points close enough together for colours and bending.
    /// One that is missing was looked at as the scene has it.
    var meshes: [UInt64: GPUMesh] = [:]
    /// What had to be taken for granted, a sentence each.
    var assumed: [String]
}

/// One number.
nonisolated struct CheckFinding: Sendable {
    var name: String
    var value: Double
    var unit: String
    /// How far it can be from the true value, as a share of it. `nil` when nobody knows.
    var off: Double?
    var limit: (side: LimitSide, value: Double)?
    /// Where in the scene, in millimetres.
    var at: SIMD3<Float>?

    var verdict: Met? { limit.map { met(value: value, off: off, side: $0.side, limit: $0.value) } }
}

/// One quantity all over the model. The finding with the same name is its worst spot.
nonisolated struct CheckField: Sendable {
    struct Part: Sendable {
        /// A little-endian `Float` for each point of the mesh that was looked at.
        var onSurface: Data
        /// Three for each point: how far it moves, in the part's own millimetres.
        var moves: Data?
    }

    /// The same on a grid of cubes, in the scene's millimetres. A cut shows it, and so does what flows round a model. There
    /// is no number where there is nothing.
    struct Inside: Sendable {
        var cells: SIMD3<Int>
        var side: Float
        var origin: SIMD3<Float>
        var values: [Float]
    }

    var name: String
    var unit: String
    /// In the order of the scene's instances. None for what only goes on around the model.
    var parts: [Part]
    var inside: Inside?
    /// Where the scale ends, when single spots are far above everything else.
    var top: Double?
}

nonisolated extension GPUMesh {
    /// The same surface with a point at least every so many millimetres.
    func finer(longest: Double) -> GPUMesh? {
        func bytes(_ buffer: (any MTLBuffer)?) -> Data { buffer.map { Data(bytes: $0.contents(), count: $0.length) } ?? Data() }
        let mesh = PartMesh(vertices: bytes(vertices), indices: bytes(indices), edges: bytes(edges), triangleCount: UInt32(indexCount / 3))
        return GPUMesh(fineMesh(mesh: mesh, longest: longest), device: vertices.device)
    }
}

/// What works a check out, off the main thread. Each check has its own, which goes when the result does.
nonisolated protocol CheckSource: Sendable {
    /// It throws a sentence for people when the model cannot be checked, and stops soon when its task is cancelled.
    func check(_ scene: ModelScene) async throws -> CheckOutcome
}
