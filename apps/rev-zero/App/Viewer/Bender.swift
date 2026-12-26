import Metal

/// The GPU's part of a glide: finds how far each point of a new mesh is from where it was drawn, and writes a mesh as it
/// is in between for whoever cannot add the offsets itself.
struct Bender {
    private let bend: any MTLComputePipelineState
    private let settle: any MTLComputePipelineState

    init?(library: any MTLLibrary, device: any MTLDevice) {
        func pipeline(_ name: String) -> (any MTLComputePipelineState)? {
            library.makeFunction(name: name).flatMap { try? device.makeComputePipelineState(function: $0) }
        }
        guard let bend = pipeline("bend"), let settle = pipeline("settle") else { return nil }
        self.bend = bend
        self.settle = settle
    }

    /// Work out where the points of new meshes start from. It takes the place and speed they are drawn with now.
    /// False when it has to be asked again.
    func take(_ steps: [Motion.Step], in commands: any MTLCommandBuffer) -> Bool {
        guard let encoder = commands.makeComputeCommandEncoder() else { return false }
        encoder.setComputePipelineState(bend)
        for step in steps {
            let count = step.new.vertices.length / GPUMesh.vertexStride
            var earlier = EarlierUniforms(
                offset: step.shares.offset, speed: step.shares.speed, offsetChange: step.shares.offsetChange,
                speedChange: step.shares.speedChange, count: UInt32(count),
                hasOrigins: step.bend.passage == nil ? 0 : 1, wasBent: step.earlier == nil ? 0 : 1
            )
            encoder.setBuffer(step.bend.passage?.origins ?? step.new.vertices, offset: 0, index: 0)
            encoder.setBuffer(step.new.vertices, offset: 0, index: 1)
            encoder.setBuffer(step.old.vertices, offset: 0, index: 2)
            encoder.setBuffer(step.earlier?.offsets ?? step.old.vertices, offset: 0, index: 3)
            encoder.setBytes(&earlier, length: MemoryLayout<EarlierUniforms>.stride, index: 4)
            encoder.setBuffer(step.bend.offsets, offset: 0, index: 5)
            run(bend, for: count, in: encoder)
        }
        encoder.endEncoding()
        return true
    }

    /// Write the vertices of `mesh` where `motion` has them now.
    func write(_ mesh: GPUMesh, _ bend: Bend, at motion: Motion, into vertices: any MTLBuffer, in commands: any MTLCommandBuffer) {
        guard let encoder = commands.makeComputeCommandEncoder() else { return }
        let count = mesh.vertices.length / GPUMesh.vertexStride
        var now = SettleUniforms(offset: motion.shares.offset, speed: motion.shares.speed, count: UInt32(count))
        encoder.setComputePipelineState(settle)
        encoder.setBuffer(mesh.vertices, offset: 0, index: 0)
        encoder.setBuffer(bend.offsets, offset: 0, index: 1)
        encoder.setBytes(&now, length: MemoryLayout<SettleUniforms>.stride, index: 2)
        encoder.setBuffer(vertices, offset: 0, index: 3)
        run(settle, for: count, in: encoder)
        encoder.endEncoding()
    }

    private func run(_ pipeline: any MTLComputePipelineState, for count: Int, in encoder: any MTLComputeCommandEncoder) {
        let width = pipeline.threadExecutionWidth
        encoder.dispatchThreadgroups(
            MTLSize(width: (count + width - 1) / width, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: width, height: 1, depth: 1)
        )
    }
}

/// Laid out like `Settle` in Shaders.metal.
private nonisolated struct SettleUniforms {
    var offset: Float
    var speed: Float
    var count: UInt32
}
