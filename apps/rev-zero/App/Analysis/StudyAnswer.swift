import Foundation
import RevZeroCore
import simd

// The core's answer to a study, as the view shows it.

nonisolated extension CheckOutcome {
    /// `scene` is the model that was looked at. Takes a moment for a large one, so not on the main thread.
    init(_ outcome: StudyOutcome, name: String, of scene: ModelScene) {
        let instances = scene.build.instances
        self.name = name
        assumed = outcome.assumed
        findings = outcome.findings.map(CheckFinding.init)
        fields = outcome.fields.map { CheckField($0, instances: instances) }
        for key in Set(instances.map(\.meshKey)) { meshes[key] = scene.meshes[key]?.finer(longest: outcome.longest) }
    }

    /// What a word of the studies such as `lowest_tone` is called on the screen. A finding and its field get the same name,
    /// which is how the worst spot finds its field.
    static func title(_ word: String, mix: String?) -> String {
        let words = word == "bend" ? "bending" : word.replacing("_", with: " ")
        let title = words.prefix(1).uppercased() + words.dropFirst()
        return mix.map { "\(title), \($0)" } ?? title
    }
}

nonisolated private extension CheckFinding {
    init(_ finding: StudyFinding) {
        name = CheckOutcome.title(finding.name, mix: finding.mix)
        value = finding.value
        unit = studyUnitSign(unit: finding.unit)
        // Known only when both halves are.
        off = finding.off.solver.flatMap { solver in finding.off.grid.map { solver + $0 } }
        range = finding.range.flatMap { $0.lowest <= $0.highest ? $0.lowest...$0.highest : nil }
        limit = finding.limit.map { ($0.bound == .above ? .above : .below, $0.value) }
        at = finding.at.map(SIMD3<Float>.init)
    }
}

nonisolated private extension CheckField {
    init(_ field: StudyField, instances: [Instance]) {
        name = CheckOutcome.title(field.name, mix: field.mix)
        unit = studyUnitSign(unit: field.unit)
        top = field.top
        // Of moments that follow each other the last is shown: what it came to.
        let frames = max(1, Int(field.frames))
        func last(_ data: Data) -> Data { Data(data.suffix(data.count / frames)) }
        parts = zip(field.parts, instances).map { part, instance in
            Part(onSurface: last(part.onSurface), moves: part.moves.map { Self.turned(last($0), into: simd_float4x4(columnMajor: instance.transform)) })
        }
        inside = field.inside.map { inside in
            let turn = inside.turn.map { simd_quatf(ix: Float($0.x), iy: Float($0.y), iz: Float($0.z), r: Float($0.w)) }
            return Inside(
                cells: SIMD3(Int(inside.across), Int(inside.deep), Int(inside.high)), side: Float(inside.side), origin: SIMD3(inside.origin),
                values: last(inside.values).withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }, turn: turn ?? simd_quatf(ix: 0, iy: 0, iz: 0, r: 1)
            )
        }
    }

    /// The core says how far a point moves in the model, and the viewer draws a part in its own space.
    static func turned(_ moves: Data, into place: simd_float4x4) -> Data {
        guard abs(place.determinant) > 0 else { return moves }
        let back = place.inverse
        var own = moves.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        for start in stride(from: 0, to: own.count - 2, by: 3) {
            let move = back * SIMD4(own[start], own[start + 1], own[start + 2], 0)
            (own[start], own[start + 1], own[start + 2]) = (move.x, move.y, move.z)
        }
        return own.withUnsafeBytes { Data($0) }
    }
}

nonisolated private extension SIMD3<Float> {
    init(_ spot: StudySpot) { self.init(Float(spot.x), Float(spot.y), Float(spot.z)) }
}
