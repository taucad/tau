#if DEBUG
import RevZeroCore
import UIKit
import simd

/// Trials for CI to photograph. `--demo trial`, `trial-pulled` and `trial-stopped` run them.
enum DemoTrial {
    static func run(_ view: String, in app: AppModel) async throws {
        guard let example = Example.with(id: "robot-arm") else { return }
        TrialDesk.makeSource = { FallingParts() }
        try await app.open(example)
        await app.document?.settled()
        _ = await app.go(to: .model)
        // The view appears first and finds its size.
        try await Task.sleep(for: .seconds(1))
        guard let document = app.document, let canvas = canvas() else { throw AppError.noExample }
        let desk = document.trial
        switch view {
        case "trial-pulled":
            desk.start()
            try await reaches(.running, desk)
            try await Task.sleep(for: .milliseconds(600))
            guard let start = canvas.pullable() else { throw AppError.noExample }
            for step in 0..<12 {
                canvas.pull(from: start, to: CGPoint(x: start.x + CGFloat(step) * 3, y: start.y - CGFloat(step) * 4))
                try await Task.sleep(for: .milliseconds(16))
            }
            try await until { desk.pull?.force != nil }
            print("trial: \(desk.state.isHeld ? "a finger holds a part" : "nothing is held")") // lint: allow read by CI
        case "trial-stopped":
            desk.start()
            try await reaches(.resting, desk)
            desk.stop()
            try await until { !canvas.isTried && !canvas.isGliding }
            print("trial: it came to rest, and after Stop every part is back") // lint: allow read by CI
            desk.start()
            try await reaches(.running, desk)
            let run = desk.state.run
            _ = document.set(["Elbow.position": "-70"])
            await document.settled()
            try await reaches(.running, desk)
            if desk.state.run != run { print("trial: after a change it starts again") } // lint: allow read by CI
            try await reaches(.resting, desk)
            let before = document.items
            desk.keep()
            try await reaches(.off, desk)
            let isKept = document.items != before
            await document.undo()
            await document.settled()
            print("trial: kept as one step: \(isKept), one undo: \(document.items == before)") // lint: allow read by CI
            try await repeats(desk)
        default: break
        }
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// The first trials fill what is kept anyway, such as the buffers of the picture.
    private static func repeats(_ desk: TrialDesk) async throws {
        var after: [Double] = []
        for _ in 0..<16 {
            desk.start()
            try await reaches(.running, desk)
            try await Task.sleep(for: .milliseconds(300))
            desk.stop()
            try await Task.sleep(for: .milliseconds(400))
            after.append(Footprint.read()?.now ?? 0)
        }
        // What stays is in every reading. The least of four leaves out what the system holds for a moment.
        let growth = (after[12...].min() ?? 0) - (after[4..<8].min() ?? 0)
        print("trial: 16 trials, memory flat: \(growth < 4), \((growth * 10).rounded() / 10) MB more after the last four than after the fifth to the eighth") // lint: allow read by CI
        print("trial: MB after each: \(after.map { Int($0.rounded()) })") // lint: allow read by CI
    }

    private static func reaches(_ stage: TrialStage, _ desk: TrialDesk) async throws {
        try await until { desk.stage == stage }
    }

    /// A simulator without a graphics chip is slow, and a trial then runs slower than life.
    static func until(_ isSo: () -> Bool) async throws {
        for _ in 0..<1_200 where !isSo() { try await Task.sleep(for: .milliseconds(50)) }
        if !isSo() { throw AppError.noExample }
    }

    static func canvas() -> ModelCanvas? {
        func canvas(in view: UIView) -> ModelCanvas? { view as? ModelCanvas ?? view.subviews.lazy.compactMap { canvas(in: $0) }.first }
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return scene?.keyWindow.flatMap { canvas(in: $0) }
    }
}

/// Stands in for the solver: every part falls straight to the ground, bounces twice and lies still. It is made up, and
/// no measure of anything.
private actor FallingParts: TrialSource {
    private var starts: [simd_float4x4] = []
    private var heights: [Float] = []
    private var time: Float = 0
    private var hand: TrialHand?
    private var pulled: SIMD3<Float> = .zero

    func read(_ scene: ModelScene) async throws -> TrialReading {
        starts = scene.build.instances.map { simd_float4x4(columnMajor: $0.transform) }
        heights = zip(scene.build.instances, starts).map { instance, place in
            guard let mesh = scene.meshes[instance.meshKey] else { return 0 }
            let corners = (0..<8).map { corner in
                let point = SIMD3(corner & 1 == 0 ? mesh.low.x : mesh.high.x, corner & 2 == 0 ? mesh.low.y : mesh.high.y, corner & 4 == 0 ? mesh.low.z : mesh.high.z)
                return (place * SIMD4(point, 1)).z
            }
            return max((corners.min() ?? 0) - scene.foot, 0)
        }
        return TrialReading(isLoose: heights.map { $0 > 1 })
    }

    func next() async throws -> TrialFrame {
        time += 1 / 60
        var frame = TrialFrame(places: starts, isStill: hand == nil && time > 2.5)
        for index in starts.indices { frame.places[index].columns.3.z -= heights[index] * (1 - Self.height(at: time - 0.02 * Float(index))) }
        if let hand {
            // The part comes after the finger, and the force is that of the spring between them.
            let now = (frame.places[hand.part] * SIMD4(hand.point, 1)).direction + pulled
            let gap = hand.target - now
            pulled += gap * 0.2
            frame.force = Double(length(gap)) * 0.1 + 1
            frame.places[hand.part].columns.3 += SIMD4(pulled, 0)
        }
        return frame
    }

    func hold(_ hand: TrialHand?) async {
        if hand == nil { pulled = .zero }
        self.hand = hand
    }

    /// Made up as well: the whole model a little to the side.
    func kept(in frame: TrialFrame) async -> [SceneItemChange] {
        [SceneItemChange(item: String(repeating: "0", count: 32), change: .place(rows: [1, 0, 0, 25, 0, 1, 0, 0, 0, 0, 1, 0]))]
    }

    /// From 1 at the start to 0 on the ground, with two bounces.
    private static func height(at time: Float) -> Float {
        var (time, top) = (max(time, 0), Float(1))
        // Half a second for the first fall.
        if time < 0.5 { return 1 - time * time * 4 }
        time -= 0.5
        for _ in 0..<2 {
            top *= 0.16
            let half = 0.5 * top.squareRoot()
            if time < 2 * half { return top * (1 - (time - half) * (time - half) / (half * half)) }
            time -= 2 * half
        }
        return 0
    }
}
#endif
