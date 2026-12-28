import Foundation
import Metal
import RevZeroCore

/// The models of the projects that were left last, still on the GPU, so that going back to one shows it at once.
///
/// How many there are is a matter of memory (`memory_plan`, `keeps_ready`). A model here is only shown first: the project
/// is always built as well, and what the engine says takes its place.
final class ReadyScenes {
    private struct Kept {
        let project: Project
        let scene: ModelScene
        let bytes: UInt64
    }

    /// The one that was left last comes first.
    private var kept: [Kept] = []

    func keep(_ scene: ModelScene, of project: Project) {
        // The way to it from the scene before would keep that one's meshes too.
        scene.handover.take()
        let bytes = scene.meshes.values.reduce(0) { $0 + $1.byteCount } + scene.pictures.values.reduce(0) { $0 + $1.byteCount }
        forget(project.id)
        // What is here already has been taken from what the app may still use.
        let held = kept.reduce(0) { $0 + $1.bytes }
        let budget = memoryPlan(available: UInt64(max(0, EngineHost.available)) + held).readyBytes
        var (count, sum) = (UInt32(0), UInt64(0))
        kept = ([Kept(project: project, scene: scene, bytes: UInt64(bytes))] + kept).filter { one in
            guard keepsReady(count: count, kept: sum, bytes: one.bytes, budget: budget) else { return false }
            (count, sum) = (count + 1, sum + one.bytes)
            return true
        }
    }

    /// The model of a project if it has not been changed since. Whoever takes it has it.
    func take(_ project: Project) -> ModelScene? {
        guard let place = kept.firstIndex(where: { $0.project.id == project.id }) else { return nil }
        let one = kept.remove(at: place)
        // The disk keeps whole seconds.
        let isSame = abs(one.project.updatedAt.timeIntervalSince(project.updatedAt)) < 1
            && one.project.start == project.start && one.project.overrides == project.overrides
        return isSame ? one.scene : nil
    }

    func forget(_ project: UUID) { kept.removeAll { $0.project.id == project } }

    /// The system needs memory for something else.
    func release() { kept = [] }
}
