import Metal
import RealityKit
import RevZeroCore
import simd

/// Parts of the model in the room that rest and look alike, drawn together as one mesh. A draw costs about as much for a
/// screw as for a housing, so an assembly would otherwise be slow by its number of parts.
///
/// Which parts go together is `gatherParts`, proved in `core/proofs`. The GPU writes their points into one mesh, each where
/// it belongs, and the model takes it once it is whole. A part that is on its way or changes is left out of its group at
/// once and drawn alone, so every part is always drawn exactly once. Another group is made when all is at rest.
final class RoomGroups {
    /// All that is seen of a part. Two that are equal look the same, whatever scene they are from.
    struct Part: Hashable {
        struct Picture: Hashable {
            var key: UInt64
            /// How it is laid on: across and up, for each step on the surface.
            var laid: SIMD4<Float>
        }

        var mesh: UInt64
        var transform: [Float]
        /// As people write colours.
        var color: SIMD3<Float>
        var roughness: Float
        var metalness: Float
        var picture: Picture?
    }

    /// What all parts of a group have in common. Colour and finish differ from point to point, except below a picture.
    struct Look: Hashable {
        var picture: Part.Picture?
        var color = SIMD3<Float>(repeating: 1)
        var roughness: Float = 1
        var metalness: Float = 0

        init(_ part: Part) {
            guard let picture = part.picture else { return }
            (self.picture, color, roughness, metalness) = (picture, part.color, part.roughness, part.metalness)
        }
    }

    /// A group's own line in the table of the shaders (RoomLight.swift).
    struct Line {
        var place: Int
        /// What its points are counted from, in the model's millimetres.
        var middle: SIMD3<Float>
        var laid: SIMD4<Float>?
    }

    private struct Member: Equatable {
        var part: Part
        var sink: SIMD4<Float>
    }

    private struct Group {
        var members: [Member]
        var look: Look
        var line: Line
        var mesh: LowLevelMesh
        var entity: ModelEntity
        /// Where each member's corners begin in the mesh, with the end of the last.
        var starts: [Int]
        /// The box round each member.
        var boxes: [BoundingBox]
        var isShown: [Bool]
    }

    /// Laid out like `Gathered` in Room.metal.
    private nonisolated struct Gathered {
        var rows: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
        var sink: SIMD4<Float>
        var color: SIMD4<Float>
        var finish: SIMD2<Float>
        var firstPoint: UInt32
        var hasPicture: UInt32
        var isMirrored: UInt32
    }

    private struct Tools {
        let points: any MTLComputePipelineState
        let corners: any MTLComputePipelineState

        init?() {
            guard let device = MTLCreateSystemDefaultDevice(), let library = device.makeDefaultLibrary(),
                  let points = library.makeFunction(name: "gather_points").flatMap({ try? device.makeComputePipelineState(function: $0) }),
                  let corners = library.makeFunction(name: "gather_corners").flatMap({ try? device.makeComputePipelineState(function: $0) })
            else { return nil }
            (self.points, self.corners) = (points, corners)
        }
    }

    private static let tools = Tools()
    private let tools: Tools
    private let light: RoomLight
    private let model: Entity
    private var groups: [Group] = []
    private struct Next {
        var groups: [Group]
        var wanted: [[Member]]
        var pictures: [UInt64: GPUPicture]
        var onReady: () -> Void
    }

    /// Those that take their place once the GPU has written them.
    private var next: Next?
    /// What could not be made is not tried again.
    private var refused: [[Member]]?

    init?(in model: Entity, light: RoomLight) {
        guard let tools = Self.tools else { return nil }
        (self.tools, self.model, self.light) = (tools, model, light)
    }

    /// How many draws the groups take.
    var draws: Int { groups.reduce(0) { $0 + Self.runs(of: $1).count } }

    // MARK: - Drawing

    /// Which of the parts are drawn here. All others are left out of the groups at once. `nil` stands for one that has
    /// to be drawn alone.
    func keep(_ parts: [Part?]) -> [Bool] {
        var isKept = [Bool](repeating: false, count: parts.count)
        guard !groups.isEmpty else { return isKept }
        var places: [Part: [Int]] = [:]
        for (index, part) in parts.enumerated().reversed() { if let part { places[part, default: []].append(index) } }
        for at in groups.indices {
            let isShown = groups[at].members.map { member in
                guard let index = places[member.part]?.popLast() else { return false }
                isKept[index] = true
                return true
            }
            guard isShown != groups[at].isShown else { continue }
            groups[at].isShown = isShown
            let runs = Self.runs(of: groups[at])
            groups[at].entity.isEnabled = !runs.isEmpty
            if !runs.isEmpty { groups[at].mesh.parts.replaceAll(runs) }
        }
        return isKept
    }

    /// The members that are shown, as few pieces of the mesh as they make.
    private static func runs(of group: Group) -> [LowLevelMesh.Part] {
        var runs: [LowLevelMesh.Part] = []
        var from: Int?
        for index in 0...group.members.count {
            let isShown = index < group.members.count && group.isShown[index]
            if isShown, from == nil { from = index }
            if !isShown, let first = from {
                let bounds = group.boxes[first..<index].reduce(BoundingBox.empty) { $0.union($1) }
                let start = group.starts[first]
                runs.append(.init(
                    indexOffset: start * MemoryLayout<UInt32>.stride, indexCount: group.starts[index] - start, topology: .triangle, bounds: bounds
                ))
                from = nil
            }
        }
        return runs
    }

    /// The materials have to read another table, or other pictures.
    func look(with pictures: [UInt64: GPUPicture]) {
        for group in groups { group.entity.model?.materials = [light.material(of: group.look, line: group.line, pictures: pictures)] }
    }

    // MARK: - Gathering

    /// Make the groups that these parts should be in, if they are not in them. `onReady` runs when they can be shown.
    /// Only one lot is made at a time, and then the question is asked again.
    func gather(
        _ parts: [Part?], from meshes: [UInt64: GPUMesh], low: SIMD3<Float>, high: SIMD3<Float>, pictures: [UInt64: GPUPicture],
        onReady: @escaping () -> Void
    ) {
        guard next == nil else { return }
        var looks: [Look: UInt32] = [:]
        let numbers = gatherParts(parts: parts.map { part in
            guard let part, let mesh = meshes[part.mesh] else { return GatherPart(look: nil, bytes: 0) }
            let look = Look(part), count = UInt32(looks.count)
            let number = looks[look, default: count]
            looks[look] = number
            let points = mesh.vertices.length / GPUMesh.vertexStride
            return GatherPart(look: number, bytes: UInt64(points * Self.stride(hasPicture: look.picture != nil) + mesh.indices.length))
        })
        var wanted: [[Member]] = []
        for (index, number) in numbers.enumerated() {
            guard let number = number.map(Int.init), let part = parts[index], let mesh = meshes[part.mesh] else { continue }
            while wanted.count <= number { wanted.append([]) }
            wanted[number].append(Member(part: part, sink: RoomLight.sink(of: mesh, at: index, of: parts.count, low: low, high: high)))
        }
        guard wanted != groups.map(\.members), wanted != refused else { return }
        guard !wanted.isEmpty else {
            next = Next(groups: [], wanted: [], pictures: [:], onReady: onReady)
            // Not now: whoever asks is still going through the parts.
            Task { [weak self] in self?.take(isWhole: true) }
            return
        }
        guard let commands = light.queue.makeCommandBuffer() else { return }
        let middle = (low + high) / 2
        var free = (0...).lazy.filter { [groups] place in !groups.contains { $0.line.place == place } }.makeIterator()
        do {
            var made: [Group] = [], fresh: [Group] = []
            for members in wanted {
                if let known = groups.first(where: { $0.members == members }) {
                    made.append(known)
                } else if let first = members.first, let place = free.next() {
                    let look = Look(first.part)
                    let line = Line(place: place, middle: middle, laid: look.picture?.laid)
                    let group = try group(of: members, look: look, line: line, meshes: meshes, pictures: pictures)
                    made.append(group)
                    fresh.append(group)
                }
            }
            write(fresh, from: meshes, commands)
            // The lines of the new groups are there before the groups are.
            light.lines = groups.map(\.line) + fresh.map(\.line)
            light.fillTable(commands)
            next = Next(groups: made, wanted: wanted, pictures: pictures, onReady: onReady)
        } catch {
            refused = wanted
            return
        }
        commands.addCompletedHandler { @Sendable [weak self] done in
            let isWhole = done.status == .completed
            Task { @MainActor in self?.take(isWhole: isWhole) }
        }
        commands.commit()
    }

    /// The new groups for the old ones, all at once.
    private func take(isWhole: Bool) {
        guard let next else { return }
        self.next = nil
        if isWhole {
            let isNew = { (group: Group, others: [Group]) in !others.contains { $0.mesh === group.mesh } }
            for group in groups where isNew(group, next.groups) { group.entity.removeFromParent() }
            for group in next.groups where isNew(group, groups) {
                // The table may have grown since.
                group.entity.model?.materials = [light.material(of: group.look, line: group.line, pictures: next.pictures)]
                model.addChild(group.entity)
            }
            // What the old ones show may have changed since.
            groups = next.groups.map { group in groups.first { $0.mesh === group.mesh } ?? group }
        } else {
            refused = next.wanted
        }
        light.lines = groups.map(\.line)
        next.onReady()
    }

    /// Bytes of a point: its place and the way it faces, its colour and finish, and below a picture its place on the part.
    private static func stride(hasPicture: Bool) -> Int { hasPicture ? 44 : 36 }

    private func group(
        of members: [Member], look: Look, line: Line, meshes: [UInt64: GPUMesh], pictures: [UInt64: GPUPicture]
    ) throws -> Group {
        let sources = members.compactMap { meshes[$0.part.mesh] }
        let points = sources.reduce(0) { $0 + $1.vertices.length / GPUMesh.vertexStride }
        var attributes: [LowLevelMesh.Attribute] = [
            .init(semantic: .position, format: .float3, offset: 0),
            .init(semantic: .normal, format: .float3, offset: 12),
            .init(semantic: .color, format: .uchar4Normalized, offset: 24),
            .init(semantic: .uv0, format: .float2, offset: 28),
        ]
        if look.picture != nil { attributes.append(.init(semantic: .uv1, format: .float2, offset: 36)) }
        var starts = [0], boxes: [BoundingBox] = []
        for (member, source) in zip(members, sources) {
            starts.append((starts.last ?? 0) + source.indexCount)
            boxes.append(Self.box(of: source, at: simd_float4x4(columnMajor: member.part.transform), from: line.middle))
        }
        let mesh = try LowLevelMesh(descriptor: .init(
            vertexCapacity: points, vertexAttributes: attributes,
            vertexLayouts: [.init(bufferIndex: 0, bufferStride: Self.stride(hasPicture: look.picture != nil))],
            indexCapacity: starts.last ?? 0, indexType: .uint32
        ))
        let entity = ModelEntity()
        let group = Group(
            members: members, look: look, line: line, mesh: mesh, entity: entity, starts: starts, boxes: boxes,
            isShown: members.map { _ in true }
        )
        mesh.parts.replaceAll(Self.runs(of: group))
        entity.model = ModelComponent(mesh: try MeshResource(from: mesh), materials: [light.material(of: look, line: line, pictures: pictures)])
        entity.position = line.middle
        return group
    }

    private static func box(of mesh: GPUMesh, at transform: simd_float4x4, from middle: SIMD3<Float>) -> BoundingBox {
        let centre = (transform * SIMD4((mesh.low + mesh.high) / 2, 1)).direction - middle
        let half = (mesh.high - mesh.low) / 2
        let reach = simd_abs(transform.columns.0.direction) * half.x + simd_abs(transform.columns.1.direction) * half.y
            + simd_abs(transform.columns.2.direction) * half.z
        return BoundingBox(min: centre - reach, max: centre + reach)
    }

    /// Have the GPU write the points and the corners of every member.
    private func write(_ groups: [Group], from meshes: [UInt64: GPUMesh], _ commands: any MTLCommandBuffer) {
        // Asked for before the encoder, which has the command buffer to itself.
        let targets = groups.map { ($0, $0.mesh.replace(bufferIndex: 0, using: commands), $0.mesh.replaceIndices(using: commands)) }
        guard !targets.isEmpty, let encoder = commands.makeComputeCommandEncoder() else { return }
        defer { encoder.endEncoding() }
        for (group, points, corners) in targets {
            let hasPicture = group.look.picture != nil
            var first = 0
            for (index, member) in group.members.enumerated() {
                guard let source = meshes[member.part.mesh] else { continue }
                let count = source.vertices.length / GPUMesh.vertexStride
                let transform = simd_float4x4(columnMajor: member.part.transform)
                var part = Gathered(
                    rows: RoomLight.rows(of: member.part.transform, from: group.line.middle), sink: member.sink,
                    color: SIMD4(Self.root(of: member.part.color), 1), finish: [member.part.roughness, member.part.metalness],
                    firstPoint: UInt32(first), hasPicture: hasPicture ? 1 : 0, isMirrored: transform.determinant < 0 ? 1 : 0
                )
                encoder.setComputePipelineState(tools.points)
                encoder.setBuffer(source.vertices, offset: 0, index: 0)
                encoder.setBytes(&part, length: MemoryLayout<Gathered>.stride, index: 1)
                encoder.setBuffer(points, offset: first * Self.stride(hasPicture: hasPicture), index: 2)
                encoder.dispatchThreads(
                    MTLSize(width: count, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 64, height: 1, depth: 1)
                )
                encoder.setComputePipelineState(tools.corners)
                encoder.setBuffer(source.indices, offset: 0, index: 0)
                encoder.setBuffer(corners, offset: group.starts[index] * MemoryLayout<UInt32>.stride, index: 2)
                encoder.dispatchThreads(
                    MTLSize(width: source.indexCount / 3, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 64, height: 1, depth: 1)
                )
                first += count
            }
        }
    }

    /// The square root of the light that a colour sends back. A point has eight bits for each, which go further this way.
    /// RealityKit hands a material its tint with the primaries of Display P3, so a point has to have them too.
    private static func root(of color: SIMD3<Float>) -> SIMD3<Float> {
        func light(_ value: Float) -> Float { value <= 0.040_45 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4) }
        let wide = simd_float3x3(columns: ([0.8225, 0.0332, 0.0171], [0.1775, 0.9668, 0.0724], [0, 0, 0.9105]))
        return simd_clamp(wide * SIMD3(light(color.x), light(color.y), light(color.z)), .zero, .one).squareRoot()
    }
}
