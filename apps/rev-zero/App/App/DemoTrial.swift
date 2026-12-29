#if DEBUG
import RevZeroCore
import UIKit
import simd

/// Trials for CI to photograph. `--demo trial`, `trial-pulled` and `trial-stopped` run them.
enum DemoTrial {
    static func run(_ view: String, in app: AppModel) async throws {
        // The arm stays as somebody leaves it, and the lid of the box falls shut.
        guard let example = Example.with(id: view == "trial-stopped" ? "keepsake-box" : "robot-arm") else { return }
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
            // The arm comes after the finger.
            try await Task.sleep(for: .seconds(1))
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
            _ = document.set(["Opening.position": "-60"])
            await document.settled()
            try await reaches(.running, desk)
            if desk.state.run != run { print("trial: after a change it starts again") } // lint: allow read by CI
            try await reaches(.resting, desk)
            let before = document.project.overrides
            desk.keep()
            try await reaches(.off, desk)
            let isKept = document.project.overrides != before
            await document.undo()
            await document.settled()
            print("trial: kept as one step: \(isKept), one undo: \(document.project.overrides == before)") // lint: allow read by CI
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
            // PROBE: the Mac reads what the memory is made of.
            if after.count == 7 || after.count == 16 {
                print("memory: look \(after.count)") // lint: allow read by CI
                try await Task.sleep(for: .seconds(6))
            }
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
#endif
