import Foundation
import Metal

/// How many million cubes a step of flow does in a second.
nonisolated enum FlowSpeed {
    static func measure(_ name: String, bytes: Int, side: Int, steps: Int, device: any MTLDevice, library: any MTLLibrary) async throws -> Double {
        let length = side * side * side * 19 * bytes
        guard let function = library.makeFunction(name: name) else { throw FieldError.noGraphics }
        let pipeline = try await device.makeComputePipelineState(function: function)
        guard let queue = device.makeCommandQueue(), let one = device.makeBuffer(length: length, options: .storageModeShared),
              let two = device.makeBuffer(length: length, options: .storageModeShared),
              let commands = queue.makeCommandBuffer(), let encoder = commands.makeComputeCommandEncoder()
        else { throw FieldError.noMemory }
        encoder.setComputePipelineState(pipeline)
        var count = UInt32(side)
        encoder.setBytes(&count, length: 4, index: 2)
        for step in 0..<steps {
            encoder.setBuffer(step % 2 == 0 ? one : two, offset: 0, index: 0)
            encoder.setBuffer(step % 2 == 0 ? two : one, offset: 0, index: 1)
            encoder.dispatchThreads(MTLSize(width: side, height: side, depth: side), threadsPerThreadgroup: MTLSize(width: 32, height: 4, depth: 1))
        }
        encoder.endEncoding()
        commands.commit()
        await commands.completed()
        if let error = commands.error { throw FieldError.stopped(error.localizedDescription) }
        return Double(side * side * side * steps) / (commands.gpuEndTime - commands.gpuStartTime) / 1e6
    }
}
