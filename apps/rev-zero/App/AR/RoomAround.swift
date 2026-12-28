import Metal
import os
import RealityKit
import UIKit

/// The light of the room as `RoomScreen`'s renderer takes it.
///
/// ARKit pieces a picture of the whole room together and gives a new one now and then. Making light of it is work for a
/// moment and not for every picture, so it is done once for each, one at a time.
final class RoomAround {
    var onLight: ((EnvironmentResource) -> Void)?

    private static let width = 256, height = 128
    private static let tools: (device: any MTLDevice, queue: any MTLCommandQueue, round: any MTLComputePipelineState)? = {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary(),
              let function = library.makeFunction(name: "room_round"), let round = try? device.makeComputePipelineState(function: function)
        else { return nil }
        return (device, queue, round)
    }()

    private let buffer: any MTLBuffer
    private var seen: ObjectIdentifier?
    private var work: Task<Void, Never>?
    /// Some points of the picture that the newest light was made from.
    private var lit: [Float] = []

    init?() {
        guard let tools = Self.tools,
              let buffer = tools.device.makeBuffer(length: Self.width * Self.height * 8, options: .storageModeShared) else { return nil }
        self.buffer = buffer
    }

    func stop() {
        work?.cancel()
        work = nil
        onLight = nil
    }

    /// Until ARKit has seen the room: a plain one, lighter above.
    func beginPlain() {
        let texels = buffer.contents().assumingMemoryBound(to: SIMD4<Float16>.self)
        for row in 0..<Self.height {
            let light = Float16(1.1 - 0.8 * Float(row) / Float(Self.height))
            for column in 0..<Self.width { texels[row * Self.width + column] = [light, light, light, 1] }
        }
        work = Task { [weak self] in
            await self?.makeLight()
            self?.work = nil
        }
    }

    func look(at room: any MTLTexture) {
        let name = ObjectIdentifier(room)
        guard work == nil, name != seen, room.textureType == .typeCube, let tools = Self.tools, let commands = tools.queue.makeCommandBuffer(),
              let encoder = commands.makeComputeCommandEncoder() else { return }
        seen = name
        var size = SIMD2(UInt32(Self.width), UInt32(Self.height))
        encoder.setComputePipelineState(tools.round)
        encoder.setTexture(room, index: 0)
        encoder.setBuffer(buffer, offset: 0, index: 0)
        encoder.setBytes(&size, length: MemoryLayout<SIMD2<UInt32>>.stride, index: 1)
        encoder.dispatchThreads(
            MTLSize(width: Self.width, height: Self.height, depth: 1), threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1)
        )
        encoder.endEncoding()
        let done = AsyncStream<Void> { stream in commands.addCompletedHandler { @Sendable _ in stream.finish() } }
        commands.commit()
        work = Task { [weak self] in
            for await _ in done {}
            if self?.isNews == true { await self?.makeLight() }
            self?.work = nil
        }
    }

    /// ARKit gives new pictures of a room that has not changed, and making light of one is work for the graphics
    /// processor that the room's pictures would wait for.
    private var isNews: Bool {
        let now = sampled()
        guard now.count == lit.count else { return true }
        let change = zip(now, lit).reduce(Float(0)) { $0 + abs($1.0 - $1.1) }
        return change > 0.03 * lit.reduce(0, +)
    }

    /// The brightness of one point in 67, which no column or row lines up with.
    private func sampled() -> [Float] {
        let texels = buffer.contents().assumingMemoryBound(to: SIMD4<Float16>.self)
        return stride(from: 0, to: Self.width * Self.height, by: 67).map { at in
            let light = SIMD4<Float>(texels[at])
            return light.x + light.y + light.z
        }
    }

    private func makeLight() async {
        lit = sampled()
        let bytes = Data(bytes: buffer.contents(), count: buffer.length)
        let layout = CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.floatComponents.rawValue | CGBitmapInfo.byteOrder16Little.rawValue
        guard let provider = CGDataProvider(data: bytes as CFData), let space = CGColorSpace(name: CGColorSpace.extendedLinearSRGB),
              let flat = CGImage(
                  width: Self.width, height: Self.height, bitsPerComponent: 16, bitsPerPixel: 64, bytesPerRow: Self.width * 8, space: space,
                  bitmapInfo: CGBitmapInfo(rawValue: layout), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
              ) else { return }
        do {
            let light = try await EnvironmentResource(equirectangular: flat)
            if !Task.isCancelled { onLight?(light) }
        } catch {
            Logger(subsystem: "com.taucad.revzero", category: "room").error("No light of the room: \(error, privacy: .public)")
            #if DEBUG
            print("room-camera: no light: \(error)") // lint: allow read by CI
            #endif
        }
    }
}
