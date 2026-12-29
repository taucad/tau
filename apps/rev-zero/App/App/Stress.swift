#if DEBUG
import RealityKit
import RevZeroCore
import SwiftUI

/// Uses the app hard for a minute or two and reports what it cost, so that memory which only grows is seen in CI
/// and not on someone's phone. `--demo stress` runs it.
///
/// Three things fail it: a closed project that something still holds, memory that keeps growing while the same thing is
/// done again, and a language model that keeps the memory when it should not (`StressModels.swift`). Timings are printed and never judged, because a shared build machine is no phone.
enum Stress {
    /// How many megabytes the later rounds may add. A cache may still be filling up.
    private static let whileCaching = 24.0
    /// Nothing is kept from one time to the next, so this is only noise.
    private static let whileRepeating = 4.0

    static func run(in app: AppModel) async throws -> Bool {
        report("start: \(megabytes()) MB, \(EngineHost.available / 1_048_576) MB to use")
        var passed = try await drags(in: app)
        passed = try await reopening(in: app) && passed
        passed = try await rooms(in: app) && passed
        passed = try await large(in: app) && passed
        passed = try await models(in: app) && passed
        report("end: \(megabytes()) MB")
        return passed
    }

    private static var layouts: [String: Int] = [:]

    /// Counts how often a view is laid out, and has it say why a few times.
    static func laysOut(_ view: String, _ why: () -> Void) {
        layouts[view, default: 0] += 1
        if isDragging, layouts[view, default: 0] < 8 { why() }
    }
    private static var isDragging = false

    // MARK: - Rounds

    /// A slider pulled back and forth, faster than the model can be built.
    private static func drags(in app: AppModel) async throws -> Bool {
        try await app.create(named: Demo.name)
        app.document?.write(Demo.source)
        await app.document?.settled()
        let frames = FrameMeter()
        layouts = [:]
        isDragging = true
        defer { isDragging = false }
        var round = 0
        let steady = try await staysSteady("drags", times: 12, within: whileCaching) {
            for step in 0..<60 {
                set("cup_height", to: "\(40 + (step * 7 + round) % 100)", in: app, gesture: "drag")
                set("tray_length", to: "\(80 + (step * 5 + round) % 120)", in: app, gesture: "drag")
                try await Task.sleep(for: .milliseconds(16))
            }
            app.document?.endGesture()
            await app.document?.settled()
            round += 1
        }
        report("drags: \(frames.stop())")
        // The slider moved 1,440 times. What only stands around the model has no reason to follow it.
        let most = layouts.values.max() ?? 0
        report("drags: laid out again: \(layouts.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", "))")
        report("drags: one edit takes \(try await edits(of: "cup_height", from: 50, in: app))")
        // It is done once more when the memory jumped.
        return await closes("drags", app) && steady && most * 12 < 100 * round
    }

    /// The same project opened and left again and again.
    private static func reopening(in app: AppModel) async throws -> Bool {
        guard let example = Example.with(id: "heat-exchanger") else { return true }
        try await app.open(example)
        await app.document?.settled()
        guard let project = app.document?.project else { return false }
        var passed = await closes("reopening", app)
        var times: [Duration] = []
        let steady = try await staysSteady("reopening") {
            let clock = ContinuousClock()
            let start = clock.now
            try await app.open(project)
            await app.document?.settled()
            times.append(clock.now - start)
            app.panel = .parts
            // Long enough for the views to appear, which is what could be left behind.
            try await Task.sleep(for: .milliseconds(600))
            passed = await closes("reopening", app) && passed
        }
        report("reopening: \(summary(times))")
        return steady && passed
    }

    /// The room opened again and again, without its camera, which the simulator does not have.
    private static func rooms(in app: AppModel) async throws -> Bool {
        guard let example = Example.with(id: "heat-exchanger") else { return true }
        try await app.open(example)
        await app.document?.settled()
        let root = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.keyWindow?.rootViewController
        let steady = try await staysSteady("rooms") {
            let room = Room()
            room.show(app.document?.scene, selection: nil)
            // RealityKit takes in and lets go of meshes only while it draws.
            let screen = UIHostingController(rootView: RealityView { content in // NATIVE
                content.camera = .virtual
                content.add(room.anchor)
            })
            root?.present(screen, animated: false)
            try await Task.sleep(for: .milliseconds(400))
            screen.dismiss(animated: false)
            try await Task.sleep(for: .milliseconds(200))
        }
        return await closes("rooms", app) && steady
    }

    /// Forty finely divided parts that all change at once, so nothing can be used again.
    private static func large(in app: AppModel) async throws -> Bool {
        try await app.create(named: Demo.name)
        app.document?.write(model)
        await app.document?.settled()
        report("large: \(app.document?.scene?.build.triangleCount ?? 0) triangles, \(megabytes()) MB")
        let frames = FrameMeter()
        var step = 0
        // More than the edits that caches keep, so that the later half shows whether they let go of the rest.
        let steady = try await staysSteady("large", times: 40, within: whileCaching) {
            set("size", to: "\(20 + step)", in: app)
            await app.document?.settled()
            step += 1
        }
        report("large: \(frames.stop())")
        report("large: one edit takes \(try await edits(of: "size", from: 36, in: app))")
        // What the phone does when it runs short.
        await app.document?.releaseMemory()
        report("large: \(megabytes()) MB after a memory warning")
        return await closes("large", app) && steady
    }

    private static let model = """
    size = 20; // [20:1:60]
    $fn = 96;
    module ball(i) { sphere(d = size + i / 10); }
    \((0..<40).map { "translate([\($0 % 8 * 70), \($0 / 8 * 70), 0]) ball(\($0));" }.joined(separator: "\n"))
    """

    // MARK: - Measuring

    private static func set(_ name: String, to literal: String, in app: AppModel, gesture: String? = nil) {
        guard let parameter = app.document?.parameters.first(where: { $0.name == name }) else { return }
        app.document?.set(parameter, to: literal, gesture: gesture)
    }

    private static func edits(of name: String, from first: Int, in app: AppModel) async throws -> String {
        let clock = ContinuousClock()
        var times: [Duration] = []
        for value in first..<(first + 12) {
            let start = clock.now
            set(name, to: "\(value).5", in: app)
            await app.document?.settled()
            times.append(clock.now - start)
        }
        return summary(times)
    }

    private static func summary(_ times: [Duration]) -> String {
        let sorted = times.map { $0 / .milliseconds(1) }.sorted()
        guard let most = sorted.last else { return "nothing" }
        return "\(rounded(sorted[sorted.count / 2])) ms, \(rounded(most)) ms at most"
    }

    /// The same thing a number of times over. When memory rose, as many more tell a leak, which rises again, from the
    /// system taking something in once.
    static func staysSteady(
        _ round: String, times: Int = 16, within allowance: Double = whileRepeating, during turn: () async throws -> Void
    ) async throws -> Bool {
        for _ in 0..<2 {
            var memory: [Double] = []
            for _ in 0..<times {
                try await turn()
                memory.append(megabytes())
            }
            if isSteady(round, memory, within: allowance) { return true }
        }
        return false
    }

    /// The first half fills caches. Growth after that is judged on the lowest of each quarter: what is lost for good raises
    /// that too, and a picture that is still being let go, about 5 MB in the room, does not.
    private static func isSteady(_ round: String, _ memory: [Double], within allowance: Double) -> Bool {
        let later = memory.suffix(memory.count / 2)
        guard let before = later.prefix(later.count / 2).min(), let after = later.suffix(later.count / 2).min() else { return true }
        let growth = after - before
        let steady = growth <= allowance
        report("\(round): \(memory.map { "\($0)" }.joined(separator: " ")) MB\(steady ? "" : " GREW")")
        return steady
    }

    /// Leave the project, and see that nothing holds on to it or its engine.
    private static func closes(_ round: String, _ app: AppModel) async -> Bool {
        weak let document = app.document
        weak let engine = app.document?.engine
        await app.close()
        // Views and the last save let go a moment later.
        for _ in 0..<100 where document != nil || engine != nil { try? await Task.sleep(for: .milliseconds(50)) }
        if document != nil { report("\(round): THE CLOSED PROJECT IS STILL HELD") }
        if engine != nil { report("\(round): THE CLOSED ENGINE IS STILL HELD") }
        return document == nil && engine == nil
    }

    /// What the system counts against the app's limit.
    static func megabytes() -> Double {
        Footprint.read().map { rounded($0.now) } ?? -1
    }

    private static func rounded(_ value: Double) -> Double { (value * 10).rounded() / 10 }

    static func report(_ line: String) { print("stress: \(line)") } // lint: allow read by CI
}

/// Counts the moments the main thread was too busy to draw.
final class FrameMeter: NSObject {
    private var link: CADisplayLink?
    private var last: CFTimeInterval?
    private var frames = 0
    private var late = 0
    private var longest = 0.0

    override init() {
        super.init()
        link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ link: CADisplayLink) {
        if let last {
            let gap = link.timestamp - last
            frames += 1
            if gap > 0.05 { late += 1 }
            longest = max(longest, gap)
        }
        last = link.timestamp
    }

    func stop() -> String {
        // The link holds its target until it is told to stop.
        link?.invalidate()
        link = nil
        return "\(late) of \(frames) frames later than 50 ms, \(Int(longest * 1000)) ms at most"
    }
}
#endif
