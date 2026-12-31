import CoreGraphics
import Foundation
import Metal
import RevZeroCore
import simd
#if os(iOS)
import UIKit
#endif

/// Laid out like `Frame` in Shaders.metal.
nonisolated struct FrameUniforms {
    var viewProjection: simd_float4x4
    var eye: SIMD4<Float>
    var background: SIMD4<Float>
    var ink: SIMD4<Float>
    var accent: SIMD4<Float>
    var viewport: SIMD2<Float>
    var edgeWidth: Float
    var gridStep: Float
    var grid: SIMD4<Float>
    /// Normal and offset of the plane whose far side is not drawn; no normal, no cut.
    var cut = SIMD4<Float>(0, 0, 0, 1)
    /// How bright a part glows that answers a finger. The other three are not used.
    var glow = SIMD4<Float>.zero
}

extension HandMarks {
    /// Over everything, the ring last. `scale` is a point's size in pixels.
    func draw(with encoder: any MTLRenderCommandEncoder, way: any MTLRenderPipelineState, hand: any MTLRenderPipelineState, scale: Float, viewport: SIMD2<Float>, palette: Renderer.Palette) {
        if !strokes.isEmpty { encoder.setRenderPipelineState(way) }
        for stroke in strokes where stroke.points.count > 1 {
            var points = [SIMD4<Float>](), along: Float = 0
            for point in stroke.points {
                let at = point * scale
                if let last = points.last { along += simd_distance(at, SIMD2(last.x, last.y)) }
                points.append(SIMD4(at.x, at.y, along, 0))
            }
            let color = stroke.isAccent ? palette.accent : palette.ink
            var uniforms = StrokeUniforms(
                viewport: viewport, width: stroke.width * scale, length: along, color: SIMD4(color.direction, stroke.strength),
                halo: SIMD4(palette.background.direction, 0.6), count: UInt32(points.count)
            )
            encoder.setVertexBytes(&uniforms, length: MemoryLayout<StrokeUniforms>.stride, index: 0)
            encoder.setFragmentBytes(&uniforms, length: MemoryLayout<StrokeUniforms>.stride, index: 0)
            encoder.setVertexBytes(&points, length: MemoryLayout<SIMD4<Float>>.stride * points.count, index: 1)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: points.count * 2)
        }
        guard var ring = ring?.scaled(by: scale, viewport: viewport, palette: palette) else { return }
        encoder.setRenderPipelineState(hand)
        encoder.setVertexBytes(&ring, length: MemoryLayout<HandUniforms>.stride, index: 0)
        encoder.setFragmentBytes(&ring, length: MemoryLayout<HandUniforms>.stride, index: 0)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
    }
}

nonisolated extension HandUniforms {
    func scaled(by scale: Float, viewport: SIMD2<Float>, palette: Renderer.Palette) -> Self {
        var one = self
        (one.ring, one.finger, one.viewport, one.radius, one.width) = (ring * scale, finger * scale, viewport, radius * scale, width * scale)
        (one.color, one.halo) = (palette.accent, SIMD4(palette.background.direction, 0.85))
        return one
    }
}

/// Laid out like `Instance` in Shaders.metal.
nonisolated struct InstanceUniforms {
    var transform: simd_float4x4
    var color: SIMD4<Float>
    /// How it is marked, metalness, roughness and whether there is a picture. 1 is selected and 2 in a hand. One that
    /// answers a finger is below zero, -1 or, when it is selected too, -2, and is as bright as the frame says.
    var look: SIMD4<Float>
    /// How a picture is laid on: across for s and t, then up for s and t.
    var laid: SIMD4<Float>
}

/// Laid out like `Move` in Shaders.metal: how far a batch is on its way.
nonisolated struct MoveUniforms {
    var offset: Float = 0
    var speed: Float = 0
    var opacity: Float = 1
    var isBent: UInt32 = 0
    /// The share of the picture's samples this is drawn on, from one end of their order to the other.
    var from: Float = 0
    var to: Float = 1
}

/// Laid out like `Earlier` in Shaders.metal.
nonisolated struct EarlierUniforms {
    var offset: Float = 0
    var speed: Float = 0
    var offsetChange: Float = 0
    var speedChange: Float = 0
    var count: UInt32 = 0
    var hasOrigins: UInt32 = 0
    var wasBent: UInt32 = 0
}

/// What a picture keeps solid while the rest is faded.
nonisolated enum Focus: Sendable {
    /// A part of the project's own model, as it was measured.
    case part(InspectedPart)
    /// A whole thing in the scene. `nil` is the project's own model.
    case thing(String?)

    func includes(_ instance: Instance) -> Bool {
        switch self {
        case .part(let part): instance.belongs(to: part)
        case .thing(let item): instance.beside == item
        }
    }
}

/// Laid out like `Scale` in Shaders.metal.
nonisolated struct ScaleUniforms {
    var first: Float
    var step: Float
    var bands: Float
    var unused: Float = 0
    var colors: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)

    init(_ legend: Legend) {
        let unit = pow(10, Float(legend.tens))
        (first, step, bands) = (Float(legend.first) * unit, Float(legend.step) * unit, Float(legend.bands))
        func color(_ band: UInt32) -> SIMD4<Float> { SIMD4(shade: legendShade(band: band, bands: legend.bands)) }
        colors = (color(0), color(1), color(2), color(3), color(4), color(5), color(6), color(7), color(8), color(9))
    }
}

/// Laid out like `Slice` in Shaders.metal.
nonisolated struct SliceUniforms {
    var corners: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
    /// Where each is in the grid, as shares of it.
    var places: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)

    /// The face of a cut through a grid of values, large enough for all of the grid.
    init(_ cut: SIMD4<Float>, through inside: CheckField.Inside) {
        let normal = cut.direction, middle = inside.point(at: SIMD3(repeating: 0.5))
        let across = normalize(cross(normal, abs(normal.z) < 0.9 ? [0, 0, 1] : [0, 1, 0])), up = cross(normal, across)
        let foot = middle + normal * (cut.w - dot(middle, normal)), reach = length(inside.size) / 2
        func corner(_ x: Float, _ y: Float) -> SIMD3<Float> { foot + across * (x * reach) + up * (y * reach) }
        let (a, b, c, d) = (corner(-1, -1), corner(1, -1), corner(-1, 1), corner(1, 1))
        corners = (SIMD4(a, 1), SIMD4(b, 1), SIMD4(c, 1), SIMD4(d, 1))
        places = (SIMD4(inside.share(of: a), 0), SIMD4(inside.share(of: b), 0), SIMD4(inside.share(of: c), 0), SIMD4(inside.share(of: d), 0))
    }
}

/// Draws a model: lit surfaces, feature edges and a ground grid.
///
/// Buffers never change once made. A new scene gets a new instance buffer, so a frame still on the GPU
/// keeps what it started with and no lock or triple buffering is needed.
final class Renderer {
    struct Palette {
        var background: SIMD4<Float>
        var ink: SIMD4<Float>
        var part: SIMD4<Float>
        var accent = SIMD4<Float>(0, 0.60, 0.49, 1)

        static let light = Palette(background: [0.976, 0.976, 0.969, 1], ink: [0.07, 0.08, 0.08, 0.62], part: [0.83, 0.85, 0.85, 1])
        static let dark = Palette(background: [0.071, 0.075, 0.075, 1], ink: [0.90, 0.94, 0.93, 0.45], part: [0.62, 0.66, 0.66, 1])
    }

    let device: any MTLDevice
    private let queue: any MTLCommandQueue
    private let surface: any MTLRenderPipelineState
    /// Surfaces that come or go, on a share of the samples of each pixel.
    private let fading: any MTLRenderPipelineState
    private let edge: any MTLRenderPipelineState
    /// Surfaces in the colours of what an analysis found, and the face of a cut through it.
    private let painted: any MTLRenderPipelineState
    private let slice: any MTLRenderPipelineState
    /// Finds how far each point of a new mesh is from where it was drawn.
    private let bend: any MTLComputePipelineState
    private let ground: any MTLRenderPipelineState
    /// The ring and the line of what is in a hand, over everything.
    private let hand: any MTLRenderPipelineState
    /// How far a joint can go, under them.
    private let way: any MTLRenderPipelineState
    private let writesDepth: any MTLDepthStencilState
    private let readsDepth: any MTLDepthStencilState
    private let ignoresDepth: any MTLDepthStencilState
    /// Bound where a part has no picture.
    private let blank: any MTLTexture

    nonisolated static let pixelFormat = MTLPixelFormat.bgra8Unorm_srgb
    private static let depthFormat = MTLPixelFormat.depth32Float
    private static let samples = 4

    /// One mesh drawn some number of times, from `first` in the instance buffer.
    fileprivate struct Batch {
        var mesh: GPUMesh
        var picture: GPUPicture?
        var first: Int
        var count: Int
        var isClear: Bool
        var bend: Bend?
        var isArriving = false
        var values: (any MTLBuffer)?
    }

    /// A scene ready to draw.
    struct Drawing {
        fileprivate var batches: [Batch] = []
        fileprivate var instances: (any MTLBuffer)?
        fileprivate var uniforms: [InstanceUniforms] = []
        /// Parts on their way, by their place in `uniforms`.
        fileprivate var paths: [(place: Int, path: GlidePath)] = []
        fileprivate var motion: Motion?
        /// Which part of the scene each of `uniforms` is.
        fileprivate var parts: [Int] = []
        /// The colours of a result, and how many times as far as it does everything is drawn to bend.
        fileprivate var paint: FieldPaint?
        fileprivate var bending: Float = 0
        /// Where a trial has each part of the scene, and how it is bent, instead of what the scene has.
        var trial: TrialFrame?
        var low = SIMD3<Float>(-50, -50, 0)
        var high = SIMD3<Float>(50, 50, 0)
        /// The height of the grid.
        var foot: Float = 0
        var isEmpty: Bool { batches.isEmpty }
    }

    init?(device: any MTLDevice) {
        guard let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary() else { return nil }
        self.device = device
        self.queue = queue

        func pipeline(_ name: String, fragment: String? = nil) -> (any MTLRenderPipelineState)? {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.label = name
            descriptor.vertexFunction = library.makeFunction(name: "\(name)_vertex")
            descriptor.fragmentFunction = library.makeFunction(name: fragment ?? "\(name)_fragment")
            descriptor.rasterSampleCount = Self.samples
            descriptor.depthAttachmentPixelFormat = Self.depthFormat
            if let color = descriptor.colorAttachments[0] {
                color.pixelFormat = Self.pixelFormat
                color.isBlendingEnabled = true
                color.sourceRGBBlendFactor = .one
                color.sourceAlphaBlendFactor = .one
                color.destinationRGBBlendFactor = .oneMinusSourceAlpha
                color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
            }
            return try? device.makeRenderPipelineState(descriptor: descriptor)
        }
        func depth(writes: Bool, compares: MTLCompareFunction = .greaterEqual) -> (any MTLDepthStencilState)? {
            let descriptor = MTLDepthStencilDescriptor()
            descriptor.depthCompareFunction = compares
            descriptor.isDepthWriteEnabled = writes
            return device.makeDepthStencilState(descriptor: descriptor)
        }
        guard let surface = pipeline("surface"), let fading = pipeline("surface", fragment: "fading_fragment"),
              let bend = library.makeFunction(name: "bend").flatMap({ try? device.makeComputePipelineState(function: $0) }), let edge = pipeline("edge"), let ground = pipeline("ground"),
              let painted = pipeline("painted"), let slice = pipeline("slice"), let hand = pipeline("hand"), let way = pipeline("way"),
              let writesDepth = depth(writes: true), let readsDepth = depth(writes: false),
              let ignoresDepth = depth(writes: false, compares: .always),
              let blank = device.makeTexture(descriptor: .texture2DDescriptor(pixelFormat: .bgra8Unorm_srgb, width: 1, height: 1, mipmapped: false))
        else { return nil }
        self.surface = surface
        self.fading = fading
        self.bend = bend
        self.edge = edge
        self.ground = ground
        self.painted = painted
        self.slice = slice
        self.hand = hand
        self.way = way
        self.ignoresDepth = ignoresDepth
        self.writesDepth = writesDepth
        self.readsDepth = readsDepth
        self.blank = blank
    }

    // MARK: - Scenes

    /// What is drawn in one go: the same mesh with the same picture.
    private nonisolated struct Kind: Hashable, Comparable {
        var mesh: UInt64
        var picture: UInt64
        var bend: ObjectIdentifier?
        var isArriving = false
        /// One part with colours of its own.
        var painted: Int?
        static func < (one: Kind, other: Kind) -> Bool { (one.mesh, one.picture, one.painted ?? -1) < (other.mesh, other.picture, other.painted ?? -1) }
    }

    /// `held` are the parts in a hand and `answering` those that answer a finger, by their places in the scene. `focus` keeps one part solid and fades the others. With `motion` the
    /// parts are on their way, and `only` leaves out the rest. `paint` colours the solid parts by a field, bent `bending`
    /// times as far as they are.
    func drawing(
        of scene: ModelScene?, selection: Range<UInt32>?, parts: Set<String> = [], held: Set<Int> = [], answering: Set<Int> = [], palette: Palette, focus: Focus? = nil,
        motion: Motion? = nil, only: Set<Int>? = nil, paint: FieldPaint? = nil, bending: Float = 0
    ) -> Drawing {
        guard let scene else { return Drawing() }
        typealias Placed = (index: Int, uniforms: InstanceUniforms)
        var groups: [Kind: (mesh: GPUMesh, bend: Bend?, values: (any MTLBuffer)?, solid: [Placed], clear: [Placed])] = [:]
        for (index, instance) in scene.build.instances.enumerated() where only?.contains(index) != false {
            guard let mesh = scene.meshes[instance.meshKey] else { continue }
            // One that could not be read counts as none.
            let texture = instance.finish.texture.flatMap { scene.pictures[$0.key] == nil ? nil : $0 }
            let isSelected = instance.isSelected(by: selection, parts: parts)
            let mark: Float = held.contains(index) ? 2 : answering.contains(index) ? (isSelected ? -2 : -1) : isSelected ? 1 : 0
            var uniforms = InstanceUniforms(
                transform: simd_float4x4(columnMajor: instance.transform),
                color: Self.color(of: instance, palette: palette),
                look: [mark, instance.finish.metalness, instance.finish.roughness, texture == nil ? 0 : 1],
                laid: texture.map { SIMD4($0.acrossS, $0.acrossT, $0.upS, $0.upT) } ?? .zero
            )
            if let focus, !focus.includes(instance) { uniforms.color.w = min(uniforms.color.w, 0.1) }
            // Only what is solid and at rest has values: they belong to its own points.
            let part = motion == nil && uniforms.color.w >= 1 && instance.mode != .background ? paint?.part(index, of: scene) : nil
            let bend = motion?.bends[index] ?? (bending > 0 ? part?.moves.map { Bend(offsets: $0, passage: nil, edges: part?.edges) } : nil)
            let kind = Kind(
                mesh: instance.meshKey, picture: texture?.key ?? 0, bend: bend.map(ObjectIdentifier.init),
                isArriving: motion?.arriving.contains(index) == true, painted: part == nil ? nil : index
            )
            if uniforms.color.w < 1 {
                groups[kind, default: (mesh, bend, nil, [], [])].clear.append((index, uniforms))
            } else {
                groups[kind, default: (part?.surface ?? mesh, bend, part?.values, [], [])].solid.append((index, uniforms))
            }
        }
        var drawing = Drawing()
        // Sorted, so the same scene always draws the same way.
        for (kind, group) in groups.sorted(by: { $0.key < $1.key }) {
            for (list, isClear) in [(group.solid, false), (group.clear, true)] where !list.isEmpty {
                drawing.batches.append(Batch(
                    mesh: group.mesh, picture: scene.pictures[kind.picture], first: drawing.uniforms.count, count: list.count, isClear: isClear,
                    bend: group.bend, isArriving: kind.isArriving, values: isClear ? nil : group.values
                ))
                for (index, uniforms) in list {
                    if let path = motion?.paths[index] { drawing.paths.append((drawing.uniforms.count, path)) }
                    drawing.uniforms.append(uniforms)
                    drawing.parts.append(index)
                }
            }
        }
        drawing.motion = motion
        if motion == nil { (drawing.paint, drawing.bending) = (paint, bending) }
        drawing.instances = buffer(drawing.uniforms)
        drawing.foot = scene.foot
        if let bounds = scene.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) {
            drawing.low = low
            drawing.high = high
        }
        return drawing
    }

    /// Where a part of the scene is drawn now.
    func place(of part: Int, in drawing: Drawing) -> simd_float4x4? {
        if let places = drawing.trial?.places, places.indices.contains(part) { return places[part] }
        guard let place = drawing.parts.firstIndex(of: part) else { return nil }
        if let shares = drawing.motion?.shares, let path = drawing.paths.first(where: { $0.place == place })?.path {
            return path.transform(offset: shares.offset, speed: shares.speed)
        }
        return drawing.uniforms[place].transform
    }

    /// What to draw one after the other. A part that a trial has bent has a mesh of its own.
    private func batches(of drawing: Drawing) -> [Batch] {
        guard let shapes = drawing.trial?.shapes, !shapes.isEmpty else { return drawing.batches }
        return drawing.batches.flatMap { batch -> [Batch] in
            let own = batch.first..<batch.first + batch.count
            guard own.contains(where: { shapes[drawing.parts[$0]] != nil }) else { return [batch] }
            return own.map { place in
                var one = batch
                (one.mesh, one.first, one.count) = (shapes[drawing.parts[place]] ?? batch.mesh, place, 1)
                return one
            }
        }
    }

    private func buffer(_ uniforms: [InstanceUniforms]) -> (any MTLBuffer)? {
        uniforms.withUnsafeBytes { bytes in
            bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
        }
    }

    /// The instances where they are now. A new buffer for each frame that moves one, for the reason above.
    private func placed(_ drawing: Drawing) -> (any MTLBuffer)? {
        if let places = drawing.trial?.places {
            var uniforms = drawing.uniforms
            for (place, part) in drawing.parts.enumerated() where places.indices.contains(part) { uniforms[place].transform = places[part] }
            return buffer(uniforms)
        }
        guard !drawing.paths.isEmpty, let shares = drawing.motion?.shares else { return drawing.instances }
        var uniforms = drawing.uniforms
        for (place, path) in drawing.paths {
            uniforms[place].transform = path.transform(offset: shares.offset, speed: shares.speed)
            uniforms[place].color = path.color(uniforms[place].color, offset: shares.offset)
        }
        return buffer(uniforms)
    }

    static func color(of instance: Instance, palette: Palette) -> SIMD4<Float> {
        switch instance.mode {
        case .solid: instance.color.flatMap(SIMD4<Float>.init) ?? palette.part
        case .highlight: [0.95, 0.35, 0.30, 0.55]
        case .background: SIMD4(palette.part.x, palette.part.y, palette.part.z, 0.22)
        }
    }

    // MARK: - Drawing

    /// Attachments that live only in tile memory: anti-aliasing and depth cost no RAM.
    final class Targets {
        let color: any MTLTexture
        let depth: any MTLTexture
        let width: Int
        let height: Int

        init?(device: any MTLDevice, width: Int, height: Int) {
            func texture(_ format: MTLPixelFormat) -> (any MTLTexture)? {
                let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: width, height: height, mipmapped: false)
                descriptor.textureType = .type2DMultisample
                descriptor.sampleCount = Renderer.samples
                descriptor.usage = .renderTarget
                descriptor.storageMode = .memoryless
                return device.makeTexture(descriptor: descriptor)
            }
            guard width > 0, height > 0, let color = texture(Renderer.pixelFormat), let depth = texture(Renderer.depthFormat) else { return nil }
            self.color = color
            self.depth = depth
            self.width = width
            self.height = height
        }
    }

    @discardableResult
    func draw(
        _ drawing: Drawing, leaving: Drawing? = nil, camera: Camera, palette: Palette, scale: Float, targets: Targets,
        into texture: any MTLTexture, presenting drawable: (any MTLDrawable)? = nil, isOpaque: Bool = true, cut: SIMD4<Float>? = nil,
        lines: Bool = true, grid: Bool = true, glow: Float = 0, held mark: HandMarks? = nil, onFinish: (@MainActor @Sendable (_ milliseconds: Double) -> Void)? = nil
    ) -> (any MTLCommandBuffer)? {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = targets.color
        pass.colorAttachments[0].resolveTexture = texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .multisampleResolve
        let background = palette.background
        pass.colorAttachments[0].clearColor = isOpaque ? MTLClearColor(
            red: Self.linear(background.x), green: Self.linear(background.y), blue: Self.linear(background.z), alpha: 1
        ) : MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.depthAttachment.texture = targets.depth
        pass.depthAttachment.loadAction = .clear
        pass.depthAttachment.storeAction = .dontCare
        pass.depthAttachment.clearDepth = 0
        guard let commands = queue.makeCommandBuffer() else { return nil }
        if let motion = drawing.motion, !motion.steps.isEmpty {
            // Asked for again with the next frame when this one is lost.
            guard Self.take(motion.steps, in: commands, with: bend) else { return nil }
            motion.steps = []
        }
        guard let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return nil }

        let size = SIMD2<Float>(Float(targets.width), Float(targets.height))
        let (low, high) = drawing.motion?.box(low: drawing.low, high: drawing.high) ?? (drawing.low, drawing.high)
        let extent = max(length(high - low), 20)
        let center = (low + high) / 2
        var frame = FrameUniforms(
            viewProjection: camera.viewProjection(aspect: size.x / size.y), eye: SIMD4(camera.position, drawing.paint == nil ? 1 : 0),
            background: palette.background, ink: palette.ink, accent: palette.accent, viewport: size,
            edgeWidth: 0.55 * scale,
            // Ten millimetre squares for something hand-sized, scaled in tens from there.
            gridStep: pow(10, (log10(extent) - 0.8).rounded(.down)),
            grid: SIMD4(center.x, center.y, drawing.motion?.foot(drawing.foot) ?? drawing.foot, extent * 1.6)
        )
        if let cut { frame.cut = cut }
        frame.glow.x = glow
        encoder.setVertexBytes(&frame, length: MemoryLayout<FrameUniforms>.stride, index: 2)
        encoder.setFragmentBytes(&frame, length: MemoryLayout<FrameUniforms>.stride, index: 2)
        let layers: [(Drawing, [Batch], (any MTLBuffer)?, Bool)] = [(drawing, batches(of: drawing), placed(drawing), false)]
            + (leaving.map { [($0, $0.batches, placed($0), true)] } ?? [])
        let arrived = drawing.motion?.arrived ?? 1
        if let paint = drawing.paint {
            var scale = ScaleUniforms(paint.legend)
            encoder.setFragmentBytes(&scale, length: MemoryLayout<ScaleUniforms>.stride, index: 6)
            if let cut, let inside = paint.field.inside, let texture = paint.inside {
                var face = SliceUniforms(cut, through: inside)
                encoder.setDepthStencilState(writesDepth)
                encoder.setRenderPipelineState(slice)
                encoder.setVertexBytes(&face, length: MemoryLayout<SliceUniforms>.stride, index: 0)
                encoder.setFragmentTexture(texture, index: 1)
                encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
            }
        }

        for isClear in [false, true] {
            if isClear, grid {
                encoder.setDepthStencilState(readsDepth)
                encoder.setRenderPipelineState(ground)
                encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
            }
            for (drawing, all, instances, isLeaving) in layers {
                encoder.setVertexBuffer(instances, offset: 0, index: 1)
                let shares = drawing.motion?.shares
                let batches = all.filter { $0.isClear == isClear }
                func uniforms(_ batch: Batch) -> MoveUniforms {
                    var move = MoveUniforms(offset: shares?.offset ?? drawing.bending, speed: shares?.speed ?? 0, isBent: batch.bend == nil ? 0 : 1)
                    if isLeaving {
                        (move.opacity, move.from) = (1 - arrived, arrived)
                    } else if batch.isArriving {
                        (move.opacity, move.to) = (arrived, arrived)
                    }
                    return move
                }
                func bind(_ batch: Batch, _ move: MoveUniforms) {
                    var move = move
                    encoder.setVertexBytes(&move, length: MemoryLayout<MoveUniforms>.stride, index: 4)
                    encoder.setFragmentBytes(&move, length: MemoryLayout<MoveUniforms>.stride, index: 4)
                    // Bound even where nothing is read, which Metal asks for.
                    encoder.setVertexBuffer(batch.bend?.offsets ?? batch.mesh.vertices, offset: 0, index: 3)
                }
                encoder.setDepthStencilState(isClear ? readsDepth : writesDepth)
                for batch in batches {
                    var move = uniforms(batch)
                    // A solid part keeps its samples whole, so that what is behind it stays hidden.
                    let isFading = !isClear && (isLeaving || batch.isArriving)
                    if !isClear { move.opacity = 1 }
                    encoder.setRenderPipelineState(isFading ? fading : batch.values == nil ? surface : painted)
                    if let values = batch.values { encoder.setVertexBuffer(values, offset: 0, index: 6) }
                    bind(batch, move)
                    encoder.setVertexBuffer(batch.mesh.vertices, offset: 0, index: 0)
                    encoder.setFragmentTexture(batch.picture?.texture ?? blank, index: 0)
                    encoder.drawIndexedPrimitives(
                        type: .triangle, indexCount: batch.mesh.indexCount, indexType: .uint32, indexBuffer: batch.mesh.indices,
                        indexBufferOffset: 0, instanceCount: batch.count, baseVertex: 0, baseInstance: batch.first
                    )
                }
                guard lines else { continue }
                encoder.setDepthStencilState(readsDepth)
                encoder.setRenderPipelineState(edge)
                for batch in batches where batch.mesh.edgeCount > 0 {
                    var move = uniforms(batch)
                    if batch.bend?.edges == nil { move.isBent = 0 }
                    bind(batch, move)
                    encoder.setVertexBuffer(batch.mesh.edges, offset: 0, index: 0)
                    encoder.setVertexBuffer(batch.bend?.edges ?? batch.mesh.edges, offset: 0, index: 5)
                    encoder.drawPrimitives(
                        type: .triangle, vertexStart: 0, vertexCount: batch.mesh.edgeCount * 6,
                        instanceCount: batch.count, baseInstance: batch.first
                    )
                }
            }
        }
        if let mark {
            encoder.setDepthStencilState(ignoresDepth)
            mark.draw(with: encoder, way: way, hand: hand, scale: scale, viewport: size, palette: palette)
        }
        encoder.endEncoding()
        if let drawable { commands.present(drawable) }
        if let onFinish {
            commands.addCompletedHandler { @Sendable done in
                let milliseconds = (done.gpuEndTime - done.gpuStartTime) * 1_000
                Task { @MainActor in onFinish(milliseconds) }
            }
        }
        commands.commit()
        return commands
    }

    /// Work out where the points of new meshes start from. It takes the place and speed they are drawn with now.
    static func take(_ steps: [Motion.Step], in commands: any MTLCommandBuffer, with bend: any MTLComputePipelineState) -> Bool {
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
            let width = bend.threadExecutionWidth
            encoder.dispatchThreadgroups(
                MTLSize(width: (count + width - 1) / width, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: width, height: 1, depth: 1)
            )
        }
        encoder.endEncoding()
        return true
    }

    /// A square PNG that is see-through where there is no model, so it suits a light and a dark project list.
    func thumbnail(of scene: ModelScene, size: Int) async -> Data? {
        let (drawing, camera) = portrait(of: scene)
        guard let pixels = await drawn(drawing, camera: camera, size: size, isOpaque: false) else { return nil }
        return await Self.png(pixels, size: size)
    }

    /// The same, to be shown at once.
    func still(of scene: ModelScene, size: Int) async -> UIImage? {
        let (drawing, camera) = portrait(of: scene)
        return await picture(drawing, camera: camera, size: size, isOpaque: false)
    }

    /// What the still picture of a project shows, and from where. A model that turns under a finger begins with the same.
    func portrait(of scene: ModelScene) -> (drawing: Drawing, camera: Camera) {
        let drawing = drawing(of: scene, selection: nil, palette: .light)
        return (drawing, Camera().facing(.corner).framing(low: drawing.low, high: drawing.high, aspect: 1))
    }

    /// How heavy its lines are.
    static let portraitScale: Float = 2

    /// The model from every side, one picture after another, so that the main thread and the screen keep their pace.
    /// `nil` when it could not be drawn whole, as when the app has left the screen.
    ///
    /// With `part` only that part of an assembly is drawn, as large as the pictures allow. `begin` gets the first side as
    /// soon as it is there.
    func turntable(of scene: ModelScene, part: String? = nil, sides: Int = Turntable.count, begin: (Data) -> Void = { _ in }) async -> [Data]? {
        let only = part.map { part in Set(scene.build.instances.indices.filter { scene.build.instances[$0].name == part }) }
        let drawing = drawing(of: scene, selection: nil, palette: .light, only: only)
        let size = Turntable.size
        guard !drawing.isEmpty, let targets = Targets(device: device, width: size, height: size), let canvas = Canvas(size, on: device) else { return nil }
        // Framed by the ball around the model, so no side of it leaves the picture.
        let box = part.flatMap { scene.box(of: nil, parts: [$0]) } ?? (drawing.low, drawing.high)
        var camera = Camera().facing(.corner).framing(low: box.low, high: box.high, aspect: 1)
        var pictures: [Data] = []
        for side in 0..<sides {
            guard !Task.isCancelled else { return nil }
            var commands: (any MTLCommandBuffer)?
            await withCheckedContinuation { done in
                commands = draw(
                    drawing, camera: camera, palette: .light, scale: 1, targets: targets, into: canvas.texture, isOpaque: false, grid: false,
                    onFinish: { _ in done.resume() }
                )
                if commands == nil { done.resume() }
            }
            guard commands?.status == .completed, let picture = await Self.png(canvas.pixels(), size: size) else { return nil }
            pictures.append(picture)
            if side == 0, !Task.isCancelled { begin(picture) }
            camera.yaw += 2 * .pi / Float(Turntable.count)
        }
        return pictures
    }

    @concurrent private nonisolated static func png(_ pixels: Data, size: Int) async -> Data? {
        image(of: pixels, size: size, isOpaque: false).flatMap { UIImage(cgImage: $0).pngData() }
    }

    /// The model from one of its sides, whole.
    func closeUp(of scene: ModelScene, from direction: ViewDirection, size: Int) async -> Data? {
        guard let box = box(of: scene, in: nil) else { return nil }
        return await closeUp(of: scene, like: Vantage(version: "", direction: direction, low: box.low, high: box.high), focus: nil, size: size)
    }

    /// A result as it is on the screen, without the marks and the scale, and seen from `camera`.
    func picture(of scene: ModelScene, in paint: FieldPaint, bending: Float, camera: Camera, cut: SIMD4<Float>?, size: Int) async -> CGImage? {
        let drawing = drawing(of: scene, selection: nil, palette: .light, paint: paint, bending: bending)
        guard let pixels = await drawn(drawing, camera: camera, size: size, isOpaque: true, cut: cut) else { return nil }
        return Self.image(of: pixels, size: size, isOpaque: true)
    }

    /// What the assistant sees: a square JPEG, which uploads several times faster than a PNG.
    func closeUp(of scene: ModelScene, like sight: Vantage, focus: Focus?, size: Int) async -> Data? {
        let drawing = drawing(of: scene, selection: nil, palette: .light, focus: focus)
        let camera = Camera().facing(sight.aim).framing(target: sight.target, radius: sight.radius, aspect: 1)
        guard let pixels = await drawn(drawing, camera: camera, size: size, isOpaque: true, cut: sight.cut) else { return nil }
        return await Self.jpeg(pixels, size: size)
    }

    /// Where something is in a picture, because the whole model can stand somewhere else than where it was made. `nil` when
    /// nothing of it is drawn, and of everything without a `focus`.
    func box(of scene: ModelScene, in focus: Focus?) -> (low: SIMD3<Float>, high: SIMD3<Float>)? {
        guard let focus else {
            let drawing = drawing(of: scene, selection: nil, palette: .light)
            return drawing.isEmpty ? nil : (drawing.low, drawing.high)
        }
        var corners: [SIMD3<Float>] = []
        for instance in scene.build.instances where focus.includes(instance) {
            guard let mesh = scene.meshes[instance.meshKey] else { continue }
            let transform = simd_float4x4(columnMajor: instance.transform)
            for corner in 0..<8 {
                let point = SIMD4(corner & 1 == 0 ? mesh.low.x : mesh.high.x, corner & 2 == 0 ? mesh.low.y : mesh.high.y, corner & 4 == 0 ? mesh.low.z : mesh.high.z, 1)
                let placed = transform * point
                corners.append(SIMD3(placed.x, placed.y, placed.z))
            }
        }
        guard let first = corners.first else { return nil }
        return corners.dropFirst().reduce((first, first)) { (simd_min($0.0, $1), simd_max($0.1, $1)) }
    }

    @concurrent private nonisolated static func jpeg(_ pixels: Data, size: Int) async -> Data? {
        image(of: pixels, size: size, isOpaque: true).flatMap { UIImage(cgImage: $0).jpegData(compressionQuality: 0.85) }
    }

    func picture(_ drawing: Drawing, leaving: Drawing? = nil, camera: Camera, size: Int, isOpaque: Bool) async -> UIImage? {
        await drawn(drawing, leaving: leaving, camera: camera, size: size, isOpaque: isOpaque)
            .flatMap { Self.image(of: $0, size: size, isOpaque: isOpaque) }.map { UIImage(cgImage: $0) }
    }

    /// The graphics processor draws it while the main thread goes on.
    private func drawn(_ drawing: Drawing, leaving: Drawing? = nil, camera: Camera, size: Int, isOpaque: Bool, cut: SIMD4<Float>? = nil) async -> Data? {
        guard !drawing.isEmpty, let targets = Targets(device: device, width: size, height: size), let canvas = Canvas(size, on: device) else { return nil }
        var commands: (any MTLCommandBuffer)?
        await withCheckedContinuation { done in
            commands = draw(
                drawing, leaving: leaving, camera: camera, palette: .light, scale: Self.portraitScale, targets: targets, into: canvas.texture,
                isOpaque: isOpaque, cut: cut, onFinish: { _ in done.resume() }
            )
            if commands == nil { done.resume() }
        }
        // Not drawn when the app has just left the screen. What the texture holds then is no picture.
        guard commands?.status == .completed else { return nil }
        return await canvas.pixels()
    }

    private nonisolated static func image(of pixels: Data, size: Int, isOpaque: Bool) -> CGImage? {
        guard let provider = CGDataProvider(data: pixels as CFData), let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return CGImage(
            width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: size * 4, space: space,
            bitmapInfo: CGBitmapInfo(rawValue: (isOpaque ? CGImageAlphaInfo.noneSkipFirst : .premultipliedFirst).rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
        )
    }

    private static func linear(_ value: Float) -> Double {
        let v = Double(value)
        return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
    }
}

/// A square to draw a picture on.
private nonisolated final class Canvas: Sendable {
    // Read only once the graphics processor is done with it, by whoever waited for that.
    nonisolated(unsafe) let texture: any MTLTexture // lint: allow never drawn on and read at once

    init?(_ size: Int, on device: any MTLDevice) {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Renderer.pixelFormat, width: size, height: size, mipmapped: false)
        descriptor.usage = .renderTarget
        descriptor.storageMode = .shared
        guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
        self.texture = texture
    }

    /// Copied away from the main thread, which 96 pictures of a part kept busy.
    @concurrent func pixels() async -> Data {
        let size = texture.width
        var pixels = Data(count: size * size * 4)
        pixels.withUnsafeMutableBytes { bytes in
            guard let base = bytes.baseAddress else { return }
            texture.getBytes(base, bytesPerRow: size * 4, from: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0)
        }
        return pixels
    }
}

nonisolated extension Instance {
    /// Made by the same statement. One in a loop makes several parts, which then stay solid together.
    func belongs(to part: InspectedPart) -> Bool {
        // The parts that were measured are those of the project's own model.
        guard beside == nil else { return false }
        // A part of an assembly has a name in place of a statement, without the assembly's own.
        if let name, sourceStart == nil { return name.split(separator: "/").dropFirst().joined(separator: "/") == part.name }
        return sourceStart == part.sourceStart && sourceEnd == part.sourceEnd
    }

    /// A tapped statement selects the parts it makes, and a part is selected from any row inside it. A tapped
    /// part is selected by its name, which leaves out others from the same statement.
    func isSelected(by selection: Range<UInt32>?, parts: Set<String> = []) -> Bool {
        if !parts.isEmpty { return name.map(parts.contains) == true }
        guard let selection, let start = sourceStart, let end = sourceEnd else { return false }
        return (selection.lowerBound <= start && end <= selection.upperBound) || (start <= selection.lowerBound && selection.upperBound <= end)
    }
}

nonisolated extension ModelScene {
    /// The box around what is selected, or `nil` when nothing is.
    func box(of selection: Range<UInt32>?, parts: Set<String>) -> (low: SIMD3<Float>, high: SIMD3<Float>)? {
        var box: (low: SIMD3<Float>, high: SIMD3<Float>)?
        for instance in build.instances where instance.isSelected(by: selection, parts: parts) {
            guard let mesh = meshes[instance.meshKey] else { continue }
            let place = simd_float4x4(columnMajor: instance.transform)
            for corner in 0..<8 {
                let side = SIMD3<Float>(corner & 1 == 0 ? 0 : 1, corner & 2 == 0 ? 0 : 1, corner & 4 == 0 ? 0 : 1)
                let point = place * SIMD4(mesh.low + (mesh.high - mesh.low) * side, 1)
                let spot = SIMD3(point.x, point.y, point.z)
                box = box.map { (simd_min($0.low, spot), simd_max($0.high, spot)) } ?? (spot, spot)
            }
        }
        return box
    }
}

nonisolated extension simd_float4x4 {
    init(columnMajor v: [Float]) {
        guard v.count == 16 else { self = matrix_identity_float4x4; return }
        self.init(columns: (
            SIMD4(v[0], v[1], v[2], v[3]), SIMD4(v[4], v[5], v[6], v[7]),
            SIMD4(v[8], v[9], v[10], v[11]), SIMD4(v[12], v[13], v[14], v[15])
        ))
    }

    /// Column after column, as an instance has them.
    var numbers: [Float] { [columns.0, columns.1, columns.2, columns.3].flatMap { [$0.x, $0.y, $0.z, $0.w] } }
}

nonisolated extension SIMD4<Float> {
    /// From `0xRRGGBB`.
    init(shade: UInt32) { self.init(Float(shade >> 16 & 0xFF) / 255, Float(shade >> 8 & 0xFF) / 255, Float(shade & 0xFF) / 255, 1) }
}

nonisolated extension SIMD3<Float> {
    init?(_ values: [Double]) {
        guard values.count == 3 else { return nil }
        self.init(Float(values[0]), Float(values[1]), Float(values[2]))
    }
}

nonisolated extension SIMD4<Float> {
    init?(_ values: [Float]) {
        guard values.count == 4 else { return nil }
        self.init(values[0], values[1], values[2], values[3])
    }
}
