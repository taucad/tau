import CoreGraphics
import Foundation
import Metal
import RevZeroCore
import simd
import UIKit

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
}

/// Laid out like `Instance` in Shaders.metal.
nonisolated struct InstanceUniforms {
    var transform: simd_float4x4
    var color: SIMD4<Float>
    /// Selected, metalness, roughness and whether there is a picture.
    var look: SIMD4<Float>
    /// How a picture is laid on: across for s and t, then up for s and t.
    var laid: SIMD4<Float>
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
    private let edge: any MTLRenderPipelineState
    private let ground: any MTLRenderPipelineState
    private let writesDepth: any MTLDepthStencilState
    private let readsDepth: any MTLDepthStencilState
    /// Bound where a part has no picture.
    private let blank: any MTLTexture

    static let pixelFormat = MTLPixelFormat.bgra8Unorm_srgb
    private static let depthFormat = MTLPixelFormat.depth32Float
    private static let samples = 4

    /// One mesh drawn some number of times, from `first` in the instance buffer.
    fileprivate struct Batch {
        var mesh: GPUMesh
        var picture: GPUPicture?
        var first: Int
        var count: Int
        var isClear: Bool
    }

    /// A scene ready to draw.
    struct Drawing {
        fileprivate var batches: [Batch] = []
        fileprivate var instances: (any MTLBuffer)?
        var low = SIMD3<Float>(-50, -50, 0)
        var high = SIMD3<Float>(50, 50, 0)
        var isEmpty: Bool { batches.isEmpty }
    }

    init?(device: any MTLDevice) {
        guard let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary() else { return nil }
        self.device = device
        self.queue = queue

        func pipeline(_ name: String) -> (any MTLRenderPipelineState)? {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.label = name
            descriptor.vertexFunction = library.makeFunction(name: "\(name)_vertex")
            descriptor.fragmentFunction = library.makeFunction(name: "\(name)_fragment")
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
        func depth(writes: Bool) -> (any MTLDepthStencilState)? {
            let descriptor = MTLDepthStencilDescriptor()
            descriptor.depthCompareFunction = .greaterEqual
            descriptor.isDepthWriteEnabled = writes
            return device.makeDepthStencilState(descriptor: descriptor)
        }
        guard let surface = pipeline("surface"), let edge = pipeline("edge"), let ground = pipeline("ground"),
              let writesDepth = depth(writes: true), let readsDepth = depth(writes: false),
              let blank = device.makeTexture(descriptor: .texture2DDescriptor(pixelFormat: .bgra8Unorm_srgb, width: 1, height: 1, mipmapped: false))
        else { return nil }
        self.surface = surface
        self.edge = edge
        self.ground = ground
        self.writesDepth = writesDepth
        self.readsDepth = readsDepth
        self.blank = blank
    }

    // MARK: - Scenes

    /// What is drawn in one go: the same mesh with the same picture.
    private nonisolated struct Kind: Hashable, Comparable {
        var mesh: UInt64
        var picture: UInt64
        static func < (one: Kind, other: Kind) -> Bool { (one.mesh, one.picture) < (other.mesh, other.picture) }
    }

    /// `held` are the names of parts in a hand. `focus` keeps one part solid and fades the others.
    func drawing(
        of scene: ModelScene?, selection: Range<UInt32>?, part: String? = nil, held: Set<String> = [], palette: Palette, focus: InspectedPart? = nil
    ) -> Drawing {
        guard let scene else { return Drawing() }
        var groups: [Kind: (mesh: GPUMesh, solid: [InstanceUniforms], clear: [InstanceUniforms])] = [:]
        for instance in scene.build.instances {
            guard let mesh = scene.meshes[instance.meshKey] else { continue }
            // One that could not be read counts as none.
            let texture = instance.finish.texture.flatMap { scene.pictures[$0.key] == nil ? nil : $0 }
            let isMarked = instance.isSelected(by: selection, part: part) || instance.name.map(held.contains) == true
            var uniforms = InstanceUniforms(
                transform: simd_float4x4(columnMajor: instance.transform),
                color: Self.color(of: instance, palette: palette),
                look: [isMarked ? 1 : 0, instance.finish.metalness, instance.finish.roughness, texture == nil ? 0 : 1],
                laid: texture.map { SIMD4($0.acrossS, $0.acrossT, $0.upS, $0.upT) } ?? .zero
            )
            let kind = Kind(mesh: instance.meshKey, picture: texture?.key ?? 0)
            if let focus, !instance.belongs(to: focus) { uniforms.color.w = min(uniforms.color.w, 0.1) }
            if uniforms.color.w < 1 {
                groups[kind, default: (mesh, [], [])].clear.append(uniforms)
            } else {
                groups[kind, default: (mesh, [], [])].solid.append(uniforms)
            }
        }
        var drawing = Drawing()
        var instances: [InstanceUniforms] = []
        // Sorted, so the same scene always draws the same way.
        for (kind, group) in groups.sorted(by: { $0.key < $1.key }) {
            for (list, isClear) in [(group.solid, false), (group.clear, true)] where !list.isEmpty {
                drawing.batches.append(Batch(
                    mesh: group.mesh, picture: scene.pictures[kind.picture], first: instances.count, count: list.count, isClear: isClear
                ))
                instances += list
            }
        }
        drawing.instances = instances.withUnsafeBytes { bytes in
            bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
        }
        if let bounds = scene.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) {
            drawing.low = low
            drawing.high = high
        }
        return drawing
    }

    private static func color(of instance: Instance, palette: Palette) -> SIMD4<Float> {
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
        _ drawing: Drawing, camera: Camera, palette: Palette, scale: Float, targets: Targets,
        into texture: any MTLTexture, presenting drawable: (any MTLDrawable)? = nil, isOpaque: Bool = true, cut: SIMD4<Float>? = nil,
        lines: Bool = true, grid: Bool = true, onFinish: (@MainActor @Sendable () -> Void)? = nil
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
        guard let commands = queue.makeCommandBuffer(), let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return nil }

        let size = SIMD2<Float>(Float(targets.width), Float(targets.height))
        let extent = max(length(drawing.high - drawing.low), 20)
        let center = (drawing.low + drawing.high) / 2
        var frame = FrameUniforms(
            viewProjection: camera.viewProjection(aspect: size.x / size.y), eye: SIMD4(camera.position, 1),
            background: palette.background, ink: palette.ink, accent: palette.accent, viewport: size,
            edgeWidth: 0.55 * scale,
            // Ten millimetre squares for something hand-sized, scaled in tens from there.
            gridStep: pow(10, (log10(extent) - 0.8).rounded(.down)),
            grid: SIMD4(center.x, center.y, min(drawing.low.z, 0), extent * 1.6)
        )
        if let cut { frame.cut = cut }
        encoder.setVertexBytes(&frame, length: MemoryLayout<FrameUniforms>.stride, index: 2)
        encoder.setFragmentBytes(&frame, length: MemoryLayout<FrameUniforms>.stride, index: 2)
        encoder.setVertexBuffer(drawing.instances, offset: 0, index: 1)

        for isClear in [false, true] {
            if isClear {
                encoder.setDepthStencilState(readsDepth)
                if grid {
                    encoder.setRenderPipelineState(ground)
                    encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
                }
            }
            let batches = drawing.batches.filter { $0.isClear == isClear }
            encoder.setDepthStencilState(isClear ? readsDepth : writesDepth)
            encoder.setRenderPipelineState(surface)
            for batch in batches {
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
                encoder.setVertexBuffer(batch.mesh.edges, offset: 0, index: 0)
                encoder.drawPrimitives(
                    type: .triangle, vertexStart: 0, vertexCount: batch.mesh.edgeCount * 6,
                    instanceCount: batch.count, baseInstance: batch.first
                )
            }
        }
        encoder.endEncoding()
        if let drawable { commands.present(drawable) }
        if let onFinish { commands.addCompletedHandler { @Sendable _ in Task { @MainActor in onFinish() } } }
        commands.commit()
        return commands
    }

    /// A square PNG that is see-through where there is no model, so it suits a light and a dark project list.
    func thumbnail(of scene: ModelScene, size: Int) -> Data? {
        let drawing = drawing(of: scene, selection: nil, palette: .light)
        let camera = Camera().facing(.corner).framing(low: drawing.low, high: drawing.high, aspect: 1)
        return picture(drawing, camera: camera, size: size, isOpaque: false)?.pngData()
    }

    /// The model from every side, one picture after another, so that the main thread and the screen keep their pace.
    /// `nil` when it could not be drawn whole, as when the app has left the screen.
    func turntable(of scene: ModelScene) async -> [Data]? {
        let drawing = drawing(of: scene, selection: nil, palette: .light)
        let size = Turntable.size
        guard !drawing.isEmpty, let targets = Targets(device: device, width: size, height: size), let texture = canvas(size) else { return nil }
        // Framed by the ball around the model, so no side of it leaves the picture.
        var camera = Camera().facing(.corner).framing(low: drawing.low, high: drawing.high, aspect: 1)
        var pictures: [Data] = []
        for _ in 0..<Turntable.count {
            guard !Task.isCancelled else { return nil }
            var commands: (any MTLCommandBuffer)?
            await withCheckedContinuation { done in
                commands = draw(
                    drawing, camera: camera, palette: .light, scale: 1, targets: targets, into: texture, isOpaque: false, grid: false,
                    onFinish: { done.resume() }
                )
                if commands == nil { done.resume() }
            }
            guard commands?.status == .completed, let picture = await Self.png(pixels(of: texture), size: size) else { return nil }
            pictures.append(picture)
            camera.yaw += 2 * .pi / Float(Turntable.count)
        }
        return pictures
    }

    @concurrent private nonisolated static func png(_ pixels: Data, size: Int) async -> Data? {
        image(of: pixels, size: size, isOpaque: false).flatMap { UIImage(cgImage: $0).pngData() }
    }

    /// What the assistant sees: a square JPEG, which uploads several times faster than a PNG, and the width it covers.
    func closeUp(of scene: ModelScene, from direction: ViewDirection, part: InspectedPart?, size: Int) -> (data: Data, width: Float)? {
        let drawing = drawing(of: scene, selection: nil, palette: .light, focus: part)
        let low = part.flatMap { SIMD3<Float>($0.min) } ?? drawing.low
        let high = part.flatMap { SIMD3<Float>($0.max) } ?? drawing.high
        let camera = Camera().facing(direction).framing(low: low, high: high, aspect: 1)
        let cut = direction.cut.map { SIMD4($0, dot($0, (low + high) / 2)) }
        guard let data = picture(drawing, camera: camera, size: size, isOpaque: true, cut: cut)?.jpegData(compressionQuality: 0.85) else { return nil }
        return (data, 2 * camera.distance * tan(Camera.fieldOfView / 2))
    }

    private func picture(_ drawing: Drawing, camera: Camera, size: Int, isOpaque: Bool, cut: SIMD4<Float>? = nil) -> UIImage? {
        guard !drawing.isEmpty, let targets = Targets(device: device, width: size, height: size), let texture = canvas(size) else { return nil }
        // Waiting takes a few milliseconds, and only when a picture is asked for.
        draw(drawing, camera: camera, palette: .light, scale: 2, targets: targets, into: texture, isOpaque: isOpaque, cut: cut)?.waitUntilCompleted()
        return Self.image(of: pixels(of: texture), size: size, isOpaque: isOpaque).map { UIImage(cgImage: $0) }
    }

    /// A square to draw a picture on.
    private func canvas(_ size: Int) -> (any MTLTexture)? {
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Self.pixelFormat, width: size, height: size, mipmapped: false)
        descriptor.usage = .renderTarget
        descriptor.storageMode = .shared
        return device.makeTexture(descriptor: descriptor)
    }

    private func pixels(of texture: any MTLTexture) -> Data {
        let size = texture.width
        var pixels = Data(count: size * size * 4)
        pixels.withUnsafeMutableBytes { bytes in
            guard let base = bytes.baseAddress else { return }
            texture.getBytes(base, bytesPerRow: size * 4, from: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0)
        }
        return pixels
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

nonisolated extension Instance {
    /// Made by the same statement. One in a loop makes several parts, which then stay solid together.
    func belongs(to part: InspectedPart) -> Bool {
        // A part of an assembly has a name in place of a statement, without the assembly's own.
        if let name { return name.split(separator: "/").dropFirst().joined(separator: "/") == part.name }
        return sourceStart == part.sourceStart && sourceEnd == part.sourceEnd
    }

    /// A tapped statement selects the parts it makes, and a part is selected from any row inside it. A part of an
    /// assembly is selected by its name.
    func isSelected(by selection: Range<UInt32>?, part: String? = nil) -> Bool {
        if let name { return name == part }
        guard let selection, let start = sourceStart, let end = sourceEnd else { return false }
        return (selection.lowerBound <= start && end <= selection.upperBound) || (start <= selection.lowerBound && selection.upperBound <= end)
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
