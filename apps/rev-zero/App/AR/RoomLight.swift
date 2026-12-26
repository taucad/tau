import Foundation
import Metal
import RealityKit
import RevZeroCore
import simd
import UIKit

/// Makes a model in the room look as if it stood there: parts shade each other and the floor, and the shadow falls away
/// from the light the camera has seen. RealityKit's own shadow comes from straight above and leaves the model flat.
///
/// Drawing from every direction happens once for each change of the model, not for each picture, so it stays cheap while
/// the phone moves. Sky.h has the method.
final class RoomLight {
    /// Lies under the model, in its millimetres.
    let floor = Entity()

    /// From 0, a model with no shade and no shadow, to 1. For a model on its way into the room or out of it.
    var presence: Float = 1 {
        didSet {
            guard presence != oldValue else { return }
            floor.components.set(OpacityComponent(opacity: presence))
            guard sky.count > 0, let commands = queue.makeCommandBuffer() else { return }
            fillTable(commands)
            commands.commit()
        }
    }

    let device: any MTLDevice
    private let queue: any MTLCommandQueue
    private let bender: Bender
    private let drawing: any MTLRenderPipelineState
    private let shading: any MTLComputePipelineState
    private let glancing: any MTLComputePipelineState
    private let atlas: LowLevelTexture
    private let shadow: LowLevelTexture
    /// What the shaders read about the sky and each part: a row for the sky, then one for each part.
    private var table: LowLevelTexture
    private var surface: CustomMaterial
    private var pictures: [UInt64: TextureResource] = [:]

    private var parts: [Part] = []
    private var sky = Sky()
    private var middle = SIMD3<Float>.zero
    /// The lowest point of the model.
    private var ground: Float = 0
    private var motion: Motion?
    private var settling: Task<Void, Never>?

    /// Where the room's light comes from, in the room, and how much of it comes from there.
    private var source = simd_normalize(SIMD3<Float>(0.35, 1, 0.3))
    private var share: Float = 0.2
    private let directions: any MTLBuffer
    private let glances: any MTLBuffer
    private var isGlancing = false
    /// How much brighter the room lights things than its picture says, in powers of two.
    private(set) var exposure: Float = 0

    /// Laid out like `Sky` in Sky.h.
    private nonisolated struct Sky {
        var box = SIMD3<Float>.zero
        var toward = SIMD3<Float>(0, 0, 1)
        var gain: Float = 0
        var count: Int32 = 0
    }

    /// A part where it is now.
    struct Part {
        var instance: Instance
        var mesh: GPUMesh
        var transform: simd_float4x4
        /// Its mesh as it is on its way.
        var bent: RoomBend?
        /// One that is hardly there casts no shadow.
        var isFaint = false
    }

    // Laid out as in Sky.h.
    private static let atlasColumns = 6, atlasRows = 4, tile = 256
    private static let most = 24
    private static let shadowSide = 320
    private static let tableWidth = 8
    private static let glanceCount = 128

    /// Made once and kept, small as they are: RealityKit never lets go of a material's shaders, so making them for each
    /// visit to the room would grow the app a little every time.
    private struct Tools {
        let device: any MTLDevice
        let queue: any MTLCommandQueue
        let drawing: any MTLRenderPipelineState
        let shading: any MTLComputePipelineState
        let glancing: any MTLComputePipelineState
        let bender: Bender
        let surface: CustomMaterial
        let ground: CustomMaterial

        init?() {
            guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary(),
                  let shade = library.makeFunction(name: "sky_shadow"), let glance = library.makeFunction(name: "room_glance"),
                  let bender = Bender(library: library, device: device)
            else { return nil }
            let pipeline = MTLRenderPipelineDescriptor()
            pipeline.label = "sky"
            pipeline.vertexFunction = library.makeFunction(name: "sky_vertex")
            pipeline.fragmentFunction = library.makeFunction(name: "sky_fragment")
            if let color = pipeline.colorAttachments[0] {
                color.pixelFormat = .rg16Float
                color.isBlendingEnabled = true
                color.rgbBlendOperation = .max
                color.alphaBlendOperation = .max
            }
            do {
                drawing = try device.makeRenderPipelineState(descriptor: pipeline)
                shading = try device.makeComputePipelineState(function: shade)
                glancing = try device.makeComputePipelineState(function: glance)
                var surface = try CustomMaterial(
                    surfaceShader: .init(named: "room_surface", in: library),
                    geometryModifier: .init(named: "room_geometry", in: library), lightingModel: .lit
                )
                // Flat shapes have one side, and a mirrored part is wound the other way.
                surface.faceCulling = .none
                self.surface = surface
                var ground = try CustomMaterial(surfaceShader: .init(named: "room_floor", in: library), lightingModel: .unlit)
                ground.blending = .transparent(opacity: .init(floatLiteral: 1))
                self.ground = ground
            } catch {
                return nil
            }
            self.device = device
            self.bender = bender
            self.queue = queue
        }
    }

    private static let tools = Tools()

    init?() {
        let directions = (0..<Self.glanceCount).map { SIMD4(Self.direction($0), 0) }
        guard let tools = Self.tools,
              let glances = tools.device.makeBuffer(length: Self.glanceCount * 4, options: .storageModeShared),
              let directionBuffer = directions.withUnsafeBytes({ bytes in
                  bytes.baseAddress.flatMap { tools.device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
              })
        else { return nil }
        do {
            atlas = try Self.texture(.rg16Float, Self.atlasColumns * Self.tile, Self.atlasRows * Self.tile, [.renderTarget, .shaderRead])
            shadow = try Self.texture(.r8Unorm, Self.shadowSide, Self.shadowSide, [.shaderWrite, .shaderRead])
            table = try Self.texture(.rgba32Float, Self.tableWidth, 64, .shaderRead)
            var surface = tools.surface
            surface.custom.texture = .init(try TextureResource(from: table))
            surface.ambientOcclusion.texture = .init(try TextureResource(from: atlas))
            self.surface = surface
            var ground = tools.ground
            ground.custom.texture = .init(try TextureResource(from: shadow))
            floor.components.set(ModelComponent(mesh: .generatePlane(width: 1, depth: 1), materials: [ground]))
        } catch {
            return nil
        }
        self.directions = directionBuffer
        self.glances = glances
        device = tools.device
        queue = tools.queue
        bender = tools.bender
        drawing = tools.drawing
        shading = tools.shading
        glancing = tools.glancing
        // A plane lies in X and Z; the model's floor lies in X and Y.
        floor.orientation = simd_quatf(angle: .pi / 2, axis: [1, 0, 0])
        floor.isEnabled = false
    }

    private static func texture(_ format: MTLPixelFormat, _ width: Int, _ height: Int, _ usage: MTLTextureUsage, levels: Int = 1) throws -> LowLevelTexture {
        var descriptor = LowLevelTexture.Descriptor()
        descriptor.textureType = .type2D
        descriptor.pixelFormat = format
        descriptor.width = width
        descriptor.height = height
        descriptor.depth = 1
        descriptor.arrayLength = 1
        descriptor.mipmapLevelCount = levels
        descriptor.textureUsage = usage
        return try LowLevelTexture(descriptor: descriptor)
    }

    // MARK: - Materials

    /// How the part at `index` looks. The parts are handed over in the same order by `light`.
    func material(at index: Int, color: UIColor, alpha: Float, finish: Finish, picture: GPUPicture?) -> any RealityKit.Material {
        var material = surface
        material.baseColor.tint = color
        material.roughness.scale = finish.roughness
        material.metallic.scale = finish.metalness
        if let key = finish.texture?.key, let picture, let resource = resource(for: picture, key: key) {
            material.baseColor.texture = .init(resource)
            material.custom.value = [Float(index + 1), 1, 0, 0]
        } else {
            material.custom.value = [Float(index + 1), 0, 0, 0]
        }
        if alpha < 1 { material.blending = .transparent(opacity: .init(floatLiteral: alpha)) }
        return material
    }

    private func resource(for picture: GPUPicture, key: UInt64) -> TextureResource? {
        if let known = pictures[key] { return known }
        let from = picture.texture
        guard let copy = try? Self.texture(from.pixelFormat, from.width, from.height, .shaderRead, levels: from.mipmapLevelCount),
              let resource = try? TextureResource(from: copy),
              let commands = queue.makeCommandBuffer() else { return nil }
        let to = copy.replace(using: commands)
        guard let blit = commands.makeBlitCommandEncoder() else { return nil }
        blit.copy(from: from, to: to)
        blit.endEncoding()
        commands.commit()
        pictures[key] = resource
        return resource
    }

    /// Let go of pictures no longer in use, and make room for `count` parts. True when every material has to be made again.
    func prepare(for count: Int, keeping known: [UInt64: GPUPicture]) -> Bool {
        pictures = pictures.filter { known[$0.key] != nil }
        guard count + 1 > table.descriptor.height else { return false }
        // As tall as a texture can be. Parts beyond that share the last row.
        let height = min(16_384, max(count + 1, table.descriptor.height * 2))
        guard height > table.descriptor.height, let taller = try? Self.texture(.rgba32Float, Self.tableWidth, height, .shaderRead),
              let resource = try? TextureResource(from: taller) else { return false }
        table = taller
        surface.custom.texture = .init(resource)
        return true
    }

    // MARK: - Light

    /// The most triangles whose shade is worked out anew for every picture of a glide. Above it the shade waits for the end.
    private static let mostGliding = 250_000

    /// Work out the shade anew for a changed model, or for one that `motion` has on its way. `ground` is its lowest point.
    func light(_ shown: [Part], low: SIMD3<Float>, high: SIMD3<Float>, ground: Float, motion: Motion? = nil) {
        parts = shown
        self.motion = motion
        settling?.cancel()
        settling = nil
        let triangles = parts.reduce(0) { $0 + $1.mesh.indexCount / 3 }
        if motion != nil, triangles > Self.mostGliding, sky.count > 0 {
            guard let commands = queue.makeCommandBuffer() else { return }
            _ = bend(in: commands)
            fillTable(commands)
            return commands.commit()
        }
        self.ground = ground
        middle = (low + high) / 2
        // The shaders read these in half precision. Everyone uses the rounded ones, so nothing is out of step.
        let half = simd_max((high - low) / 2 * 1.002, .init(repeating: 0.05))
        sky.box = SIMD3(Float(Float16(half.x)), Float(Float16(half.y)), Float(Float16(half.z)))

        // A finely divided model is drawn from fewer directions while it keeps changing, and from all once it rests.
        if motion != nil { return draw(from: 8) }
        let affordable = min(Self.most, max(8, 3_000_000 / max(triangles, 1)))
        draw(from: affordable)
        guard affordable < Self.most else { return }
        settling = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            self?.draw(from: Self.most)
        }
    }

    /// Follow the model as it is turned by hand: the light stays where it is in the room.
    func turn(with model: Entity) {
        let toward = simd_normalize(model.convert(direction: source, from: nil))
        // A uniform room is 1 and the bright side adds `gain` times the fourth power of the cosine. This is the gain
        // that gives the light seen its lean: the length of its mean direction, over its amount.
        let gain = 4 * share / (1 / 3 - 0.4 * share)
        guard simd_dot(toward, sky.toward) < 0.9998 || abs(gain - sky.gain) > 0.05 else { return }
        sky.toward = toward
        sky.gain = gain
        guard sky.count > 0, let commands = queue.makeCommandBuffer() else { return }
        fillTable(commands)
        castShadow(commands, from: atlas.read())
        commands.commit()
    }

    /// Write the meshes that are on their way, and hand them over as they are now.
    private func bend(in commands: any MTLCommandBuffer) -> [ObjectIdentifier: any MTLBuffer] {
        guard let motion else { return [:] }
        if !motion.steps.isEmpty {
            guard bender.take(motion.steps, in: commands) else { return [:] }
            motion.steps = []
        }
        var written: [ObjectIdentifier: any MTLBuffer] = [:]
        for part in parts {
            guard let bent = part.bent, written[ObjectIdentifier(bent)] == nil else { continue }
            let vertices = bent.mesh.replace(bufferIndex: 0, using: commands)
            bender.write(part.mesh, bent.bend, at: motion, into: vertices, in: commands)
            written[ObjectIdentifier(bent)] = vertices
        }
        return written
    }

    private func draw(from count: Int) {
        guard let commands = queue.makeCommandBuffer() else { return }
        let bent = bend(in: commands)
        sky.count = Int32(count)
        let target = atlas.replace(using: commands)
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = target
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        // `skyEmpty`
        pass.colorAttachments[0].clearColor = MTLClearColor(red: -4, green: -4, blue: 0, alpha: 0)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        encoder.setRenderPipelineState(drawing)
        encoder.setVertexBytes(&sky, length: MemoryLayout<Sky>.stride, index: 2)
        // What light passes through casts no shadow.
        for part in parts where !part.isFaint && part.instance.mode == .solid && (part.instance.color?.last ?? 1) >= 1 {
            var placed = rows(of: part)
            encoder.setVertexBuffer(part.bent.flatMap { bent[ObjectIdentifier($0)] } ?? part.mesh.vertices, offset: 0, index: 0)
            encoder.setVertexBytes(&placed, length: MemoryLayout.size(ofValue: placed), index: 1)
            encoder.drawIndexedPrimitives(
                type: .triangle, indexCount: part.mesh.indexCount, indexType: .uint32, indexBuffer: part.mesh.indices,
                indexBufferOffset: 0, instanceCount: count
            )
        }
        encoder.endEncoding()
        fillTable(commands)
        castShadow(commands, from: target)
        commands.commit()
    }

    /// From a part's own space to the middle of the model's box.
    private func rows(of part: Part) -> (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>) {
        var transform = part.transform
        transform.columns.3 -= SIMD4(middle, 0)
        let turned = transform.transpose
        return (turned.columns.0, turned.columns.1, turned.columns.2)
    }

    private func fillTable(_ commands: any MTLCommandBuffer) {
        let height = table.descriptor.height
        var values = [SIMD4<Float>](repeating: .zero, count: Self.tableWidth * height)
        values[0] = SIMD4(sky.box, Float(sky.count))
        values[1] = SIMD4(sky.toward, sky.gain)
        values[2] = SIMD4(presence, 0, 0, 0)
        for (index, part) in parts.prefix(height - 1).enumerated() {
            let start = (index + 1) * Self.tableWidth
            let placed = rows(of: part)
            for (column, row) in [placed.0, placed.1, placed.2].enumerated() {
                let near = SIMD4<Float>(SIMD4<Float16>(row))
                values[start + column] = near
                values[start + column + 3] = row - near
            }
            if let texture = part.instance.finish.texture {
                values[start + 6] = SIMD4(texture.acrossS, texture.acrossT, texture.upS, texture.upT)
            }
            // How broad the part is from each side, against its broadest. Of two alike the later one shows.
            let size = simd_max(part.mesh.high - part.mesh.low, .init(repeating: 0.001))
            let sides = SIMD3(size.y * size.z, size.z * size.x, size.x * size.y)
            let depth = simd_length(sky.box) * 0.0004 * (1.2 - 0.2 * Float(index) / Float(parts.count))
            let scale = max(simd_length(SIMD3(placed.0.x, placed.1.x, placed.2.x)), 0.000_1)
            values[start + 7] = SIMD4(sides / sides.max(), depth / scale)
        }
        let width = Self.tableWidth * MemoryLayout<SIMD4<Float>>.stride
        let buffer = values.withUnsafeBytes { bytes in
            bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
        }
        let target = table.replace(using: commands)
        guard let buffer, let blit = commands.makeBlitCommandEncoder() else { return }
        blit.copy(
            from: buffer, sourceOffset: 0, sourceBytesPerRow: width, sourceBytesPerImage: width * height,
            sourceSize: MTLSize(width: Self.tableWidth, height: height, depth: 1),
            to: target, destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0)
        )
        blit.endEncoding()
    }

    private func castShadow(_ commands: any MTLCommandBuffer, from drawn: any MTLTexture) {
        // A shadow reaches about as far as the model is tall.
        var size = SIMD2(sky.box.x, sky.box.y) + 2 * sky.box.z + 0.1 * simd_length(sky.box)
        floor.position = [middle.x, middle.y, ground]
        floor.scale = [2 * size.x, 1, 2 * size.y]
        let target = shadow.replace(using: commands)
        guard let encoder = commands.makeComputeCommandEncoder() else { return }
        encoder.setComputePipelineState(shading)
        encoder.setTexture(drawn, index: 0)
        encoder.setTexture(target, index: 1)
        encoder.setBytes(&sky, length: MemoryLayout<Sky>.stride, index: 0)
        encoder.setBytes(&size, length: MemoryLayout<SIMD2<Float>>.stride, index: 1)
        encoder.dispatchThreads(
            MTLSize(width: Self.shadowSide, height: Self.shadowSide, depth: 1), threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1)
        )
        encoder.endEncoding()
    }

    // MARK: - The room

    /// Spread evenly over the whole sphere.
    private static func direction(_ index: Int) -> SIMD3<Float> {
        let y = 1 - (2 * Float(index) + 1) / Float(glanceCount)
        let level = (1 - y * y).squareRoot(), turn = Float(index) * 2.399_963
        return [cos(turn) * level, y, sin(turn) * level]
    }

    /// Look round the room for its light. `room` is the picture ARKit keeps of everything around the model.
    func look(at room: any MTLTexture) {
        guard !isGlancing, room.textureType == .typeCube, let commands = queue.makeCommandBuffer(),
              let encoder = commands.makeComputeCommandEncoder() else { return }
        isGlancing = true
        encoder.setComputePipelineState(glancing)
        encoder.setTexture(room, index: 0)
        encoder.setBuffer(directions, offset: 0, index: 0)
        encoder.setBuffer(glances, offset: 0, index: 1)
        encoder.dispatchThreads(MTLSize(width: Self.glanceCount, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 32, height: 1, depth: 1))
        encoder.endEncoding()
        commands.addCompletedHandler { @Sendable [weak self] _ in Task { @MainActor in self?.weigh() } }
        commands.commit()
    }

    private func weigh() {
        isGlancing = false
        let seen = glances.contents().assumingMemoryBound(to: Float.self)
        var amount: Float = 0, lean = SIMD3<Float>.zero, above: Float = 0, aboveWeight: Float = 0, below: Float = 0, belowCount: Float = 0
        for index in 0..<Self.glanceCount {
            let light = seen[index], direction = Self.direction(index)
            guard light.isFinite else { return }
            amount += light
            lean += light * direction
            if direction.y > 0 { above += light * direction.y; aboveWeight += direction.y }
            if direction.y < -0.7 { below += light; belowCount += 1 }
        }
        guard amount > 0.01 * Float(Self.glanceCount) else { return }
        // A lamp or a window is far brighter than the picture can say, so the light leans more than it seems to. It
        // always comes from above: a pale floor is no lamp.
        let seenShare = min(max(1.5 * simd_length(lean) / amount, 0.12), 0.35)
        var toward = simd_length(lean) > 0 ? simd_normalize(lean) : [0, 1, 0]
        toward.y = max(toward.y, 0.4)
        source = simd_normalize(simd_mix(source, simd_normalize(toward), .init(repeating: 0.3)))
        share += (seenShare - share) * 0.3
        // The floor is as bright as the light on it allows. A middling floor throws back half; if it looks brighter than
        // that, more light falls on it than the picture shows, and on the model too.
        let missing = below / max(belowCount, 1) / max(0.5 * above / aboveWeight, 0.01)
        exposure += (log2(min(max(missing, 1), 2.8)) - exposure) * 0.3
    }
}
