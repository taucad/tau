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
    /// What its record is made of. `nil` when no study of the project was asked.
    var answer: StudyAnswer?
}

/// A study and what came out of it.
nonisolated struct StudyAnswer: Sendable {
    /// With the name of what the result was worked out from.
    var asked: AskedStudy
    var result: TestResult

    static let file = "study.json"

    /// The whole record, to lie beside a report.
    func record(version: String?) throws -> ReportDraft.File {
        .init(name: Self.file, data: Data(try studyRecord(asked: asked, result: result, version: version).utf8))
    }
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

/// One quantity all over the model.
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
    /// The finding that is its worst spot, where that has a name of its own: "Hottest" for a temperature.
    var most: String?
    var unit: String
    /// In the order of the scene's instances. None for what only goes on around the model.
    var parts: [Part]
    var inside: Inside?
    /// Where the scale ends, when single spots are far above everything else.
    var top: Double?

    func amount(_ value: Double) -> String { "\(value.formatted(.number.precision(.significantDigits(1...3)))) \(unit)" }

    func worst(in outcome: CheckOutcome) -> CheckFinding? { outcome.findings.first { $0.name == most ?? name } }
}

nonisolated extension GPUMesh {
    /// The mesh as the core gave it.
    func read() -> PartMesh {
        func bytes(_ buffer: (any MTLBuffer)?) -> Data { buffer.map { Data(bytes: $0.contents(), count: $0.length) } ?? Data() }
        return PartMesh(vertices: bytes(vertices), indices: bytes(indices), edges: bytes(edges), triangleCount: UInt32(indexCount / 3))
    }

    /// The same surface with a point at least every so many millimetres.
    func finer(longest: Double) -> GPUMesh? { GPUMesh(fineMesh(mesh: read(), longest: longest), device: vertices.device) }
}

/// What works a check out, off the main thread. Each check has its own, which goes when the result does.
nonisolated protocol CheckSource: Sendable {
    /// It throws a sentence for people when the model cannot be checked, and stops soon when its task is cancelled.
    func check(_ scene: ModelScene) async throws -> CheckOutcome
}

// MARK: - The core's answer to a study, as the view shows it

nonisolated extension CheckOutcome {
    /// `looked` are the parts of the scene that the study was given, in the order of its fields. The others stay plain.
    /// Takes a moment for a large model, so not on the main thread.
    init(_ outcome: StudyOutcome, name: String, of scene: ModelScene, looked: [Int], answer: StudyAnswer?) {
        let instances = scene.build.instances
        self.name = name
        found = outcome.found
        assumed = outcome.assumed
        self.answer = answer
        findings = outcome.findings.map(CheckFinding.init)
        fields = outcome.fields.map { CheckField($0, instances: instances, looked: looked) }
        for key in Set(looked.map { instances[$0].meshKey }) { meshes[key] = scene.meshes[key]?.finer(longest: outcome.longest) }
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
    init(_ field: StudyField, instances: [Instance], looked: [Int]) {
        name = studyFieldTitle(word: field.name, mix: field.mix)
        most = studyTitle(word: field.name, mix: field.mix)
        unit = studyUnitSign(unit: field.unit)
        top = field.top
        func last(_ data: Data) -> Data { Data(data.suffix(Int(lastMoment(bytes: UInt32(clamping: data.count), moments: field.frames)))) }
        parts = instances.map { _ in Part(onSurface: Data()) }
        for (part, index) in zip(field.parts, looked) {
            parts[index] = Part(onSurface: last(part.onSurface), moves: part.moves.map { movesInPart(moves: last($0), place: instances[index].transform) })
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

/// A question about the model that the project keeps in its `studies` folder.
nonisolated struct ProjectStudy: Identifiable, Sendable {
    static let folder = "studies/"

    var path: String
    var name: String
    /// None for a file that is no study. Asking it says why.
    var study: Result<Study, any Error>

    var id: String { path }
    var kind: StudyKind? { try? study.get().kind }

    init(path: String, text: Data?) {
        self.path = path
        study = Result { try studyFromJson(text: String(decoding: text ?? Data(), as: UTF8.self)) }
        name = (try? study.get().name) ?? String(path.dropFirst(Self.folder.count))
    }

    /// Whether a file of the project is one.
    static func isStudy(_ path: String) -> Bool { path.hasPrefix(folder) && path.hasSuffix(".json") }
}

nonisolated extension StudyDesk {
    /// With the graphics processor for what is large enough, where there is one. Its answers have to be asked for on a thread
    /// that may wait.
    static func onDevice(_ help: FieldHelper? = MTLCreateSystemDefaultDevice().flatMap(FieldHelper.init)) -> StudyDesk {
        let bytes = memoryPlan(available: UInt64(EngineHost.available)).engineCacheBytes
        guard let help else { return StudyDesk(bytes: bytes) }
        return .helped(bytes: bytes, help: help)
    }
}

/// Answers from the core (`core/src/study/desk.rs`).
actor StudySource: CheckSource {
    /// An answer takes seconds. On a thread of its own it holds up nobody else.
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.study", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private let desk: StudyDesk
    private let asked: ProjectStudy

    init(_ asked: ProjectStudy, at desk: StudyDesk) { (self.asked, self.desk) = (asked, desk) }

    func check(_ scene: ModelScene) async throws -> CheckOutcome {
        let study = try asked.study.get(), (looked, parts) = try StudyPlacedPart.looked(at: scene)
        try Task.checkCancellation()
        let start = ContinuousClock.now
        let outcome = try await withTaskCancellationHandler { try desk.answer(study: study, parts: parts) } onCancel: { [desk] in desk.stop() }
        try Task.checkCancellation()
        let took = (ContinuousClock.now - start) / .milliseconds(1)
        let result = studyResult(outcome: outcome, when: UInt64(Date.now.timeIntervalSince1970), tookMilliseconds: UInt32(took))
        let answer = desk.reads(study: study, parts: parts).map { StudyAnswer(asked: AskedStudy(file: asked.path, study: study, reads: $0), result: result) }
        return CheckOutcome(outcome, name: study.name, of: scene, looked: looked, answer: answer)
    }
}

nonisolated extension StudyPlacedPart {
    /// Real things beside the model and parts that are only hinted at are not what is asked about.
    static func places(in scene: ModelScene) -> [Int] {
        scene.build.instances.indices.filter { scene.build.instances[$0].beside == nil && scene.build.instances[$0].mode != .background }
    }

    /// What a study is asked about, and the places of those parts among the scene's instances. Copies what is drawn, so not on the
    /// main thread.
    static func looked(at scene: ModelScene) throws -> (places: [Int], parts: [StudyPlacedPart]) {
        let looked = places(in: scene)
        // Alike parts share one mesh.
        var meshes: [UInt64: PartMesh] = [:]
        var parts = try looked.map { index in
            let instance = scene.build.instances[index]
            guard let mesh = meshes[instance.meshKey] ?? scene.meshes[instance.meshKey]?.read() else { throw StudyFault.Problems(problems: ["A part of the model could not be read."]) }
            meshes[instance.meshKey] = mesh
            return StudyPlacedPart(mesh: mesh, transform: instance.transform, name: instance.name, material: instance.material, circuits: [])
        }
        if !parts.isEmpty { parts[0].circuits = scene.build.circuits }
        return (looked, parts)
    }
}
