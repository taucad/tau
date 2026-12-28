import Foundation
import Metal
import RealityKit
import RevZeroCore
import simd
import UIKit

/// Makes a model in the room look as if it stood there: parts shade each other and the floor, and the shadow falls away
/// from the light the camera has seen. RealityKit's own shadow comes from straight above and leaves the model flat.
///
/// What light reaches where is worked out once for each change of the model or its light, not for each picture, and no
/// picture has more than one share of that work (`shadeStep`, proved in `core/proofs`). Until it is done the shade before
/// it stays. Sky.h has the method.
final class RoomLight {
    /// Lies under the model, in its millimetres.
    let floor = Entity()

    /// From 0, a model with no shade and no shadow, to 1. For a model on its way into the room or out of it.
    var presence: Float = 1 {
        didSet {
            guard presence != oldValue else { return }
            floor.components.set(OpacityComponent(opacity: presence))
            // On its way in or out this changes with every picture. The parts have not, so their rows are not worked out again.
            guard made != nil, !values.isEmpty, let commands = queue.makeCommandBuffer() else { return }
            values[2].x = presence
            sendTable(commands)
            commands.commit()
        }
    }

    /// There is a shade to show, and a shadow.
    var isReady: Bool { made != nil }

    /// How large the model is now, across and deep, and where the middle of its foot is, in millimetres. While it glides,
    /// or until a new shadow is ready, the one there is is moved and stretched with it.
    private var extent = SIMD2<Float>(repeating: 1), foot = SIMD3<Float>.zero

    func follow(extent: SIMD2<Float>, foot: SIMD3<Float>) {
        guard extent != self.extent || foot != self.foot else { return }
        (self.extent, self.foot) = (extent, foot)
        spread()
    }

    private func spread() {
        guard let made else { return }
        let stretch = extent / simd_max(made.shape.extent, .init(repeating: 0.000_1))
        floor.position = foot
        floor.scale = [made.shape.shadow.x * stretch.x, 1, made.shape.shadow.y * stretch.y]
    }

    private let device: any MTLDevice
    let queue: any MTLCommandQueue
    private let drawing: any MTLRenderPipelineState
    private let filling: any MTLComputePipelineState
    private let shading: any MTLComputePipelineState
    private let glancing: any MTLComputePipelineState
    /// What is being worked on, and what the materials read. The second is replaced as a whole when the first is done.
    private let atlas: any MTLTexture
    private let filled: any MTLTexture
    private let shaded: any MTLTexture
    private let grid: LowLevelTexture
    private let shadow: LowLevelTexture
    /// What the shaders read about the sky and each part: a row for the sky, then one for each part, and from the last
    /// row up one for each group.
    private var table: LowLevelTexture
    private var surface: CustomMaterial
    /// For parts that are drawn together (RoomGroups.swift).
    private var shared: CustomMaterial
    var lines: [RoomGroups.Line] = []
    private var pictures: [UInt64: TextureResource] = [:]

    private var parts: [Part] = []
    /// Those that cast a shadow, which what light passes through does not, and their triangles.
    private var solid: (parts: [Part], triangles: Int) = ([], 0)
    /// What the table holds.
    private var values: [SIMD4<Float>] = []
    /// The newest shape, and the light as it is now.
    private var shape = Shape()
    private var lighting = Light()
    private var work = shadeInitial()
    /// The light that the grid is being filled with.
    private var taken = Light()
    /// What the materials show.
    private var made: (shape: Shape, light: Light)?

    /// Where the room's light comes from, in the room, and how much of it comes from there.
    private var source = simd_normalize(SIMD3<Float>(0.35, 1, 0.3))
    private var share: Float = 0.2
    private let directions: any MTLBuffer
    private let glances: any MTLBuffer
    private var isGlancing = false
    /// How much brighter the room lights things than its picture says, in powers of two.
    private(set) var exposure: Float = 0

    private struct Light {
        var toward = SIMD3<Float>(0, 0, 1)
        var gain: Float = 0
    }

    private struct Shape {
        /// Half the size of the model's box, and its middle.
        var box = SIMD3<Float>(repeating: 1)
        var middle = SIMD3<Float>.zero
        var grid = Grid()
        /// The model's size across and deep, the middle of its foot, and the size of the shadow's picture.
        var extent = SIMD2<Float>(repeating: 1)
        var foot = SIMD3<Float>.zero
        var shadow = SIMD2<Float>(repeating: 1)
    }

    /// Laid out like `Sky` in Sky.h.
    private nonisolated struct Sky {
        var box: SIMD3<Float>
        var toward: SIMD3<Float>
        var gain: Float
    }

    /// Laid out like `SkyGrid` in Sky.h.
    private nonisolated struct Grid {
        var cells = SIMD4<Float>(repeating: 4)
        var size: Float = 1
    }

    private struct Part {
        var instance: Instance
        var mesh: GPUMesh
    }

    // Laid out as in Sky.h.
    private static let atlasColumns = 6, atlasRows = 4, tile = 256
    private static let gridWidth = 1024, gridHeight = 512
    private static let shadowSide = 320
    private static let tableWidth = 8
    private static let glanceCount = 128

    /// Made once and kept, small as they are: RealityKit never lets go of a material's shaders, so making them for each
    /// visit to the room would grow the app a little every time.
    private struct Tools {
        let device: any MTLDevice
        let queue: any MTLCommandQueue
        let drawing: any MTLRenderPipelineState
        let filling: any MTLComputePipelineState
        let shading: any MTLComputePipelineState
        let glancing: any MTLComputePipelineState
        let surface: CustomMaterial
        let shared: CustomMaterial
        let ground: CustomMaterial

        init?() {
            guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary(),
                  let fill = library.makeFunction(name: "sky_fill"), let shade = library.makeFunction(name: "sky_shadow"), let glance = library.makeFunction(name: "room_glance")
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
                filling = try device.makeComputePipelineState(function: fill)
                shading = try device.makeComputePipelineState(function: shade)
                glancing = try device.makeComputePipelineState(function: glance)
                var surface = try CustomMaterial(
                    surfaceShader: .init(named: "room_surface", in: library),
                    geometryModifier: .init(named: "room_geometry", in: library), lightingModel: .lit
                )
                // Flat shapes have one side, and a mirrored part is wound the other way.
                surface.faceCulling = .none
                self.surface = surface
                var shared = try CustomMaterial(
                    surfaceShader: .init(named: "room_group_surface", in: library),
                    geometryModifier: .init(named: "room_group_geometry", in: library), lightingModel: .lit
                )
                shared.faceCulling = .none
                self.shared = shared
                var ground = try CustomMaterial(surfaceShader: .init(named: "room_floor", in: library), lightingModel: .unlit)
                ground.blending = .transparent(opacity: .init(floatLiteral: 1))
                self.ground = ground
            } catch {
                return nil
            }
            self.device = device
            self.queue = queue
        }
    }

    private static let tools = Tools()

    init?() {
        let glanced = (0..<Self.glanceCount).map { SIMD4(Self.direction($0), 0) }
        guard let tools = Self.tools,
              let glances = tools.device.makeBuffer(length: Self.glanceCount * 4, options: .storageModeShared),
              let atlas = Self.texture(.rg16Float, Self.atlasColumns * Self.tile, Self.atlasRows * Self.tile, [.renderTarget, .shaderRead], on: tools.device),
              let filled = Self.texture(.rgba16Float, Self.gridWidth, Self.gridHeight, .shaderWrite, on: tools.device),
              let shaded = Self.texture(.r8Unorm, Self.shadowSide, Self.shadowSide, .shaderWrite, on: tools.device),
              let directionBuffer = glanced.withUnsafeBytes({ bytes in
                  bytes.baseAddress.flatMap { tools.device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
              })
        else { return nil }
        do {
            grid = try Self.texture(.rgba16Float, Self.gridWidth, Self.gridHeight, .shaderRead)
            shadow = try Self.texture(.r8Unorm, Self.shadowSide, Self.shadowSide, .shaderRead)
            table = try Self.texture(.rgba32Float, Self.tableWidth, 64, .shaderRead)
            var (surface, shared) = (tools.surface, tools.shared)
            surface.custom.texture = .init(try TextureResource(from: table))
            surface.ambientOcclusion.texture = .init(try TextureResource(from: grid))
            shared.custom.texture = surface.custom.texture
            shared.ambientOcclusion.texture = surface.ambientOcclusion.texture
            (self.surface, self.shared) = (surface, shared)
            var ground = tools.ground
            ground.custom.texture = .init(try TextureResource(from: shadow))
            floor.components.set(ModelComponent(mesh: .generatePlane(width: 1, depth: 1), materials: [ground]))
        } catch {
            return nil
        }
        (self.atlas, self.filled, self.shaded) = (atlas, filled, shaded)
        self.directions = directionBuffer
        self.glances = glances
        device = tools.device
        queue = tools.queue
        drawing = tools.drawing
        filling = tools.filling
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

    /// One that only the GPU reads and writes.
    private static func texture(_ format: MTLPixelFormat, _ width: Int, _ height: Int, _ usage: MTLTextureUsage, on device: any MTLDevice) -> (any MTLTexture)? {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
        descriptor.storageMode = .private
        descriptor.usage = usage
        return device.makeTexture(descriptor: descriptor)
    }

    // MARK: - Materials

    /// How the part at `index` looks. The parts are handed over in the same order by `light`. One that is `bent` says in
    /// its mesh where each point belongs (RoomGlide.swift).
    func material(at index: Int, color: UIColor, alpha: Float, finish: Finish, picture: GPUPicture?, isBent: Bool) -> any RealityKit.Material {
        var material = surface
        material.baseColor.tint = color
        material.roughness.scale = finish.roughness
        material.metallic.scale = finish.metalness
        if let key = finish.texture?.key, let picture, let resource = resource(for: picture, key: key) {
            material.baseColor.texture = .init(resource)
            material.custom.value = [Float(index + 1), 1, isBent ? 1 : 0, 0]
        } else {
            material.custom.value = [Float(index + 1), 0, isBent ? 1 : 0, 0]
        }
        if alpha < 1 { material.blending = .transparent(opacity: .init(floatLiteral: alpha)) }
        return material
    }

    /// How a group of parts looks. Its points hold what differs between them.
    func material(of look: RoomGroups.Look, line: RoomGroups.Line, pictures known: [UInt64: GPUPicture]) -> any RealityKit.Material {
        var material = shared
        material.custom.value = [Float(row(of: line)), 0, 0, 0]
        if let key = look.picture?.key, let picture = known[key], let resource = resource(for: picture, key: key) {
            material.baseColor.texture = .init(resource)
            material.custom.value.y = 1
        }
        material.baseColor.tint = UIColor(red: CGFloat(look.color.x), green: CGFloat(look.color.y), blue: CGFloat(look.color.z), alpha: 1)
        material.roughness.scale = look.roughness
        material.metallic.scale = look.metalness
        return material
    }

    private func row(of line: RoomGroups.Line) -> Int { max(table.descriptor.height - 1 - line.place, 1) }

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

    /// Let go of pictures no longer in use, and make room for `count` parts and their groups. True when every material has to be made again.
    func prepare(for count: Int, keeping known: [UInt64: GPUPicture]) -> Bool {
        pictures = pictures.filter { known[$0.key] != nil }
        // A group has two parts or more, and new groups are made beside the old ones.
        let rows = 2 * count + 1
        guard rows > table.descriptor.height else { return false }
        // As tall as a texture can be. Parts beyond that share the last row.
        let height = min(16_384, max(rows, table.descriptor.height * 2))
        guard height > table.descriptor.height, let taller = try? Self.texture(.rgba32Float, Self.tableWidth, height, .shaderRead),
              let resource = try? TextureResource(from: taller) else { return false }
        table = taller
        surface.custom.texture = .init(resource)
        shared.custom.texture = .init(resource)
        return true
    }

    // MARK: - Light

    /// The model has changed. Its new shade is worked out with the next pictures.
    func light(_ shown: [(instance: Instance, mesh: GPUMesh)], low: SIMD3<Float>, high: SIMD3<Float>) {
        parts = shown.map { Part(instance: $0.instance, mesh: $0.mesh) }
        solid.parts = parts.filter { $0.instance.mode == .solid && ($0.instance.color?.last ?? 1) >= 1 }
        solid.triangles = solid.parts.reduce(0) { $0 + $1.mesh.indexCount / 3 }
        let size = high - low
        shape.middle = (low + high) / 2
        shape.box = Self.box(low: low, high: high)
        shape.extent = [size.x, size.y]
        shape.foot = [shape.middle.x, shape.middle.y, low.z]
        // A shadow reaches about as far as the model is tall.
        let reach = SIMD2(shape.box.x, shape.box.y) + 2 * shape.box.z + 0.1 * simd_length(shape.box)
        shape.shadow = 2 * reach
        let longest = shape.box.max()
        let sides = SIMD3<UInt32>((shape.box / longest * 4_096).rounded(.up))
        let grid = shadeGrid(x: sides.x, y: sides.y, z: sides.z)
        shape.grid = Grid(
            cells: SIMD4(Float(grid.across), Float(grid.deep), Float(grid.layers), Float(grid.columns)), size: 2 * longest / Float(grid.longest)
        )
        work = shadeStep(work: work, event: .shape(triangles: UInt32(clamping: solid.triangles))).next
        // The parts are others already, in the shade there is.
        guard made != nil, let commands = queue.makeCommandBuffer() else { return }
        fillTable(commands)
        commands.commit()
    }

    /// Half the size of the model's box, and a little more.
    private static func box(low: SIMD3<Float>, high: SIMD3<Float>) -> SIMD3<Float> {
        simd_max((high - low) / 2 * 1.002, .init(repeating: 0.05))
    }

    /// Follow the model as it is turned by hand: the light stays where it is in the room.
    func turn(with model: Entity) {
        let toward = simd_normalize(model.convert(direction: source, from: nil))
        // A uniform room is 1 and the bright side adds `gain` times the fourth power of the cosine. This is the gain
        // that gives the light seen its lean: the length of its mean direction, over its amount.
        let gain = 4 * share / (1 / 3 - 0.4 * share)
        guard simd_dot(toward, lighting.toward) < 0.9998 || abs(gain - lighting.gain) > 0.05 else { return }
        lighting = Light(toward: toward, gain: gain)
        work = shadeStep(work: work, event: .light).next
    }

    /// Before every picture: one share of the work, if there is any.
    func advance() {
        guard work.stage != .rest, let commands = queue.makeCommandBuffer() else { return }
        let step = shadeStep(work: work, event: .picture)
        work = step.next
        switch step.effect {
        case .none: return
        case .draw(let from, let count): draw(commands, from: Int(from), count: Int(count))
        case .fill(let from, let count):
            if from == 0 { taken = lighting }
            var grid = shape.grid
            compute(commands, filling, into: filled, from: from, count: count) { $0.setBytes(&grid, length: MemoryLayout<Grid>.stride, index: 1) }
        case .floor(let from, let count):
            var size = shape.shadow / 2
            compute(commands, shading, into: shaded, from: from, count: count) { $0.setBytes(&size, length: MemoryLayout<SIMD2<Float>>.stride, index: 1) }
        case .show: show(commands)
        }
        commands.commit()
    }

    /// Draw some triangles, counted through one direction after the other.
    private func draw(_ commands: any MTLCommandBuffer, from: Int, count: Int) {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = atlas
        pass.colorAttachments[0].loadAction = from == 0 ? .clear : .load
        pass.colorAttachments[0].storeAction = .store
        // `skyEmpty`
        pass.colorAttachments[0].clearColor = MTLClearColor(red: -4, green: -4, blue: 0, alpha: 0)
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        defer { encoder.endEncoding() }
        let (parts, all) = solid
        guard all > 0 else { return }
        encoder.setRenderPipelineState(drawing)
        var sky = Sky(box: shape.box, toward: lighting.toward, gain: lighting.gain)
        encoder.setVertexBytes(&sky, length: MemoryLayout<Sky>.stride, index: 2)
        var at = from
        while at < from + count {
            // As many whole directions as there are, or else a piece of one.
            let start = at % all, left = from + count - at
            let whole = start == 0 ? left / all : 0
            let end = whole > 0 ? all : min(all, start + left)
            var first = UInt32(at / all)
            encoder.setVertexBytes(&first, length: MemoryLayout<UInt32>.stride, index: 3)
            var before = 0
            for part in parts {
                let triangles = part.mesh.indexCount / 3
                let low = max(start - before, 0), high = min(end - before, triangles)
                before += triangles
                guard low < high else { continue }
                var placed = Self.rows(of: part.instance.transform, from: shape.middle)
                encoder.setVertexBuffer(part.mesh.vertices, offset: 0, index: 0)
                encoder.setVertexBytes(&placed, length: MemoryLayout.size(ofValue: placed), index: 1)
                encoder.drawIndexedPrimitives(
                    type: .triangle, indexCount: (high - low) * 3, indexType: .uint32, indexBuffer: part.mesh.indices,
                    indexBufferOffset: low * 3 * MemoryLayout<UInt32>.stride, instanceCount: max(whole, 1)
                )
            }
            at += whole > 0 ? whole * all : end - start
        }
    }

    /// Work out some rows of a picture from the atlas.
    private func compute(
        _ commands: any MTLCommandBuffer, _ pipeline: any MTLComputePipelineState, into target: any MTLTexture, from: UInt32, count: UInt32,
        with set: (any MTLComputeCommandEncoder) -> Void
    ) {
        guard let encoder = commands.makeComputeCommandEncoder() else { return }
        var sky = Sky(box: shape.box, toward: taken.toward, gain: taken.gain), first = from
        encoder.setComputePipelineState(pipeline)
        encoder.setTexture(atlas, index: 0)
        encoder.setTexture(target, index: 1)
        encoder.setBytes(&sky, length: MemoryLayout<Sky>.stride, index: 0)
        set(encoder)
        encoder.setBytes(&first, length: MemoryLayout<UInt32>.stride, index: 2)
        encoder.dispatchThreads(
            MTLSize(width: target.width, height: Int(count), depth: 1), threadsPerThreadgroup: MTLSize(width: 8, height: 8, depth: 1)
        )
        encoder.endEncoding()
    }

    /// Hand all that was made to the materials at once.
    private func show(_ commands: any MTLCommandBuffer) {
        made = (shape, taken)
        let targets = [(filled, grid.replace(using: commands)), (shaded, shadow.replace(using: commands))]
        if let blit = commands.makeBlitCommandEncoder() {
            for (from, to) in targets { blit.copy(from: from, to: to) }
            blit.endEncoding()
        }
        fillTable(commands)
        spread()
    }

    /// From a part's own space to millimetres from a point.
    static func rows(of transform: [Float], from middle: SIMD3<Float>) -> (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>) {
        var transform = simd_float4x4(columnMajor: transform)
        transform.columns.3 -= SIMD4(middle, 0)
        let turned = transform.transpose
        return (turned.columns.0, turned.columns.1, turned.columns.2)
    }

    /// How broad a part is from each side, against its broadest, and how deep its faces sink into it, in the model's
    /// millimetres. Of two alike the later one shows.
    static func sink(of mesh: GPUMesh, at index: Int, of count: Int, low: SIMD3<Float>, high: SIMD3<Float>) -> SIMD4<Float> {
        sink(of: mesh, at: index, of: count, box: box(low: low, high: high))
    }

    private static func sink(of mesh: GPUMesh, at index: Int, of count: Int, box: SIMD3<Float>) -> SIMD4<Float> {
        let size = simd_max(mesh.high - mesh.low, .init(repeating: 0.001))
        let sides = SIMD3(size.y * size.z, size.z * size.x, size.x * size.y)
        return SIMD4(sides / sides.max(), simd_length(box) * 0.0004 * (1.2 - 0.2 * Float(index) / Float(count)))
    }

    func fillTable(_ commands: any MTLCommandBuffer) {
        let height = table.descriptor.height
        values = [SIMD4<Float>](repeating: .zero, count: Self.tableWidth * height)
        // The grid that is shown may still be that of the shape before.
        let under = made?.shape ?? shape, light = made?.light ?? lighting
        values[0] = under.grid.cells
        values[1] = SIMD4(light.toward, light.gain)
        values[2] = SIMD4(made == nil ? 0 : presence, 0, 0, 0)
        for (index, part) in parts.prefix(height - 1).enumerated() {
            let start = (index + 1) * Self.tableWidth
            let placed = Self.rows(of: part.instance.transform, from: under.middle)
            for (column, var row) in [placed.0, placed.1, placed.2].enumerated() {
                // In cells, from the grid's corner.
                row /= under.grid.size
                row.w += under.grid.cells[column] / 2
                let near = SIMD4<Float>(SIMD4<Float16>(row))
                values[start + column] = near
                values[start + column + 3] = row - near
            }
            if let texture = part.instance.finish.texture {
                values[start + 6] = SIMD4(texture.acrossS, texture.acrossT, texture.upS, texture.upT)
            }
            var sink = Self.sink(of: part.mesh, at: index, of: parts.count, box: shape.box)
            sink.w /= max(simd_length(SIMD3(placed.0.x, placed.1.x, placed.2.x)), 0.000_1)
            values[start + 7] = sink
        }
        for line in lines {
            let start = row(of: line) * Self.tableWidth
            let grid = under.grid.cells / 2
            let cells = SIMD4((line.middle - under.middle) / under.grid.size + SIMD3(grid.x, grid.y, grid.z), 1 / under.grid.size)
            let near = SIMD4<Float>(SIMD4<Float16>(cells))
            values[start] = near
            values[start + 3] = cells - near
            values[start + 6] = line.laid ?? .zero
        }
        sendTable(commands)
    }

    private func sendTable(_ commands: any MTLCommandBuffer) {
        let height = table.descriptor.height
        // A taller table is filled as a whole first.
        guard values.count == Self.tableWidth * height else { return }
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
