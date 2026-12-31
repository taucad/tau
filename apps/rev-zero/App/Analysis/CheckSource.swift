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
    /// What came out that no number says, such as that it breaks, a sentence each.
    var found: [String] = []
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
    /// The least and the most it can be, where the two sides differ. Then the value in the middle is not shown.
    var range: ClosedRange<Double>?
    var limit: (side: LimitSide, value: Double)?
    /// Where in the scene, in millimetres.
    var at: SIMD3<Float>?

    /// With its unit. What is known as a range is said as one.
    var amount: String {
        func number(_ value: Double) -> String { value.formatted(.number.precision(.significantDigits(1...3))) }
        return "\(range.map { "\(number($0.lowerBound)) to \(number($0.upperBound))" } ?? number(value)) \(unit)"
    }

    var verdict: StudyMet? {
        limit.map { limit in
            guard let range else { return met(value: value, off: off, side: limit.side, limit: limit.value) }
            return within(least: range.lowerBound, most: range.upperBound, side: limit.side, limit: limit.value)
        }
    }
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
        /// The low corner of the grid.
        var origin: SIMD3<Float>
        var values: [Float]
        /// From the grid's axes to the scene's, about `origin`. The grid of a flow lies along the wind.
        var turn = simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)

        var size: SIMD3<Float> { SIMD3(Float(cells.x), Float(cells.y), Float(cells.z)) * side }
        /// The grid's box in the scene.
        var corners: [SIMD3<Float>] {
            (0..<8).map { corner in point(at: SIMD3(corner & 1 == 0 ? 0 : 1, corner & 2 == 0 ? 0 : 1, corner & 4 == 0 ? 0 : 1)) }
        }
        /// From shares of the grid, 0 to 1 along each axis, to the scene and back.
        func point(at share: SIMD3<Float>) -> SIMD3<Float> { origin + turn.act(share * size) }
        func share(of point: SIMD3<Float>) -> SIMD3<Float> { turn.inverse.act(point - origin) / size }
    }

    var name: String
    var unit: String
    /// In the order of the scene's instances. None for what only goes on around the model.
    var parts: [Part]
    var inside: Inside?
    /// Where the scale ends, when single spots are far above everything else.
    var top: Double?

    func amount(_ value: Double) -> String { "\(value.formatted(.number.precision(.significantDigits(1...3)))) \(unit)" }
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

// MARK: - The core's answer to a study, as the view shows it

nonisolated extension CheckOutcome {
    /// `scene` is the model that was looked at. Takes a moment for a large one, so not on the main thread.
    init(_ outcome: StudyOutcome, name: String, of scene: ModelScene) {
        let instances = scene.build.instances
        self.name = name
        found = outcome.found
        assumed = outcome.assumed
        findings = outcome.findings.map(CheckFinding.init)
        fields = outcome.fields.map { CheckField($0, instances: instances) }
        for key in Set(instances.map(\.meshKey)) { meshes[key] = scene.meshes[key]?.finer(longest: outcome.longest) }
    }
}

nonisolated private extension CheckFinding {
    init(_ finding: StudyFinding) {
        name = studyTitle(word: finding.name, mix: finding.mix)
        value = finding.value
        unit = studyUnitSign(unit: finding.unit)
        off = offInAll(solver: finding.off.solver, grid: finding.off.grid)
        range = finding.range.flatMap { $0.lowest <= $0.highest ? $0.lowest...$0.highest : nil }
        limit = finding.limit.map { ($0.bound == .above ? .above : .below, $0.value) }
        at = finding.at.map(SIMD3<Float>.init)
    }
}

nonisolated private extension CheckField {
    init(_ field: StudyField, instances: [Instance]) {
        name = studyTitle(word: field.name, mix: field.mix)
        unit = studyUnitSign(unit: field.unit)
        top = field.top
        func last(_ data: Data) -> Data { Data(data.suffix(Int(lastMoment(bytes: UInt32(clamping: data.count), moments: field.frames)))) }
        parts = zip(field.parts, instances).map { part, instance in
            Part(onSurface: last(part.onSurface), moves: part.moves.map { movesInPart(moves: last($0), place: instance.transform) })
        }
        inside = field.inside.map { inside in
            let turn = inside.turn.map { simd_quatf(ix: Float($0.x), iy: Float($0.y), iz: Float($0.z), r: Float($0.w)) }
            return Inside(
                cells: SIMD3(Int(inside.across), Int(inside.deep), Int(inside.high)), side: Float(inside.side), origin: SIMD3(inside.origin),
                values: last(inside.values).withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }, turn: turn ?? simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
            )
        }
    }
}

nonisolated private extension SIMD3<Float> {
    init(_ spot: StudySpot) { self.init(Float(spot.x), Float(spot.y), Float(spot.z)) }
}
