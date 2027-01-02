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
    @ObservationIgnored private(set) var scale: Float = 1 {
        didSet { if percent != Self.percent(of: scale) { percent = Self.percent(of: scale) } }
    }
    /// The same in whole percent, for what is written on the screen: a pinch changes the scale with every touch.
    private(set) var percent = 100
    /// Two fingers turn the model and leave its size alone.
    var holdsSize = UserDefaults.standard.bool(forKey: "holdsSize") {
        didSet { UserDefaults.standard.set(holdsSize, forKey: "holdsSize") }
    }
    /// The slider for its light is open, until it is closed or the room is left.
    var showsBrightness = false
    /// What went wrong with the newest scene, in words.
    private(set) var problem: String?

    /// The room's own origin.
    @ObservationIgnored let anchor = Entity()
    /// Goes where ARKit's anchor goes.
    @ObservationIgnored private let ground = Entity()
    /// Moved, turned and scaled by hand. Its origin is the middle of the model's foot.
    @ObservationIgnored private let stand = Entity()
    /// Millimetres and Z up, as the model is.
    @ObservationIgnored private let model = Entity()
    @ObservationIgnored private(set) var scene: ModelScene?
    @ObservationIgnored private var shown: [Shown] = []
    /// Draws the parts that rest, but for those that need a draw of their own.
    @ObservationIgnored private var groups: RoomGroups?
    /// The model is on its way to the scene.
    @ObservationIgnored private var gliding: RoomGlide?
    /// The newest scene, while a fade to the one before it still runs.
    @ObservationIgnored private var waiting: ModelScene?
    @ObservationIgnored private var chosen: (selection: Range<UInt32>?, parts: Set<String>) = (nil, [])
    @ObservationIgnored private var sinceScene: TimeInterval = 10
    @ObservationIgnored private var meshes: [UInt64: MeshResource] = [:]
    @ObservationIgnored let trial = RoomTrial()
    /// A finger on the model.
    @ObservationIgnored let hand = ModelHand()
    /// From that finger to the model's foot on the picture, while it slides the model along.
    @ObservationIgnored private var slip: CGSize?
    @ObservationIgnored private var isMarked = false
    /// Points that the system covers at the top of the picture.
    @ObservationIgnored var above: CGFloat = 0
    @ObservationIgnored private weak var camera: RoomCamera?
    /// Nothing without it but plain light and no shadow.
    @ObservationIgnored private let light = RoomLight()
    @ObservationIgnored private var sinceGlance: TimeInterval = 0
    /// Life size, in metres.
    @ObservationIgnored private var size = SIMD3<Float>(repeating: 0.1)
    /// The middle of the foot, in the model's millimetres.
    @ObservationIgnored private var base = SIMD3<Float>.zero
    /// What stands on `stand`, in the model's millimetres: the middle of its foot when it was set down.
    @ObservationIgnored private var origin: SIMD3<Float>?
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
        var instance: Instance
        var isSelected: Bool
        var bend: ObjectIdentifier?
        /// `nil` for a part that is drawn together with others.
        var entity: ModelEntity?
        /// How strongly it is marked, as in the viewer: from 0 for not at all to 2 for what is in a hand.
        var level: Float = 0
    }

    #if DEBUG
    /// The newest room, for the demos.
    static weak var newest: Room?
    /// Draw every part by itself.
    @ObservationIgnored var keepsApart = false { didSet { fill() } }
    /// How many parts there are, and how many draws they take.
    var draws: (parts: Int, draws: Int) { (shown.count, shown.count { $0.entity != nil } + (groups?.draws ?? 0)) }
    #endif

    init() {
        #if DEBUG
        defer { Self.newest = self }
        #endif
        hand.holder = self
        model.transform = Transform(scale: .init(repeating: 0.001), rotation: simd_quatf(angle: -.pi / 2, axis: [1, 0, 0]))
        stand.addChild(model)
        if let light {
            model.addChild(light.floor)
            groups = RoomGroups(in: model, light: light)
        }
        ground.addChild(stand)
        anchor.addChild(ground)
    }

    // MARK: - Contents

    func show(_ scene: ModelScene?, selection: Range<UInt32>?, parts: Set<String> = []) {
        chosen = (selection, parts)
        if scene?.id != (waiting ?? self.scene)?.id {
            waiting = nil
            if let scene, gliding?.motion.isFading == true { waiting = scene } else { return change(to: scene) }
        }
        fill()
    }

    /// Glide from what is seen to a new scene. The first one is simply there.
    private func change(to scene: ModelScene?) {
        let (last, position, extent, under) = (gliding, model.position, size, base)
        last?.leaving.forEach { $0.removeFromParent() }
        gliding = nil
        // A trial that is kept has the parts where this scene has them. After any other they start anew.
        // What a hand has moved by its joint is where it is, whichever build is in front.
        let before = trial.frame, wasTried = before != nil && before?.only == nil
        trial.end()
        let now = trial.go(on: scene, after: 0)
        if let scene, let old = self.scene, !wasTried {
            // Without a picture in between nothing was worked out yet, and a long list of that is not worth it.
            let motion = last.flatMap { $0.motion.steps.count > 200 ? nil : $0.motion }
            gliding = RoomGlide(
                to: scene, from: old, last: motion, before: before, now: now, gap: sinceScene, fadesOnly: UIAccessibility.isReduceMotionEnabled
            )
            let gone = gliding?.motion.leaving?.parts ?? []
            for (index, (part, place)) in zip(shown, Self.places(in: old)).enumerated() where gone.contains(place) {
                guard let copy = part.entity?.clone(recursive: false) ?? alone(part, at: index, in: old) else { continue }
                model.addChild(copy)
                gliding?.leaving.append(copy)
            }
        }
        if last != nil || wasTried { settle(as: before?.only == nil ? nil : before) }
        hand.relocate(to: scene)
        self.scene = scene
        sinceScene = 0
        fill()
        gliding?.lean = position - model.position
        gliding?.growth = extent - size
        gliding?.drift = under - base
        glideOn(after: 0)
    }

    /// The parts that the room shows, by their place in the scene.
    private static func places(in scene: ModelScene?) -> [Int] {
        scene.map { scene in scene.build.instances.indices.filter { scene.build.instances[$0].mode != .background } } ?? []
    }

    /// Bring every part to where the glide is after some more time.
    private func glideOn(after time: TimeInterval) {
        guard let gliding else { return }
        #if DEBUG
        let isHeld = Demo.view == "room-gliding" && gliding.motion.shares.offset < 0.5
        #else
        let isHeld = false
        #endif
        guard isHeld || gliding.motion.advance(by: time) else { return arrive() }
        gliding.draw()
        let (motion, shares) = (gliding.motion, gliding.motion.shares)
        for (part, index) in zip(shown, Self.places(in: scene)) {
            // Parts on their way are never in a group.
            guard let entity = part.entity else { continue }
            if let path = motion.paths[index], !trial.worked.contains(index) {
                entity.transform = Transform(matrix: path.transform(offset: shares.offset, speed: shares.speed))
            }
            if motion.arriving.contains(index) { entity.components.set(OpacityComponent(opacity: motion.arrived)) }
        }
        gliding.leaving.forEach { $0.components.set(OpacityComponent(opacity: 1 - motion.arrived)) }
        measure()
        model.position += gliding.lean * shares.offset
        size += gliding.growth * shares.offset
        base += gliding.drift * shares.offset
        followLight()
    }

    /// The parts are where the trial has them, and go back to where they belong when it is over.
    private func follow(after time: TimeInterval) {
        let last = trial.frame, bent = trial.bent, worked = trial.worked
        if let now = trial.go(on: scene, after: time) {
            if last == nil || trial.bent != bent || trial.worked != worked {
                // The way to the scene is cut short, because the trial began where it ends.
                if gliding != nil, now.only == nil { arrive() }
                fill()
            }
            trial.bend()
            if now.only == nil { hand.showNews() }
            // One that is back where it was built is there from now on too.
            for (part, index) in zip(shown, Self.places(in: scene)) where now.places.indices.contains(index) && (trial.moves(index, of: scene?.id) || worked.contains(index)) {
                part.entity?.transform = Transform(matrix: now.places[index])
            }
            if light?.isBusy == false, trial.wantsLight() { relight() }
        } else if let last, let scene, trial.isNewest(scene.id) {
            // Before the trial lets go of its meshes: a part tells the next one from its last by where it is in memory.
            let back = UIAccessibility.isReduceMotionEnabled ? nil : RoomGlide(backTo: scene, from: last)
            // The build has come that a hand asked for: nothing goes back, and whatever else glides goes on.
            if last.only == nil || back != nil {
                gliding?.leaving.forEach { $0.removeFromParent() }
                gliding = back
            }
            trial.end()
            settle()
            fill()
            glideOn(after: 0)
            relight()
        }
    }

    /// Shade and shadow for the parts where they are now.
    private func relight() {
        guard let light, let scene else { return }
        guard let places = trial.places else {
            guard let low = SIMD3<Float>(scene.build.bounds?.min ?? []), let high = SIMD3<Float>(scene.build.bounds?.max ?? []) else { return }
            return light.light(shown.compactMap { part in scene.meshes[part.instance.meshKey].map { (part.instance, $0) } }, low: low, high: high)
        }
        let parts = zip(shown, Self.places(in: scene)).compactMap { part, index -> (instance: Instance, place: simd_float4x4, mesh: GPUMesh)? in
            guard let mesh = trial.frame?.shapes[index] ?? scene.meshes[part.instance.meshKey], places.indices.contains(index) else { return nil }
            var instance = part.instance
            instance.transform = places[index].numbers
            return (instance, places[index], mesh)
        }
        guard let box = RoomTrial.box(around: parts.map { ($0.place, $0.mesh) }) else { return }
        // The table stays where it is, whatever lies on it.
        light.light(parts.map { ($0.instance, $0.mesh) }, low: [box.low.x, box.low.y, origin?.z ?? base.z], high: box.high, bringsFoot: true)
    }

    /// From here on it is the build itself.
    private func arrive() {
        gliding?.leaving.forEach { $0.removeFromParent() }
        gliding = nil
        settle(as: trial.frame)
        fill()
        guard let next = waiting else { return }
        waiting = nil
        change(to: next)
    }

    /// Every part whole and where it belongs, or where a hand has it.
    private func settle(as held: TrialFrame? = nil) {
        for (part, index) in zip(shown, Self.places(in: scene)) {
            part.entity?.components.remove(OpacityComponent.self)
            part.entity?.transform = Transform(matrix: held?.place(of: index) ?? simd_float4x4(columnMajor: part.instance.transform))
        }
    }

    private func fill() {
        let (selection, parts) = chosen
        let places = Self.places(in: scene)
        let instances = places.compactMap { scene?.build.instances[$0] }
        meshes = meshes.filter { key, _ in scene?.meshes[key] != nil }
        while shown.count > instances.count { shown.removeLast().entity?.removeFromParent() }
        if problem != nil { problem = nil }
        let looksAnew = light?.prepare(for: instances.count, keeping: scene?.pictures ?? [:]) ?? false
        if looksAnew { groups?.look(with: scene?.pictures ?? [:]) }
        let marked = hand.held.union(hand.answering)
        let candidates = zip(places, instances).map { place, instance in
            gliding?.motion.moves(place) == true || trial.moves(place, of: scene?.id) || marked.contains(place) ? nil : alike(instance, isSelected: instance.isSelected(by: selection, parts: parts))
        }
        let isTogether = groups?.keep(candidates)
        var isChanged = shown.count != instances.count
        for (index, instance) in instances.enumerated() {
            guard let source = scene?.meshes[instance.meshKey] else { continue }
            let isSelected = instance.isSelected(by: selection, parts: parts)
            let old = index < shown.count ? shown[index] : nil
            let bend = gliding?.motion.bends[places[index]]
            if old?.instance != instance { isChanged = true }
            if isTogether?[index] == true {
                old?.entity?.removeFromParent()
                put(Shown(instance: instance, isSelected: isSelected), at: index)
                continue
            }
            do {
                let skin = try trial.skin(places[index], reach: scene.map(RoomGlide.extent) ?? 0)
                let bending = bend.map(ObjectIdentifier.init) ?? skin.map(ObjectIdentifier.init)
                if let old, old.entity != nil, old.instance == instance, old.isSelected == isSelected, old.bend == bending, !looksAnew { continue }
                let entity = old?.entity ?? ModelEntity()
                if old?.entity == nil || old?.instance.meshKey != instance.meshKey || old?.bend != bending {
                    let mesh: MeshResource
                    if let bend, let bent = try gliding?.mesh(for: bend, of: source) {
                        mesh = bent
                    } else if let skin {
                        mesh = skin.resource
                    } else {
                        mesh = try resource(for: instance.meshKey, of: source)
                    }
                    entity.model = ModelComponent(mesh: mesh, materials: [])
                }
                entity.model?.materials = [material(instance, at: index, isSelected: isSelected, isBent: bend != nil)]
                // One on its way gets its place with the next picture.
                if gliding?.motion.paths[places[index]] == nil || trial.worked.contains(places[index]) {
                    entity.transform = Transform(matrix: trial.frame?.place(of: places[index]) ?? simd_float4x4(columnMajor: instance.transform))
                }
                if gliding?.motion.arriving.contains(places[index]) != true { entity.components.remove(OpacityComponent.self) }
                if old?.entity == nil { model.addChild(entity) }
                put(Shown(instance: instance, isSelected: isSelected, bend: bending, entity: entity), at: index)
            } catch {
                problem = "This model is too large to show in the room."
                return
            }
        }
        guard let bounds = scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { return }
        // Centred while it hangs. Once it is set down nothing that changes, comes or goes lifts or shifts the rest (D143).
        if !isPlaced || origin == nil { origin = Self.foot(low, high) }
        if isChanged || looksAnew {
            light?.light(shown.compactMap { part in scene?.meshes[part.instance.meshKey].map { (part.instance, $0) } }, low: low, high: high)
        }
        // While parts are on their way or marked another group would not last.
        if gliding == nil, !trial.isOn, marked.isEmpty, let scene {
            groups?.gather(candidates, from: scene.meshes, low: low, high: high, pictures: scene.pictures) { [weak self] in self?.fill() }
        }
        // While it glides, the next picture says how large it is and where it rests.
        guard isChanged || gliding == nil else { return }
        measure()
    }

    private func put(_ part: Shown, at index: Int) {
        if index < shown.count { shown[index] = part } else { shown.append(part) }
    }

    private func resource(for key: UInt64, of source: GPUMesh) throws -> MeshResource {
        if let known = meshes[key] { return known }
        let mesh = try MeshResource(from: Self.mesh(source))
        meshes[key] = mesh
        return mesh
    }

    /// A part of a group by itself, where it is.
    private func alone(_ part: Shown, at index: Int, in scene: ModelScene) -> ModelEntity? {
        let key = part.instance.meshKey
        guard let source = scene.meshes[key], let mesh = try? resource(for: key, of: source) else { return nil }
        let entity = ModelEntity(mesh: mesh, materials: [material(part.instance, at: index, isSelected: part.isSelected, isBent: false)])
        entity.transform = Transform(matrix: simd_float4x4(columnMajor: part.instance.transform))
        return entity
    }

    /// What a part shows, for one that can be drawn together with others. What light passes through cannot: such parts
    /// are drawn from the farthest to the nearest.
    private func alike(_ instance: Instance, isSelected: Bool) -> RoomGroups.Part? {
        let (color, alpha) = Self.color(of: instance, isSelected: isSelected)
        #if DEBUG
        if keepsApart { return nil }
        #endif
        guard alpha >= 1 else { return nil }
        let texture = isSelected ? nil : instance.finish.texture.flatMap { scene?.pictures[$0.key] == nil ? nil : $0 }
        return RoomGroups.Part(
            mesh: instance.meshKey, transform: instance.transform, color: color, roughness: instance.finish.roughness,
            metalness: instance.finish.metalness,
            picture: texture.map { .init(key: $0.key, laid: [$0.acrossS, $0.acrossT, $0.upS, $0.upT]) }
        )
    }

    private static func color(of instance: Instance, isSelected: Bool) -> (color: SIMD3<Float>, alpha: Float) {
        let own = instance.color.flatMap(SIMD4<Float>.init) ?? [0.83, 0.85, 0.85, 1]
        return (isSelected ? [0, 0.6, 0.49] : own.direction, instance.mode == .highlight ? 0.55 : own.w)
    }

    /// The size and the place of the finished shape.
    private func measure() {
        guard let bounds = scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { return }
        size = SIMD3(high.x - low.x, high.z - low.z, high.y - low.y) * 0.001
        base = Self.foot(low, high)
        model.position = -(model.orientation.act(origin ?? base) * 0.001)
        followLight()
    }

    /// Once it is set down the floor stays at its height, whatever comes to lie lower.
    private func followLight() {
        // A trial's own shadow brings its place along.
        guard !trial.isOn else { return }
        light?.follow(extent: [size.x * 1_000, size.z * 1_000], foot: [base.x, base.y, isPlaced ? origin?.z ?? base.z : base.z])
    }

    /// The middle of the lowest side of a box.
    private static func foot(_ low: SIMD3<Float>, _ high: SIMD3<Float>) -> SIMD3<Float> {
        [(low.x + high.x) / 2, (low.y + high.y) / 2, low.z]
    }

    /// The middle of the model as it is now, from `stand`. It is not over the origin once something was put beside it.
    private var centre: SIMD3<Float> { model.position + model.orientation.act(base) * 0.001 + [0, size.y / 2, 0] }

    // MARK: - What a finger is on

    /// Marks what answers a finger, and what is in a hand.
    private func mark() {
        let bright = hand.brighten()
        let (held, answering) = (hand.held, hand.answering)
        guard !held.isEmpty || !answering.isEmpty || isMarked else { return }
        isMarked = !held.isEmpty || !answering.isEmpty
        // In steps, because each is a new material.
        let glow = (bright * 12).rounded() / 12 * 0.6
        for (index, place) in Self.places(in: scene).enumerated() where index < shown.count {
            let level: Float = held.contains(place) ? 2 : answering.contains(place) ? glow : 0
            guard shown[index].level != level, let entity = shown[index].entity, var material = entity.model?.materials.first as? CustomMaterial else { continue }
            material.custom.value.w = level
            entity.model?.materials = [material]
            shown[index].level = level
        }
    }

    /// One that is `bent` also keeps for each point where it belongs, and is never taken for out of sight within `reach`.
    static func mesh(_ source: GPUMesh, isBent: Bool = false, reach: Float = 0) throws -> LowLevelMesh {
        let vertexCount = source.vertices.length / GPUMesh.vertexStride
        var attributes: [LowLevelMesh.Attribute] = [
            .init(semantic: .position, format: .float3, offset: 0),
            .init(semantic: .normal, format: .float3, offset: 12),
        ]
        var layouts: [LowLevelMesh.Layout] = [.init(bufferIndex: 0, bufferStride: GPUMesh.vertexStride)]
        if isBent {
            attributes.append(.init(semantic: .uv0, format: .float2, layoutIndex: 1, offset: 0))
            attributes.append(.init(semantic: .uv1, format: .float2, layoutIndex: 1, offset: 8))
            layouts.append(.init(bufferIndex: 1, bufferStride: 16))
        }
        let mesh = try LowLevelMesh(descriptor: .init(
            vertexCapacity: vertexCount,
            vertexAttributes: attributes,
            vertexLayouts: layouts,
            indexCapacity: source.indexCount,
            indexType: .uint32
        ))
        mesh.withUnsafeMutableBytes(bufferIndex: 0) {
            $0.copyMemory(from: UnsafeRawBufferPointer(start: source.vertices.contents(), count: source.vertices.length))
        }
        if isBent {
            mesh.withUnsafeMutableBytes(bufferIndex: 1) { places in
                let from = UnsafeRawPointer(source.vertices.contents())
                for vertex in 0..<vertexCount {
                    let start = vertex * GPUMesh.vertexStride
                    for axis in 0..<3 {
                        places.storeBytes(of: from.loadUnaligned(fromByteOffset: start + axis * 4, as: Float.self), toByteOffset: vertex * 16 + axis * 4, as: Float.self)
                    }
                }
            }
        }
        mesh.withUnsafeMutableIndices {
            $0.copyMemory(from: UnsafeRawBufferPointer(start: source.indices.contents(), count: source.indices.length))
        }
        mesh.parts.replaceAll([
            .init(indexCount: source.indexCount, topology: .triangle, bounds: BoundingBox(min: source.low - reach, max: source.high + reach)),
        ])
        return mesh
    }

    private func material(_ instance: Instance, at index: Int, isSelected: Bool, isBent: Bool) -> any RealityKit.Material {
        let (own, alpha) = Self.color(of: instance, isSelected: isSelected)
        let color = UIColor(red: CGFloat(own.x), green: CGFloat(own.y), blue: CGFloat(own.z), alpha: 1)
        if let light {
            let picture = isSelected ? nil : instance.finish.texture.flatMap { scene?.pictures[$0.key] }
            return light.material(at: index, color: color, alpha: alpha, finish: instance.finish, picture: picture, isBent: isBent)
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

    /// How it moves, for the pictures between two of the camera's.
    var moment: RoomMoment {
        RoomMoment(
            isMoving: hand.isBusy || gliding != nil || trial.isMoving || passage != nil || isShaping || placement.phase == .held || isPlaced && stand.position != goal,
            isCarried: !isPlaced || passage != nil,
            middle: foot + stand.orientation(relativeTo: nil).act([0, size.y / 2 * scale, 0]),
            hand: hand.marks()
        )
    }

    /// Before every picture.
    func update(with camera: RoomCamera, after time: TimeInterval) {
        sinceScene += time
        self.camera = camera
        follow(after: time)
        // The finger may rest on the glass while the phone moves. A joint waits for the finger, or a hand that trembles
        // with the phone would change the model.
        if hand.touch.physics { hand.follow() }
        defer {
            mark()
            hand.name(isResting: false)
        }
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
        let hasFloor = light.isReady && !shown.isEmpty && isPlaced && !isFloating && (passage == nil || light.presence > 0)
        if light.floor.isEnabled != hasFloor { light.floor.isEnabled = hasFloor }
        light.turn(with: model)
        light.advance()
        sinceGlance += time
        guard sinceGlance >= 0.5 else { return }
        sinceGlance = 0
        if let picture = camera.surroundings(of: foot) { light.look(at: picture) }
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
        let centre = foot + rotation.act(self.centre * scale)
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
        stand.setPosition(pose.centre - pose.rotation.act(centre * pose.scale), relativeTo: nil)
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
        if let bounds = scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) {
            origin = Self.foot(low, high)
            measure()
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

    #if DEBUG
    /// Where the zero of the model's own millimetres is, in the room.
    var zero: SIMD3<Float> { model.position(relativeTo: nil) }
    #endif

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

    private static func percent(of scale: Float) -> Int { Int((scale * 100).rounded()) }

    private func set(scale: Float) {
        guard scale != self.scale else { return }
        self.scale = scale
        stand.scale = .init(repeating: scale)
    }
}

// MARK: - A finger

extension Room: HandHolder {
    var tried: TrialFrame? { trial.frame }
    var isWorked: Bool { isPlaced }
    var selected: Int? { scene?.selected(by: chosen.selection, parts: chosen.parts) }
    var top: CGFloat { above + Theme.target + 10 }

    /// As the phone sees it. While it hangs in front of the camera or is on its way, no part can be taken.
    var outlook: Outlook? {
        guard isPlaced, passage == nil, let camera, let sight = camera.sight, camera.size.width > 0, camera.size.height > 0 else { return nil }
        let size = camera.size, (right, up, ahead, eye) = (sight.right, sight.up, sight.forward, sight.origin)
        let across = sight.rise * Float(size.width / size.height), far = -dot(ahead, eye)
        let picture = simd_float4x4(rows: [
            SIMD4(right, -dot(right, eye)) / across, SIMD4(up, -dot(up, eye)) / sight.rise, SIMD4(0, 0, 0, 0.01), SIMD4(ahead, far),
        ])
        let depth = max(dot(foot - eye, ahead), 0.05)
        return Outlook(
            seen: picture * model.transformMatrix(relativeTo: nil), size: size, eye: model.convert(position: eye, from: nil),
            forward: simd_normalize(model.convert(direction: ahead, from: nil)),
            scale: Double(scale) * 0.001 * size.height / Double(2 * depth * sight.rise)
        ) { [model] in simd_normalize(model.convert(direction: camera.ray(at: $0)?.direction ?? ahead, from: nil)) }
    }

    func drawnPlace(of part: Int) -> simd_float4x4? {
        if let place = trial.frame?.place(of: part) { return place }
        guard let index = Self.places(in: scene).firstIndex(of: part), index < shown.count else { return nil }
        return shown[index].entity?.transform.matrix ?? simd_float4x4(columnMajor: shown[index].instance.transform)
    }

    /// The finger slides the model's foot over the surface, without a jump to where the finger is.
    func turnBegan(at point: CGPoint) {
        guard let camera, !isShaping else { return }
        grasp(with: camera)
        guard phase == .held, let foot = camera.place(of: foot) else { return }
        slip = CGSize(width: foot.x - point.x, height: foot.y - point.y)
    }

    func turned(to point: CGPoint, at time: TimeInterval) {
        guard let slip, let camera else { return }
        slide(to: CGPoint(x: point.x + slip.width, y: point.y + slip.height), with: camera)
    }

    func turnEnded(at time: TimeInterval?) {
        slip = nil
        if let camera { letGo(with: camera) }
    }

    func tapped(at point: CGPoint) {
        guard let camera else { return }
        guard isPlaced else { return setDown(with: camera) }
        guard let outlook, let scene else { return }
        let hit = scene.nearest(origin: outlook.eye, direction: outlook.way(point), tried: tried)
        if hit != nil { UISelectionFeedbackGenerator().selectionChanged() }
        _ = hand.pick(hit, at: point)
    }

    func remarked() { fill() }
    /// The room is drawn all the time.
    func redraw() {}
}
