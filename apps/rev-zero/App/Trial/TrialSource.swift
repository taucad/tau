import Foundation
import RevZeroCore
import simd

/// Where everything is at one moment of a trial, or while a hand works a joint (`PoseDesk`).
nonisolated struct TrialFrame: Sendable {
    /// For each part of the drawing, in its order, where it stands: from its own millimetres to those of the scene.
    var places: [simd_float4x4]
    /// The parts that a hand has moved by their joints. The others are the scene's own, and can be on a way there. A trial has
    /// them all, and this is `nil`.
    var only: Set<Int>?
    /// What is drawn instead of a part's own mesh, by its place in that list, where it is bent.
    var shapes: [Int: GPUMesh] = [:]
    /// How hard the finger pulls, in newtons.
    var force: Double?
    /// The hardest that it can pull what it holds.
    var most: Double?
    /// What it holds can go no further.
    var isAtEnd = false
    /// How far the part that is looked at can go now.
    var way: TrialWay?
    /// Nothing moves any more.
    var isStill = false
    /// Something has gone anywhere since the start.
    var hasMoved = false
    /// Why a board's servo does not move, or that its supply held it back.
    var says: String?

    /// Where it has a part, if that is not for the scene to say.
    func place(of part: Int) -> simd_float4x4? {
        only?.contains(part) != false && places.indices.contains(part) ? places[part] : nil
    }
}

/// A finger on a part.
nonisolated struct TrialHand: Sendable {
    /// Its place in the drawing's list of parts.
    var part: Int
    /// Where it took hold, in the part's own millimetres.
    var point: SIMD3<Float>
    /// Where the finger wants that point, in those of the scene.
    var target: SIMD3<Float>
}

/// A pull that was asked for in words. It is even, and goes one way.
nonisolated struct TrialPress: Sendable {
    var part: Int
    /// Where it takes hold, in the part's own millimetres.
    var point: SIMD3<Float>
    var towards: AttemptSide
    var newtons: Double
}

/// What the parts can do, known before the first frame.
nonisolated struct TrialReading: Sendable {
    /// For each part, whether a finger can move it.
    var isLoose: [Bool]
}

/// What makes the frames, off the main thread. Each run has its own, which goes when the run ends.
nonisolated protocol TrialSource: Sendable {
    /// Read the model. It throws a sentence for people when it cannot be tried.
    func read(_ scene: ModelScene) async throws -> TrialReading
    /// Go on by one frame, `TRIAL_FRAME` in the core. It throws when it has lost its way.
    func next() async throws -> TrialFrame
    /// Pull with this hand from now on, or let go.
    func hold(_ hand: TrialHand?) async
    /// The slider of a program's value was moved.
    func slide(_ name: String, to value: Double) async
    /// Say with each frame from now on how far this part can go, and say it now.
    func look(at part: Int?) async -> TrialWay?
    /// Pull like this until told to let go.
    func press(_ press: TrialPress) async
    /// What has come of that so far, in words.
    func pressed() async -> String?
    /// What the scene has to be told to look like this frame.
    func kept(in frame: TrialFrame) async -> TrialKept
}
