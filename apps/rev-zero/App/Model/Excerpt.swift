import Foundation
import RevZeroCore

/// Some parts of a model, shown without the others.
nonisolated struct Excerpt: Sendable {
    var names: Set<String>
    /// Where each of its instances is in the whole build, and how many that has.
    var places: [Int]
    var count: Int
}

nonisolated extension ModelScene {
    /// Whether the model has these parts and others beside them, so that showing them alone makes a difference.
    func hasMore(than names: Set<String>) -> Bool {
        let seen = build.instances.filter { $0.mode != .background }.map { $0.name.map(names.contains) == true }
        return seen.contains(true) && seen.contains(false)
    }

    /// The names that parts of an older build have here. Every copy of a part stays that when there are more or fewer.
    func names(for names: Set<String>, in old: ModelScene?) -> Set<String> {
        let wereAll = old?.build.parts.contains { $0.names.count > 1 && Set($0.names) == names } == true
        let row = wereAll ? build.parts.first { !names.isDisjoint(with: $0.names) }?.names : nil
        return row.map(Set.init) ?? names.intersection(build.instances.compactMap(\.name))
    }

    /// Only these parts, or the whole model without any, arriving from what was shown last.
    ///
    /// It has the meshes of the whole, so nothing is built or sent to the GPU, and it glides like any other scene.
    @MainActor func showing(_ names: Set<String>, after last: ModelScene?) -> ModelScene {
        if names.isEmpty, last?.excerpt == nil { return self }
        var scene = self
        scene.id = UUID()
        if !names.isEmpty {
            let places = build.instances.indices.filter { build.instances[$0].name.map(names.contains) == true }
            scene.excerpt = Excerpt(names: names, places: places, count: build.instances.count)
            scene.build.instances = places.map { build.instances[$0] }
            scene.build.bounds = box(of: nil, parts: names).map { box in
                Bounds(min: [box.low.x, box.low.y, box.low.z].map { Double($0) }, max: [box.high.x, box.high.y, box.high.z].map { Double($0) })
            }
        }
        // What the engine matched is known by the meshes, so it holds for some of the parts too.
        let passages = handover.take()?.passages ?? [:]
        scene.handover = Handover(last.map { last in
            var arrival = Arrival(scene, instead: last)
            arrival.passages = passages
            return arrival
        })
        return scene
    }

    /// How high the grid lies: under what stands on the ground or reaches below it, and right under a part shown alone.
    var foot: Float {
        guard let low = build.bounds.flatMap({ SIMD3<Float>($0.min) })?.z else { return 0 }
        return excerpt == nil ? min(low, 0) : low
    }
}
