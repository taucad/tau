import Foundation
import Metal
import RealityKit
import RevZeroCore
import UIKit

/// The model in the room, kept in step with the open document. It hangs in front of the camera from the first
/// picture, and stands on a surface once one is found or the person sets it down.
///
/// Three things keep it still. It hangs on an anchor of ARKit's at its own foot, which ARKit corrects as it learns the
/// room. It is brought to the height of its surface only when many looks agree (`roomStep`, proved in `core/proofs`).
/// And a new size of the model changes nothing about where it stands.
///
/// Updates are incremental like the screen's: a part that did not change keeps its entity and its mesh.
@Observable
final class Room {
    private(set) var phase = RoomPhase.hanging
    @ObservationIgnored private var placement = roomInitial()
    /// 1 is life size.
    private(set) var scale: Float = 1
    /// Two fingers turn the model and leave its size alone.
    var holdsSize = UserDefaults.standard.bool(forKey: "holdsSize") {
        didSet { UserDefaults.standard.set(holdsSize, forKey: "holdsSize") }
    }
    /// What went wrong with the newest scene, in words.
    private(set) var problem: String?

    /// The room's own origin.
    @ObservationIgnored let anchor = AnchorEntity(world: SIMD3<Float>.zero)
    /// Goes where ARKit's anchor goes.
    @ObservationIgnored private let ground = Entity()
    /// Moved, turned and scaled by hand. Its origin is the middle of the model's foot.
    @ObservationIgnored private let stand = Entity()
    /// Millimetres and Z up, as the model is.
    @ObservationIgnored private let model = Entity()
    /// Without `light` there is nothing to draw a glide with, and a new model is shown at once.
    @ObservationIgnored private let glider: Glider?
    @ObservationIgnored private var plain: ModelScene?
    private var scene: ModelScene? { glider?.scene ?? plain }
    private var motion: Motion? { glider?.motion }
    @ObservationIgnored private var selection: (range: Range<UInt32>?, part: String?) = (nil, nil)
    @ObservationIgnored private var shown: [Shown] = []
    /// Parts that the model no longer has, as they were seen last, while they fade.
    @ObservationIgnored private var leaving: [Shown] = []
    /// Meshes on their way to the ones in `meshes`, which stay as they were built.
    @ObservationIgnored private var bends: [ObjectIdentifier: RoomBend] = [:]
    @ObservationIgnored private var meshes: [UInt64: MeshResource] = [:]
    /// Nothing without it but plain light and no shadow.
    @ObservationIgnored private let light: RoomLight?
    @ObservationIgnored private var sinceGlance: TimeInterval = 0
    /// Life size, in metres.
    @ObservationIgnored private var size = SIMD3<Float>(repeating: 0.1)
    /// The place of the model's plan that stands on `stand`, in the model's millimetres.
    @ObservationIgnored private var middle: SIMD2<Float>?
    /// From `middle` to the one before, which is on its way too.
    @ObservationIgnored private var aside = SIMD2<Float>.zero
    /// Where the foot is going, on the ground.
    @ObservationIgnored private var goal = SIMD3<Float>.zero
    @ObservationIgnored private var sinceLook: TimeInterval = 0
    /// The way the front looks: towards the camera when it was last hanging, and turned by hand since.
    @ObservationIgnored private var facing: Float = 0
    @ObservationIgnored private var turned: Float = 0
    @ObservationIgnored private var turnStart: Float?
    @ObservationIgnored private var scaleStart: Float?
    /// On the way between the viewer and the room.
    @ObservationIgnored private var passage: Passage?

    private struct Shown {
        /// Its place among all the parts of the scene.
        var index: Int
        var instance: Instance
        var isSelected: Bool
        var entity: ModelEntity
        var mesh: GPUMesh
        /// It is, or was, on its way.
        var isMoving = false
        var bent: RoomBend?
    }

    init() {
        let light = RoomLight()
        self.light = light
        glider = light.map { Glider(device: $0.device) }
        model.transform = Transform(scale: .init(repeating: 0.001), rotation: simd_quatf(angle: -.pi / 2, axis: [1, 0, 0]))
        stand.addChild(model)
        if let light { model.addChild(light.floor) }
        ground.addChild(stand)
        anchor.addChild(ground)
    }

    // MARK: - Contents

    func show(_ scene: ModelScene?, selection: Range<UInt32>?, part: String? = nil) {
        self.selection = (selection, part)
        if let glider {
            if glider.show(scene, palette: .light) { depart() }
        } else {
            plain = scene
        }
        compose()
    }

    /// Keep what the new model has no match for, exactly as it was seen last.
    private func depart() {
        leaving.forEach { $0.entity.removeFromParent() }
        leaving = []
        guard let parts = motion?.leaving?.parts else { return }
        for part in shown where parts.contains(part.index) {
            var part = part
            part.entity = part.entity.clone(recursive: false)
            model.addChild(part.entity)
            leaving.append(part)
        }
    }

    private func compose() {
        let instances = scene?.build.instances.enumerated().filter { $0.element.mode != .background } ?? []
        meshes = meshes.filter { key, _ in scene?.meshes[key] != nil }
        let wanted = Set(motion?.bends.values.map(ObjectIdentifier.init) ?? [])
        bends = bends.filter { wanted.contains($0.key) }
        while shown.count > instances.count { shown.removeLast().entity.removeFromParent() }
        if problem != nil { problem = nil }
        let looksAnew = light?.prepare(for: instances.count + leaving.count, keeping: scene?.pictures ?? [:]) ?? false
        var isChanged = shown.count != instances.count
        for (place, (index, instance)) in instances.enumerated() {
            guard let source = scene?.meshes[instance.meshKey] else { continue }
            let isSelected = instance.isSelected(by: selection.range, part: selection.part)
            let old = place < shown.count ? shown[place] : nil
            let bend = motion?.bends[index]
            let isMoving = bend != nil || motion?.paths[index] != nil || motion?.arriving.contains(index) == true
            if let old, old.index == index, old.instance == instance, old.isSelected == isSelected, !looksAnew, !isMoving, !old.isMoving { continue }
            if old?.instance != instance || isMoving || old?.isMoving == true { isChanged = true }
            do {
                let entity = old?.entity ?? ModelEntity()
                let bent = try bend.map { try mesh(of: source, on: $0) }
                if old?.instance.meshKey != instance.meshKey || old?.bent !== bent {
                    let mesh = try bent?.resource ?? meshes[instance.meshKey] ?? MeshResource(from: Self.mesh(source))
                    if bent == nil { meshes[instance.meshKey] = mesh }
                    entity.model = ModelComponent(mesh: mesh, materials: [])
                }
                entity.model?.materials = [material(instance, at: place, isSelected: isSelected)]
                entity.transform = Transform(matrix: simd_float4x4(columnMajor: instance.transform))
                entity.components.remove(OpacityComponent.self)
                let now = Shown(index: index, instance: instance, isSelected: isSelected, entity: entity, mesh: source, isMoving: isMoving, bent: bent)
                if old == nil {
                    model.addChild(entity)
                    shown.append(now)
                } else {
                    shown[place] = now
                }
            } catch {
                problem = "This model is too large to show in the room."
                return
            }
        }
        for (place, part) in leaving.enumerated() {
            part.entity.model?.materials = [material(part.instance, at: shown.count + place, isSelected: part.isSelected)]
        }
        guard let (low, high) = bounds else { return }
        // Centred when it is put down. After that a part that grows or swings out must not push the rest aside, so the
        // same place stays put for as long as the model is still over it.
        let holds = isPlaced && middle.map { low.x <= $0.x && $0.x <= high.x && low.y <= $0.y && $0.y <= high.y } == true
        if !holds {
            let next: SIMD2<Float> = [(low.x + high.x) / 2, (low.y + high.y) / 2]
            if motion != nil, let middle, middle != next { aside = middle + aside - next }
            middle = next
        }
        if motion != nil {
            move()
        } else {
            aside = .zero
            settle()
            if isChanged || looksAnew {
                let parts = shown.map { RoomLight.Part(instance: $0.instance, mesh: $0.mesh, transform: simd_float4x4(columnMajor: $0.instance.transform)) }
                light?.light(parts, low: low, high: high, ground: low.z)
            }
        }
    }

    // MARK: - From one build to the next

    /// The exact model's box.
    private var bounds: (low: SIMD3<Float>, high: SIMD3<Float>)? {
        guard let bounds = scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { return nil }
        return (low, high)
    }

    /// A mesh of its own for the way, so the one that was built is never written to.
    private func mesh(of source: GPUMesh, on bend: Bend) throws -> RoomBend {
        let key = ObjectIdentifier(bend)
        if let known = bends[key] { return known }
        let old = motion?.steps.first { $0.bend === bend }?.old
        let low = simd_min(source.low, old?.low ?? source.low), high = simd_max(source.high, old?.high ?? source.high)
        // A point that was moving fast goes a little past both.
        let slack = (high - low) * 0.15
        let mesh = try Self.mesh(source, low: low - slack, high: high + slack)
        let made = RoomBend(bend: bend, mesh: mesh, resource: try MeshResource(from: mesh), low: low, high: high)
        bends[key] = made
        return made
    }

    private func glideOn(after time: TimeInterval) {
        guard let glider, let motion = glider.motion else { return }
        #if DEBUG
        // Held half way, for the photograph.
        let time = Demo.view == "room-glide" && motion.arrived > 0.5 ? 0 : time
        #endif
        if glider.advance(by: time, palette: .light) {
            depart()
            compose()
        } else {
            move()
        }
    }

    /// Put every part where it is on its way.
    private func move() {
        guard let motion else { return }
        let shares = motion.shares
        var parts: [RoomLight.Part] = []
        for part in shown {
            let exact = simd_float4x4(columnMajor: part.instance.transform)
            let transform = motion.paths[part.index]?.transform(offset: shares.offset, speed: shares.speed) ?? exact
            let isArriving = motion.arriving.contains(part.index)
            if part.isMoving {
                part.entity.transform = Transform(matrix: transform)
                if isArriving { part.entity.components.set(OpacityComponent(opacity: motion.arrived)) }
            }
            parts.append(.init(instance: part.instance, mesh: part.mesh, transform: transform, bent: part.bent, isFaint: isArriving && motion.arrived < 0.5))
        }
        for part in leaving {
            part.entity.components.set(OpacityComponent(opacity: 1 - motion.arrived))
            parts.append(.init(instance: part.instance, mesh: part.mesh, transform: part.entity.transform.matrix, isFaint: motion.arrived >= 0.5))
        }
        settle()
        // A part that swings goes outside the boxes of both ends.
        var low = SIMD3<Float>(repeating: .infinity), high = -low
        for part in parts {
            let (near, far) = (part.bent?.low ?? part.mesh.low, part.bent?.high ?? part.mesh.high)
            for corner in 0..<8 {
                let at = SIMD4(corner & 1 == 0 ? near.x : far.x, corner & 2 == 0 ? near.y : far.y, corner & 4 == 0 ? near.z : far.z, 1)
                let point = (part.transform * at).direction
                (low, high) = (simd_min(low, point), simd_max(high, point))
            }
        }
        guard !parts.isEmpty else { return }
        light?.light(parts, low: low, high: high, ground: box?.low.z ?? low.z, motion: motion)
    }

    /// The model's box at this moment.
    private var box: (low: SIMD3<Float>, high: SIMD3<Float>)? {
        bounds.map { motion?.box(low: $0.low, high: $0.high) ?? $0 }
    }

    /// Stand as this moment's box asks for.
    private func settle() {
        guard let (low, high) = box else { return }
        size = SIMD3(high.x - low.x, high.z - low.z, high.y - low.y) * 0.001
        rest(on: low.z)
    }

    /// Stand on the lowest point, over the middle, whatever the model's own origin is.
    private func rest(on low: Float) {
        guard var middle else { return }
        middle += aside * (motion?.shares.offset ?? 0)
        model.position = -(model.orientation.act([middle.x, middle.y, low]) * 0.001)
    }

    /// The part a ray through the room meets first, by its exact shape.
    func part(origin: SIMD3<Float>, direction: SIMD3<Float>) -> Instance? {
        scene?.nearest(origin: model.convert(position: origin, from: nil), direction: model.convert(direction: direction, from: nil))?.instance
    }

    private static func mesh(_ source: GPUMesh, low: SIMD3<Float>? = nil, high: SIMD3<Float>? = nil) throws -> LowLevelMesh {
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
            .init(indexCount: source.indexCount, topology: .triangle, bounds: BoundingBox(min: low ?? source.low, max: high ?? source.high)),
        ])
        return mesh
    }

    private func material(_ instance: Instance, at index: Int, isSelected: Bool) -> any RealityKit.Material {
        let own = instance.color.flatMap(SIMD4<Float>.init) ?? [0.83, 0.85, 0.85, 1]
        let color = isSelected
            ? UIColor(red: 0, green: 0.6, blue: 0.49, alpha: 1)
            : UIColor(red: CGFloat(own.x), green: CGFloat(own.y), blue: CGFloat(own.z), alpha: 1)
        let alpha = instance.mode == .highlight ? 0.55 : own.w
        if let light {
            let picture = isSelected ? nil : instance.finish.texture.flatMap { scene?.pictures[$0.key] }
            return light.material(at: index, color: color, alpha: alpha, finish: instance.finish, picture: picture)
        }
        var material = PhysicallyBasedMaterial()
        material.baseColor.tint = color
        material.roughness = .init(floatLiteral: instance.finish.roughness)
        material.metallic = .init(floatLiteral: instance.finish.metalness)
        material.faceCulling = .none
        if alpha < 1 { material.blending = .transparent(opacity: .init(floatLiteral: alpha)) }
        return material
    }

    // MARK: - Placing

    /// The person has put it down, or it has found its surface.
    var isPlaced: Bool { phase != .hanging }
    /// Set down in the air, for want of a surface.
    var isFloating: Bool { phase == .floating }

    /// Before every picture.
    func update(with camera: RoomCamera, after time: TimeInterval) {
        glideOn(after: time)
        // Until ARKit knows where the phone is again, the model would be drawn in a wrong place.
        let isKnown = !isPlaced || camera.sense != .lost
        if stand.isEnabled != isKnown { stand.isEnabled = isKnown }
        if passage != nil {
            stand.isEnabled = true
            pass(with: camera, after: Float(min(time, 0.05)))
            return light(with: camera, after: time)
        }
        guard camera.sense != .lost else { return }
        if !isPlaced, let sight = camera.sight { hang(in: sight, at: camera.ray(at: camera.middle)?.direction) }
        sinceLook += time
        if sinceLook >= 0.1 {
            sinceLook = 0
            look(with: camera)
        }
        glide(for: Float(min(time, 0.05)))
        light(with: camera, after: time)
    }

    /// The room lights the model, and the model shades the floor it stands on.
    private func light(with camera: RoomCamera, after time: TimeInterval) {
        guard let light else { return }
        // On the way out the shadow goes as the shade does.
        let hasFloor = isPlaced && !isFloating && (passage == nil || light.presence > 0)
        if light.floor.isEnabled != hasFloor { light.floor.isEnabled = hasFloor }
        light.turn(with: model)
        sinceGlance += time
        guard sinceGlance >= 0.5 else { return }
        sinceGlance = 0
        if let picture = camera.surroundings(of: foot) { light.look(at: picture) }
        camera.brighten(by: light.exposure)
    }

    /// Is there a surface to stand on, and is it where the model stands?
    private func look(with camera: RoomCamera) {
        switch placement.phase {
        case .hanging where isShaping: return
        case .hanging, .floating:
            let place = isFloating ? camera.place(of: foot) : camera.middle
            let surface = camera.sense == .good ? place.flatMap(camera.surface) : nil
            step(.look(height: surface.flatMap { Self.millimetres($0.point.y) }, isWhole: surface?.isWhole ?? false), camera, surface?.point)
        case .standing, .held:
            guard camera.sense == .good else { return step(.look(height: nil, isWhole: false), camera) }
            let target = ground.convert(position: goal, to: nil)
            // At rest the question is what lies under the model, wherever the camera is. A finger looks through the picture.
            let height = placement.phase == .standing
                ? camera.floor(under: target)
                : camera.place(of: target).flatMap(camera.surface).flatMap { $0.isWhole ? $0.point.y : nil }
            step(.look(height: height.flatMap { Self.millimetres($0 - target.y) }, isWhole: true), camera)
        }
    }

    private static func millimetres(_ metres: Float) -> Int32? {
        metres.isFinite && abs(metres) < 1_000 ? Int32((metres * 1_000).rounded()) : nil
    }

    private func step(_ event: RoomEvent, _ camera: RoomCamera, _ point: SIMD3<Float>? = nil) {
        let step = roomStep(state: placement, event: event)
        let wasPlaced = isPlaced, wasFloating = isFloating
        placement = step.next
        // Counting looks is no news to the screen.
        if phase != placement.phase { phase = placement.phase }
        switch step.effect {
        case .none: break
        case .float: pin(at: foot, with: camera)
        case .stand:
            guard let point else { return }
            // Far enough away not to swallow the camera. One that floats comes down in the line of sight.
            var target = point
            if !wasFloating, let sight = camera.sight {
                let heading = Self.heading(of: sight)
                target += heading * max(0, 1.2 * radius - simd_dot(point - sight.origin, heading))
            }
            pin(at: target, with: camera)
        case .shift(let by):
            let target = ground.convert(position: goal, to: nil) + [0, Float(by) / 1_000, 0]
            if placement.phase == .held { goal = ground.convert(position: target, from: nil) } else { pin(at: target, with: camera) }
        }
        if !wasPlaced, isPlaced { camera.rest() }
    }

    /// Hold on to a place in the room. The model stays where it is seen, and glides there.
    private func pin(at point: SIMD3<Float>, with camera: RoomCamera) {
        let now = foot
        // The turn that ARKit's corrections gave the old anchor stays with the model.
        facing += Self.heading(of: ground.orientation)
        ground.transform = Transform(translation: point)
        stand.orientation = orientation
        stand.position = now - point
        goal = .zero
        camera.pin(at: point) { [weak self] in self?.follow($0) }
    }

    /// ARKit knows better where the anchor is. The camera moved with it, so this is not seen as a movement.
    private func follow(_ place: simd_float4x4) {
        let place = Transform(matrix: place)
        ground.transform = Transform(
            rotation: simd_quatf(angle: Self.heading(of: place.rotation), axis: [0, 1, 0]), translation: place.translation
        )
    }

    private static func heading(of rotation: simd_quatf) -> Float {
        let front = rotation.act([0, 0, 1])
        return atan2(front.x, front.z)
    }

    /// Close most of the distance to the goal in a tenth of a second, without a jump or an overshoot.
    private func glide(for time: Float) {
        guard isPlaced, stand.position != goal else { return }
        let left = goal - stand.position
        stand.position = simd_length(left) < 0.0003 ? goal : stand.position + left * (1 - exp(-20 * time))
    }

    /// From the middle of the model to its farthest corner, as it is shown.
    private var radius: Float { simd_length(size) / 2 * scale }

    /// Hang in the middle of the picture, whole, upright and facing the camera.
    private func hang(in sight: Sight, at direction: SIMD3<Float>?) {
        set(hanging(in: sight, at: direction))
    }

    private func hanging(in sight: Sight, at direction: SIMD3<Float>?) -> Pose {
        let heading = Self.heading(of: sight)
        facing = atan2(-heading.x, -heading.z)
        let distance = max(0.3, 1.15 * radius / max(sight.reach, 0.1))
        return Pose(centre: sight.origin + (direction ?? sight.forward) * distance, rotation: orientation, scale: scale)
    }

    // MARK: - Coming and going

    /// The model's middle, its turn and its scale, in the room.
    private struct Pose {
        var centre: SIMD3<Float>
        var rotation: simd_quatf
        var scale: Float

        func moved(towards goal: Pose, by share: Float) -> Pose {
            Pose(
                centre: simd_mix(centre, goal.centre, .init(repeating: share)),
                rotation: simd_slerp(rotation, goal.rotation, share),
                scale: scale * pow(goal.scale / scale, share)
            )
        }
    }

    private struct Passage {
        /// Where the viewer looks from.
        var viewer: () -> Camera
        /// Where the model stood in the room, on the way back.
        var from: Pose?
        var time: Float = 0
        var onEnd: (() -> Void)?
    }

    /// While the viewer's picture fades, and then on the way.
    static let fade: Float = 0.35
    private static let way: Float = 0.7

    /// Begin exactly where the viewer shows the model, stay there while its picture fades, then come upright and into
    /// the room.
    func enter(from viewer: @escaping () -> Camera) {
        passage = Passage(viewer: viewer)
        light?.presence = 0
    }

    /// Go back to where the viewer shows it, and stay there. `onEnd` runs on arrival.
    func leave(to viewer: @escaping () -> Camera, onEnd: @escaping () -> Void) {
        let rotation = stand.orientation(relativeTo: nil), scale = stand.scale(relativeTo: nil).x
        let centre = foot + rotation.act([0, size.y / 2 * scale, 0])
        passage = Passage(viewer: viewer, from: Pose(centre: centre, rotation: rotation, scale: scale), onEnd: onEnd)
    }

    private func pass(with camera: RoomCamera, after time: Float) {
        guard var passage else { return }
        #if DEBUG
        let time = Demo.view == "room-entering" ? 0 : time
        #endif
        passage.time += time
        self.passage = passage
        let sight = camera.sight
        if let from = passage.from {
            light?.presence = 1 - Self.ease(2 * passage.time / Self.way)
            if let sight { set(from.moved(towards: carried(from: passage.viewer(), in: sight), by: Self.ease(passage.time / Self.way))) }
            guard passage.time >= Self.way, let onEnd = passage.onEnd else { return }
            self.passage?.onEnd = nil
            onEnd()
        } else if let sight {
            let share = Self.ease((passage.time - Self.fade) / Self.way)
            let goal = hanging(in: sight, at: camera.ray(at: camera.middle)?.direction)
            set(carried(from: passage.viewer(), in: sight).moved(towards: goal, by: share))
            // The viewer shows no shade, so it comes on the way.
            light?.presence = share
            if share >= 1 { self.passage = nil }
        }
    }

    private static func ease(_ share: Float) -> Float {
        let share = min(max(share, 0), 1)
        return share * share * (3 - 2 * share)
    }

    /// The pose that looks through the phone's camera as the model looks in the viewer: the same side, place and size.
    private func carried(from viewer: Camera, in sight: Sight) -> Pose {
        guard let bounds = scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else {
            return Pose(centre: sight.origin + sight.forward, rotation: orientation, scale: scale)
        }
        // The model's middle and axes as the viewer's eye has them, in metres.
        let away = ((low + high) / 2 - viewer.position) * 0.001
        let across = simd_dot(away, viewer.right), upward = simd_dot(away, viewer.up)
        // The phone's camera sees more at once, so the model has to be nearer to look as large.
        let depth = simd_dot(away, viewer.forward) * viewer.rise / max(sight.rise, 0.01)
        // Nearer than the eye can draw, a larger model farther away looks the same.
        let growth = max(1, 0.3 / max(depth, 0.001))
        let centre = sight.origin + (sight.right * across + sight.up * upward + sight.forward * depth) * growth
        let room = simd_float3x3(sight.right, sight.up, -sight.forward)
        let eye = simd_float3x3(viewer.right, viewer.up, -viewer.forward)
        return Pose(centre: centre, rotation: simd_quatf(room * eye.transpose) * model.orientation.inverse, scale: growth)
    }

    private func set(_ pose: Pose) {
        stand.setScale(.init(repeating: pose.scale), relativeTo: nil)
        stand.setOrientation(pose.rotation, relativeTo: nil)
        stand.setPosition(pose.centre - pose.rotation.act([0, size.y / 2 * pose.scale, 0]), relativeTo: nil)
    }

    /// Stand on the surface in the middle of the picture, or hang there until one is found.
    func setDown(with camera: RoomCamera) {
        guard passage == nil else { return }
        let surface = camera.surface(at: camera.middle)
        step(.setDown(onSurface: surface != nil), camera, surface?.point)
    }

    /// Hang in front of the camera again, and look for a new surface.
    func placeAgain(with camera: RoomCamera) {
        endTurn()
        endZoom()
        step(.placeAgain, camera)
        ground.transform = .identity
        // Centre it again: the model may have changed since it was put down.
        if let (low, high) = bounds {
            middle = [(low.x + high.x) / 2, (low.y + high.y) / 2]
            aside = .zero
            settle()
        }
        camera.search()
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
    var foot: SIMD3<Float> { stand.position(relativeTo: nil) }

    /// A finger takes the model along. It slides on the level it stands on, so that what ARKit makes of the surface
    /// from one moment to the next does not shake it.
    func grasp(with camera: RoomCamera) {
        if passage == nil { step(.grasped, camera) }
    }

    func slide(to place: CGPoint, with camera: RoomCamera) {
        guard placement.phase == .held, let ray = camera.ray(at: place) else { return }
        let height = ground.convert(position: goal, to: nil).y
        guard ray.direction.y < -0.03 else { return }
        let distance = (height - ray.origin.y) / ray.direction.y
        // Near the horizon a finger's width is many metres.
        guard distance > 0, distance < 15 else { return }
        goal = ground.convert(position: ray.origin + ray.direction * distance, from: nil)
    }

    func letGo(with camera: RoomCamera) {
        guard placement.phase == .held else { return }
        step(.released, camera)
        pin(at: ground.convert(position: goal, to: nil), with: camera)
    }

    private var orientation: simd_quatf { simd_quatf(angle: facing + turned, axis: [0, 1, 0]) }

    func turn(by angle: Float) {
        guard passage == nil else { return }
        // From the first angle that was felt, so that it does not start with a jump.
        let start = turnStart ?? turned + angle
        turnStart = start
        turned = start - angle
        stand.orientation = orientation
    }

    func endTurn() { turnStart = nil }

    /// Fingers that turn are never quite the same distance apart, so a small pinch is no wish for another size.
    func zoom(by factor: Float) {
        guard passage == nil, !holdsSize, factor > 0 else { return }
        if scaleStart == nil {
            guard abs(log(factor)) > 0.12 else { return }
            scaleStart = scale / factor
        }
        let wanted = min(max((scaleStart ?? scale) * factor, 0.01), 100)
        set(scale: abs(wanted - 1) < 0.03 ? 1 : wanted)
    }

    func endZoom() { scaleStart = nil }

    func lifeSize() { set(scale: 1) }

    private func set(scale: Float) {
        guard scale != self.scale else { return }
        self.scale = scale
        stand.scale = .init(repeating: scale)
    }
}

/// A mesh on its way in the room. RealityKit draws `resource`, which shows whatever `mesh` holds.
final class RoomBend {
    let bend: Bend
    let mesh: LowLevelMesh
    let resource: MeshResource
    /// Around where it starts and where it ends.
    let low: SIMD3<Float>
    let high: SIMD3<Float>

    init(bend: Bend, mesh: LowLevelMesh, resource: MeshResource, low: SIMD3<Float>, high: SIMD3<Float>) {
        self.bend = bend
        self.mesh = mesh
        self.resource = resource
        self.low = low
        self.high = high
    }
}
