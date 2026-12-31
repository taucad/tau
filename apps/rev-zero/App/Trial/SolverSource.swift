import Foundation
import RevZeroCore
import simd

/// Frames from the core's solver (`core/src/trial_host.rs`).
actor SolverSource: TrialSource {
    /// A frame takes as long as it takes. On a thread of its own it holds up nobody else.
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.trial", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private let model: @MainActor @Sendable () async -> TrialModel
    private var run: TrialRun?
    /// The mesh of each part as the scene has it, or a finer one where the part is soft.
    private var meshes: [GPUMesh?] = []

    init(_ model: @escaping @MainActor @Sendable () async -> TrialModel) { self.model = model }

    func read(_ scene: ModelScene) async throws -> TrialReading {
        let model = await model()
        try Task.checkCancellation()
        let run = try TrialRun(files: model.files, things: model.things, instances: scene.build.instances)
        self.run = run
        meshes = scene.build.instances.map { scene.meshes[$0.meshKey] }
        for skin in run.takeSkins() {
            let part = Int(skin.part)
            meshes[part] = meshes[part].flatMap { GPUMesh(skin.mesh, device: $0.vertices.device) }
        }
        return TrialReading(isLoose: run.loose())
    }

    func next() async throws -> TrialFrame {
        guard let run else { throw CancellationError() }
        let moment = try run.next()
        let size = MemoryLayout<simd_float4x4>.size
        let places = moment.places.withUnsafeBytes { bytes in
            stride(from: 0, to: bytes.count, by: size).map { bytes.loadUnaligned(fromByteOffset: $0, as: simd_float4x4.self) }
        }
        var shapes: [Int: GPUMesh] = [:]
        for shape in moment.shapes {
            let part = Int(shape.part)
            shapes[part] = meshes[part].flatMap { GPUMesh($0, vertices: shape.vertices, edges: shape.edges) }
        }
        return TrialFrame(places: places, shapes: shapes, force: moment.force, most: moment.most, isAtEnd: moment.isAtEnd, way: moment.way, isStill: moment.isStill, hasMoved: moment.hasMoved, says: moment.says)
    }

    func hold(_ hand: TrialHand?) async {
        guard let hand else { run?.letGo(); return }
        run?.hold(part: UInt32(hand.part), point: Self.numbers(hand.point), target: Self.numbers(hand.target))
    }

    func slide(_ name: String, to value: Double) async { run?.slide(name: name, to: value) }

    func look(at part: Int?) async -> TrialWay? { run?.look(part: part.map { UInt32($0) }) }

    func press(_ press: TrialPress) async {
        run?.press(part: UInt32(press.part), point: Self.numbers(press.point), towards: press.towards, newtons: press.newtons)
    }

    func pressed() async -> String? { run?.pressed() }

    private static func numbers(_ point: SIMD3<Float>) -> [Double] { [Double(point.x), Double(point.y), Double(point.z)] }

    func kept(in frame: TrialFrame) async -> TrialKept {
        run?.kept(places: frame.places.withUnsafeBytes { Data($0) }) ?? TrialKept(changes: [], broken: [], bent: [])
    }
}

/// What a trial is made from: the files as they are in the view in front, and what stands in the scene.
nonisolated struct TrialModel: Sendable {
    var files: [ProjectFile]
    var things: [TrialThing]
}
