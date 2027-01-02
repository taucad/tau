import Metal
import RealityKit
import RevZeroCore
import simd

/// The model in the room on its way from one build to the next (Viewer/Motion.swift). RealityKit draws meshes and knows
/// no offsets, so for each picture the GPU writes the points where they are now into meshes that last as long as the
/// glide. After it the model has its exact meshes again.
final class RoomGlide {
    let motion: Motion
    /// Copies of parts that the new scene has no match for, where they were seen last.
    var leaving: [ModelEntity] = []
    /// How far the model's origin was from its new place, and its size from its new one.
    var lean = SIMD3<Float>.zero
    var growth = SIMD3<Float>.zero
    /// How far the middle of its foot was from its new place, in the model's millimetres.
    var drift = SIMD3<Float>.zero

    private struct Bent {
        var source: GPUMesh
        var bend: Bend
        var mesh: LowLevelMesh
        var resource: MeshResource
    }

    private struct Tools {
        let queue: any MTLCommandQueue
        let bend: any MTLComputePipelineState
        let bent: any MTLComputePipelineState

        init?() {
            guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary(),
                  let bend = library.makeFunction(name: "bend").flatMap({ try? device.makeComputePipelineState(function: $0) }),
                  let bent = library.makeFunction(name: "bent").flatMap({ try? device.makeComputePipelineState(function: $0) })
            else { return nil }
            (self.queue, self.bend, self.bent) = (queue, bend, bent)
        }
    }

    private static let tools = Tools()
    private let tools: Tools
    /// Farther than any point has to go, in millimetres.
    private var reach: Float = 0
    private var meshes: [ObjectIdentifier: Bent] = [:]

    /// `nil` when nothing would be seen to move, or the graphics cannot do it.
    /// `before` and `now` are where a hand has parts of both.
    init?(to scene: ModelScene, from old: ModelScene, last: Motion?, before: TrialFrame?, now: TrialFrame?, gap: Double, fadesOnly: Bool) {
        guard let tools = Self.tools else { return nil }
        let arrival = scene.handover.take().flatMap { $0.from == old.id ? $0 : nil } ?? Arrival(scene, instead: old)
        guard let motion = Motion(
            to: scene, from: old, arrival: arrival, last: last, before: before, now: now, gap: gap, fadesOnly: fadesOnly, palette: .light, device: tools.queue.device
        ) else { return nil }
        self.tools = tools
        self.motion = motion
        reach = Self.extent(of: old) + Self.extent(of: scene)
    }

    /// Back from where a trial left the parts. `nil` when all are where they belong.
    init?(backTo scene: ModelScene, from trial: TrialFrame) {
        guard let tools = Self.tools, let motion = Motion(backTo: scene, from: trial, palette: .light, device: tools.queue.device) else { return nil }
        (self.tools, self.motion) = (tools, motion)
        reach = 2 * Self.extent(of: scene)
    }

    /// From one corner of its box to the farthest other one, in millimetres.
    static func extent(of scene: ModelScene) -> Float {
        guard let bounds = scene.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { return 0 }
        return simd_length(high - low)
    }

    /// The mesh that a bent part has on its way. Parts that bend alike share one.
    func mesh(for bend: Bend, of source: GPUMesh) throws -> MeshResource {
        let key = ObjectIdentifier(bend)
        if let known = meshes[key] { return known.resource }
        let mesh = try Room.mesh(source, isBent: true, reach: reach)
        let resource = try MeshResource(from: mesh)
        meshes[key] = Bent(source: source, bend: bend, mesh: mesh, resource: resource)
        return resource
    }

    /// Bring the meshes to where the glide is now.
    func draw() {
        guard !meshes.isEmpty || !motion.steps.isEmpty, let commands = tools.queue.makeCommandBuffer() else { return }
        if !motion.steps.isEmpty {
            guard Renderer.take(motion.steps, in: commands, with: tools.bend) else { return }
            motion.steps = []
        }
        // Asked for before the encoder, which has the command buffer to itself.
        let targets = meshes.values.map { (bent: $0, buffer: $0.mesh.replace(bufferIndex: 0, using: commands)) }
        if let encoder = commands.makeComputeCommandEncoder() {
            encoder.setComputePipelineState(tools.bent)
            var move = MoveUniforms(offset: motion.shares.offset, speed: motion.shares.speed, isBent: 1)
            encoder.setBytes(&move, length: MemoryLayout<MoveUniforms>.stride, index: 2)
            let width = tools.bent.threadExecutionWidth
            for (bent, buffer) in targets {
                let count = bent.source.vertices.length / GPUMesh.vertexStride
                var points = UInt32(count)
                encoder.setBuffer(bent.source.vertices, offset: 0, index: 0)
                encoder.setBuffer(bent.bend.offsets, offset: 0, index: 1)
                encoder.setBytes(&points, length: MemoryLayout<UInt32>.stride, index: 3)
                encoder.setBuffer(buffer, offset: 0, index: 4)
                encoder.dispatchThreadgroups(
                    MTLSize(width: (count + width - 1) / width, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: width, height: 1, depth: 1)
                )
            }
            encoder.endEncoding()
        }
        commands.commit()
    }
}
