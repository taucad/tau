import Foundation
import Metal
import RealityKit
import RevZeroCore
import UIKit

/// The model in the room, kept in step with the open document. It hangs in front of the camera from the first
/// picture, and stands on a surface once one is found or the person sets it down.
///
/// Updates are incremental like the screen's: a part that did not change keeps its entity and its mesh.
@Observable
final class Room {
    private(set) var isPlaced = false
    /// 1 is life size.
    private(set) var scale: Float = 1
    /// What went wrong with the newest scene, in words.
    private(set) var problem: String?

    @ObservationIgnored let anchor = AnchorEntity(world: SIMD3<Float>.zero)
    /// Moved, turned and scaled by hand.
    @ObservationIgnored private let stand = Entity()
    /// Millimetres and Z up, as the model is.
    @ObservationIgnored private let model = Entity()
    @ObservationIgnored private var shown: [(instance: Instance, isSelected: Bool, entity: ModelEntity)] = []
    @ObservationIgnored private var meshes: [UInt64: MeshResource] = [:]
    /// Life size, in metres.
    @ObservationIgnored private var size = SIMD3<Float>(repeating: 0.1)
    /// The way the front looks: towards the camera when it was last hanging, and turned by hand since.
    @ObservationIgnored private var facing: Float = 0
    @ObservationIgnored private var turned: Float = 0
    @ObservationIgnored private var turnStart: Float?
    @ObservationIgnored private var scaleStart: Float?

    init() {
        model.transform = Transform(scale: .init(repeating: 0.001), rotation: simd_quatf(angle: -.pi / 2, axis: [1, 0, 0]))
        stand.addChild(model)
        anchor.addChild(stand)
    }

    // MARK: - Contents

    func show(_ scene: ModelScene?, selection: Range<UInt32>?) {
        let instances = scene?.build.instances.filter { $0.mode != .background } ?? []
        meshes = meshes.filter { key, _ in scene?.meshes[key] != nil }
        while shown.count > instances.count { shown.removeLast().entity.removeFromParent() }
        problem = nil
        for (index, instance) in instances.enumerated() {
            guard let source = scene?.meshes[instance.meshKey] else { continue }
            let isSelected = instance.isSelected(by: selection)
            let old = index < shown.count ? shown[index] : nil
            if let old, old.instance == instance, old.isSelected == isSelected { continue }
            do {
                let entity = old?.entity ?? ModelEntity()
                if old?.instance.meshKey != instance.meshKey {
                    let mesh = try meshes[instance.meshKey] ?? MeshResource(from: Self.mesh(source))
                    meshes[instance.meshKey] = mesh
                    entity.model = ModelComponent(mesh: mesh, materials: [])
                    let box = ShapeResource.generateBox(size: simd_max(source.high - source.low, .init(repeating: 0.1)))
                        .offsetBy(translation: (source.low + source.high) / 2)
                    entity.collision = CollisionComponent(shapes: [box], mode: .trigger)
                }
                entity.model?.materials = [Self.material(instance, isSelected: isSelected)]
                entity.transform = Transform(matrix: simd_float4x4(columnMajor: instance.transform))
                if old == nil {
                    entity.components.set(GroundingShadowComponent(castsShadow: true))
                    model.addChild(entity)
                    shown.append((instance, isSelected, entity))
                } else {
                    shown[index] = (instance, isSelected, entity)
                }
            } catch {
                problem = "This model is too large to show in the room."
                return
            }
        }
        // Stand on the surface, centred, whatever the model's own origin is.
        if let bounds = scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) {
            let base = SIMD3((low.x + high.x) / 2, (low.y + high.y) / 2, low.z)
            model.position = -(model.orientation.act(base) * 0.001)
            size = SIMD3(high.x - low.x, high.z - low.z, high.y - low.y) * 0.001
        }
    }

    /// The statement behind an entity, to select it.
    func statement(of entity: Entity) -> Range<UInt32>? {
        guard let instance = shown.first(where: { $0.entity === entity })?.instance,
              let start = instance.sourceStart, let end = instance.sourceEnd, start < end else { return nil }
        return start..<end
    }

    private static func mesh(_ source: GPUMesh) throws -> LowLevelMesh {
        let vertexCount = source.vertices.length / GPUMesh.vertexStride
        let mesh = try LowLevelMesh(descriptor: .init(
            vertexCapacity: vertexCount,
            vertexAttributes: [
                .init(semantic: .position, format: .float3, offset: 0),
                .init(semantic: .normal, format: .float3, offset: 12),
            ],
            vertexLayouts: [.init(bufferIndex: 0, bufferStride: GPUMesh.vertexStride)],
            indexCapacity: source.indexCount,
            indexType: .uint32
        ))
        mesh.withUnsafeMutableBytes(bufferIndex: 0) {
            $0.copyMemory(from: UnsafeRawBufferPointer(start: source.vertices.contents(), count: source.vertices.length))
        }
        mesh.withUnsafeMutableIndices {
            $0.copyMemory(from: UnsafeRawBufferPointer(start: source.indices.contents(), count: source.indices.length))
        }
        mesh.parts.replaceAll([
            .init(indexCount: source.indexCount, topology: .triangle, bounds: BoundingBox(min: source.low, max: source.high)),
        ])
        return mesh
    }

    private static func material(_ instance: Instance, isSelected: Bool) -> any RealityKit.Material {
        var material = PhysicallyBasedMaterial()
        let color = instance.color.flatMap(SIMD4<Float>.init) ?? [0.83, 0.85, 0.85, 1]
        material.baseColor.tint = isSelected
            ? UIColor(red: 0, green: 0.6, blue: 0.49, alpha: 1)
            : UIColor(red: CGFloat(color.x), green: CGFloat(color.y), blue: CGFloat(color.z), alpha: 1)
        material.roughness = .init(floatLiteral: instance.finish.roughness)
        material.metallic = .init(floatLiteral: instance.finish.metalness)
        // Flat shapes have one side, and a mirrored part is wound the other way.
        material.faceCulling = .none
        let alpha = instance.mode == .highlight ? 0.55 : color.w
        if alpha < 1 { material.blending = .transparent(opacity: .init(floatLiteral: alpha)) }
        return material
    }

    // MARK: - Placing

    /// From the middle of the model to its farthest corner, as it is shown.
    private var radius: Float { simd_length(size) / 2 * scale }

    /// Hang in the middle of the picture, whole, upright and facing the camera.
    func hang(in sight: Sight) {
        guard !isPlaced else { return }
        let heading = Self.heading(of: sight)
        facing = atan2(-heading.x, -heading.z)
        let distance = max(0.3, 1.15 * radius / max(sight.reach, 0.1))
        let middle = sight.origin + sight.forward * distance
        stand.position = middle - [0, size.y / 2 * scale, 0]
        stand.orientation = orientation
    }

    /// Come down on a surface, far enough away not to swallow the camera.
    func land(on point: SIMD3<Float>, in sight: Sight) {
        guard !isPlaced else { return }
        let heading = Self.heading(of: sight)
        let gap = simd_dot(point - sight.origin, heading)
        let target = point + heading * max(0, 1.2 * radius - gap)
        isPlaced = true
        stand.move(
            to: Transform(scale: stand.scale, rotation: orientation, translation: target),
            relativeTo: anchor, duration: 0.35, timingFunction: .easeOut
        )
    }

    /// Stay where the model hangs now.
    func setDown() { isPlaced = true }

    /// Hang in front of the camera again, and look for a new surface.
    func placeAgain() {
        stand.stopAllAnimations()
        endGesture()
        isPlaced = false
    }

    /// The level direction the camera looks in, which holds when it points straight down or up.
    private static func heading(of sight: Sight) -> SIMD3<Float> {
        let ahead = sight.forward - sight.up * sight.forward.y
        let level = SIMD3(ahead.x, 0, ahead.z)
        return simd_length(level) > 0.001 ? simd_normalize(level) : [0, 0, -1]
    }

    // MARK: - Handling

    /// Two fingers are turning or resizing the model.
    var isShaping: Bool { turnStart != nil || scaleStart != nil }

    /// The middle of the model's foot, in the room.
    var foot: SIMD3<Float> { stand.position }

    func move(to point: SIMD3<Float>) {
        stand.stopAllAnimations()
        stand.transform = Transform(scale: .init(repeating: scale), rotation: orientation, translation: point)
    }

    private var orientation: simd_quatf { simd_quatf(angle: facing + turned, axis: [0, 1, 0]) }

    func turn(by angle: Float) {
        let start = turnStart ?? turned
        turnStart = start
        turned = start - angle
        stand.orientation = orientation
    }

    func zoom(by factor: Float) {
        let start = scaleStart ?? scale
        scaleStart = start
        set(scale: min(max(start * factor, 0.01), 100))
    }

    func endGesture() {
        turnStart = nil
        scaleStart = nil
    }

    func lifeSize() { set(scale: 1) }

    private func set(scale: Float) {
        self.scale = scale
        stand.scale = .init(repeating: scale)
    }
}
