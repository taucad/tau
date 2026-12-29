import Metal
import os
import RealityKit
import RevZeroCore
import simd
import UIKit

/// The light of the room as `RoomScreen`'s renderer takes it.
///
/// ARKit pieces a picture of the whole room together and gives a new one now and then. Making light of it is work for a
/// moment and not for every picture, so it is done once for each, one at a time.
///
/// Every picture is made to hold the same light in all. How bright that is shown is a rule of its own (`room_glow`, proved
/// in `core/proofs`), so a new picture changes where the light comes from and never how bright the model is.
final class RoomAround {
    /// The person's own setting, in powers of two.
    var brightness: Double = 0
    private weak var screen: RoomScreen?
    private var glow = roomGlowInitial()

    private nonisolated static let width = 256, height = 128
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
        screen = nil
    }

    /// Before every picture.
    func advance(by time: TimeInterval) {
        glow = roomGlow(state: glow, event: .passed(milliseconds: UInt32(min(max(time, 0), 1) * 1_000)))
        let shown = Float(roomGlowShown(state: glow, own: Int32((min(max(brightness, -4), 4) * 1_000).rounded()))) / 1_000
        guard let screen, screen.lighting.intensityExponent != shown else { return }
        screen.lighting.intensityExponent = shown
    }

    /// Until ARKit has seen the room: a plain one, lighter above.
    func begin(on screen: RoomScreen) {
        self.screen = screen
        let texels = buffer.contents().assumingMemoryBound(to: SIMD4<Float16>.self)
        for row in 0..<Self.height {
            let light = Float16(Self.plain(row))
            for column in 0..<Self.width { texels[row * Self.width + column] = [light, light, light, 1] }
        }
        work = Task { [weak self] in
            await self?.makeLight(isSeen: false)
            self?.work = nil
        }
    }

    private nonisolated static func plain(_ row: Int) -> Float { 1.1 - 0.8 * Float(row) / Float(height) }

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
            if self?.isNews == true { await self?.makeLight(isSeen: true) }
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

    /// The picture with as much light in it as every other, and how much it had, in powers of two. `nil` for a black one.
    ///
    /// Light from above counts most, as on the model. A lamp or a window counts for no more than `glare` times the
    /// middle, or else it would have all the light and leave the sides that it does not reach black. For the same reason a
    /// part of the light is the plain one.
    @concurrent private nonisolated static func evened(_ picture: Data) async -> (picture: Data, level: Float)? {
        let glare: Float = 6, fill: Float = 0.25
        var texels = picture.withUnsafeBytes { Array($0.bindMemory(to: SIMD4<Float16>.self)) }
        guard texels.count == width * height else { return nil }
        let brightness = texels.map { max(simd_dot(SIMD4<Float>($0), [0.2126, 0.7152, 0.0722, 0]), 0) }
        func middle(_ light: (Int, Int) -> Float) -> Float {
            var sum: Float = 0, all: Float = 0
            for row in 0..<height {
                let rise = (0.5 - (Float(row) + 0.5) / Float(height)) * .pi
                let weight = cos(rise) * (1 + sin(rise))
                all += weight * Float(width)
                var line: Float = 0
                for column in 0..<width { line += light(row, column) }
                sum += weight * line
            }
            return sum / all
        }
        let most = glare * middle { brightness[$0 * width + $1] }
        let level = middle { min(brightness[$0 * width + $1], most) }, even = middle { row, _ in plain(row) }
        guard level.isFinite, level > 0.000_1 else { return nil }
        for row in 0..<height {
            let under = fill * plain(row) / even
            for column in 0..<width {
                let at = row * width + column
                let share = (1 - fill) / level * min(1, most / max(brightness[at], 0.000_1))
                var light = SIMD4<Float>(texels[at]) * share + under
                light.w = 1
                texels[at] = SIMD4<Float16>(light)
            }
        }
        return (texels.withUnsafeBytes { Data($0) }, log2(level))
    }

    private func makeLight(isSeen: Bool) async {
        lit = sampled()
        guard let (bytes, level) = await Self.evened(Data(bytes: buffer.contents(), count: buffer.length)) else { return }
        let layout = CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.floatComponents.rawValue | CGBitmapInfo.byteOrder16Little.rawValue
        guard let provider = CGDataProvider(data: bytes as CFData), let space = CGColorSpace(name: CGColorSpace.extendedLinearSRGB),
              let flat = CGImage(
                  width: Self.width, height: Self.height, bitsPerComponent: 16, bitsPerPixel: 64, bytesPerRow: Self.width * 8, space: space,
                  bitmapInfo: CGBitmapInfo(rawValue: layout), provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
              ) else { return }
        do {
            let light = try await EnvironmentResource(equirectangular: flat)
            guard !Task.isCancelled else { return }
            screen?.lighting.resource = light
            if isSeen { glow = roomGlow(state: glow, event: .seen(level: Int32(level * 1_000))) }
        } catch {
            Logger(subsystem: "com.taucad.revzero", category: "room").error("No light of the room: \(error, privacy: .public)")
            #if DEBUG
            print("room-camera: no light: \(error)") // lint: allow read by CI
            #endif
        }
    }
}
