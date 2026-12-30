#if DEBUG
import RevZeroCore
import UIKit

/// Large changes of examples, drawn on their way at sixty frames a second, for CI to look at. `--demo glide` runs it.
///
/// It fails when a glide does not end on the picture of the build itself, or when a new build in the middle of one makes
/// the picture jump.
enum Glides {
    private static let changes = [
        (example: "bearing-block", name: "axis", values: ["62", "48"]),
        (example: "bearing-block", name: "width", values: ["150", "120"]),
        (example: "grab-handle", name: "Room for the hand", values: ["68", "28"]),
        (example: "copper-lamp", name: "height", values: ["", ""]),
        (example: "keepsake-box", name: "Opening.position", values: ["-90", "-20"]),
        (example: "twisted-vase", name: "sidesCount", values: ["8", "10"]),
        (example: "quadcopter", name: "show_propellers", values: ["false", "true"]),
    ]
    private static let size = 512
    /// The mean difference, of 255, that two pictures of the same thing may have.
    private static let same = 0.02

    static func run(in app: AppModel) async throws {
        var passed = true
        for change in changes {
            guard let example = Example.with(id: change.example), let renderer = app.renderer else { continue }
            try await app.open(example)
            await app.document?.settled()
            guard let document = app.document, let parameter = document.parameters.first(where: { $0.name == change.name }) else { continue }
            var scenes = [document.scene].compactMap(\.self)
            for value in values(change.values, of: parameter) {
                document.set(parameter, to: value)
                await document.settled()
                if let scene = document.scene { scenes.append(scene) }
            }
            if scenes.count == 3 {
                passed = try await film(scenes, as: "\(change.example)-\(change.name.replacing(" ", with: "-"))", with: renderer) && passed
            } else {
                print("glide: \(change.example) did not build") // lint: allow read by CI
                passed = false
            }
            await app.close()
        }
        if let example = Example.with(id: "heat-exchanger"), let renderer = app.renderer {
            try await app.open(example)
            await app.document?.settled()
            passed = try await alone(in: app.document, with: renderer) && passed
            await app.close()
        }
        print("demo \(passed ? "ready" : "failed"): glide") // lint: allow read by CI
    }

    /// Every copy of a part shown without the rest, and the whole model again.
    private static func alone(in document: ModelDocument?, with renderer: Renderer) async throws -> Bool {
        guard let document, let whole = document.shown, let part = whole.build.parts.first(where: { $0.names.count > 1 }) else {
            print("glide: nothing to show alone") // lint: allow read by CI
            return false
        }
        document.toggleAlone(Set(part.names))
        guard let alone = document.shown else { return false }
        document.showWhole()
        guard let last = document.shown else { return false }
        return try await film([whole, alone, last], as: "alone", with: renderer)
    }

    /// Empty ones are chosen from the slider: far up, then half way back.
    private static func values(_ given: [String], of parameter: Parameter) -> [String] {
        guard case let .slider(low, high, _) = parameter.control, given.contains("") else { return given }
        return [0.9, 0.6].map { writtenNumber(number: (low + (high - low) * $0).rounded()) }
    }

    private static func film(_ scenes: [ModelScene], as name: String, with renderer: Renderer) async throws -> Bool {
        let whole = renderer.drawing(of: scenes[1], selection: nil, palette: .light)
        let camera = Camera().facing(.corner).framing(low: whole.low, high: whole.high, aspect: 1)
        func still(_ scene: ModelScene) async -> UIImage? {
            await renderer.picture(renderer.drawing(of: scene, selection: nil, palette: .light), camera: camera, size: size, isOpaque: true)
        }
        func moving(_ scene: ModelScene, _ motion: Motion) async -> UIImage? {
            await renderer.picture(
                renderer.drawing(of: scene, selection: nil, palette: .light, motion: motion),
                leaving: motion.leaving.map { renderer.drawing(of: $0.scene, selection: nil, palette: .light, motion: $0.motion, only: $0.parts) },
                camera: camera, size: size, isOpaque: true
            )
        }
        func glide(to scene: ModelScene, from old: ModelScene, last: Motion?) -> Motion? {
            let clock = ContinuousClock()
            let start = clock.now
            // A shared computer without a graphics chip is no measure of a phone, and the picture is of the glide.
            let arrival = Arrival(of: scene, after: old, patience: .seconds(5), device: renderer.device)
            let took = (clock.now - start) / .milliseconds(1)
            print("glide: \(name) matched in \(hundredths(took)) ms, \(arrival.passages.count) meshes glide") // lint: allow read by CI
            return Motion(to: scene, from: old, arrival: arrival, last: last, gap: 1, fadesOnly: false, palette: .light, device: renderer.device)
        }
        guard let first = await still(scenes[0]), let last = await still(scenes[2]), let motion = glide(to: scenes[1], from: scenes[0], last: nil) else { return false }
        var frames = [first]
        for _ in 0..<8 where motion.advance(by: 1 / 60) {
            if let frame = await moving(scenes[1], motion) { frames.append(frame) }
        }
        // Another build arrives half way, as under a finger. It waits for a fade to end, as in the view.
        var current: Motion? = motion
        while let fading = current, fading.isFading {
            if !fading.advance(by: 1 / 60) {
                current = nil
            } else if let frame = await moving(scenes[1], fading) {
                frames.append(frame)
            }
        }
        guard let second = glide(to: scenes[2], from: scenes[1], last: current) else { return false }
        let turned = await moving(scenes[2], second).flatMap { frame in frames.last.map { difference($0, frame) } } ?? .infinity
        while second.advance(by: 1 / 60) {
            if let frame = await moving(scenes[2], second) { frames.append(frame) }
        }
        frames.append(last)
        let steps = zip(frames, frames.dropFirst()).map { difference($0, $1) }
        let jump = await still(scenes[1]).map { difference(first, $0) } ?? 0
        print("glide: \(name) jump \(hundredths(jump)), steps \(steps.map { "\(hundredths($0))" }.joined(separator: " ")), new build half way \(hundredths(turned))") // lint: allow read by CI
        for (index, frame) in frames.enumerated() where index.isMultiple(of: 2) {
            let number = index < 10 ? "0\(index)" : "\(index)"
            try frame.jpegData(compressionQuality: 0.8)?.write(to: .documentsDirectory.appending(path: "glide-\(name)-\(number).jpg"))
        }
        // Nothing left over: a scene at rest is drawn with no motion at all, and the last step into it is a small one.
        return max(steps.last ?? .infinity, turned) < max(jump / 4, same)
    }

    /// The mean difference of two pictures of one size, of 255.
    private static func difference(_ one: UIImage, _ other: UIImage) -> Double {
        guard let a = one.cgImage?.dataProvider?.data as Data?, let b = other.cgImage?.dataProvider?.data as Data?, a.count == b.count, !a.isEmpty else {
            return .infinity
        }
        let sum = zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
        return Double(sum) / Double(a.count)
    }

    private static func hundredths(_ value: Double) -> Double { (value * 100).rounded() / 100 }
}
#endif
