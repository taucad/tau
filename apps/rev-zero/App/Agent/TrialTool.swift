import Foundation
import RevZeroCore
#if os(iOS)
import UIKit
#endif

/// `try_model`: the assistant asks physics about its own model, and corrects it (D353, D354).
///
/// Its words are those of a family, which `docs/decisions/trial-tool.md` has: a `kind`, a `part`, what it is `expecting`,
/// and an answer that begins with what came of it.
extension AgentTool {
    static let trySummary = "Try the open model with real physics, and get numbers. `stand` lets everything go: does it stay where it was put? `tilt` then leans the ground further and further: at what angle does something slide or tip? `pull` then pulls or pushes a part harder and harder: at how many newtons does it go? `drive` lets the program of a circuit's board run and moves one of its values: do the servos bring what they hold to where it belongs, how long do they take, and does the supply bear it? Use it before you say that a stand, a hook, a case, a lid or a foot does its work, and again after a change that was to mend it. Put the thing that it is made for into the trial with `with`, such as the phone on its stand. That thing is there for the trial only. For whether something bends, breaks or gets too hot, use check_model instead. It changes nothing in the model and does not disturb what the person sees. The result says what came of it, where things went, what they weigh and what was assumed, with a picture of the end."

    static var tryInput: JSONValue {
        func three(_ description: String) -> JSONValue {
            ["type": "array", "items": ["type": "number"], "minItems": 3, "maxItems": 3, "description": .string(description)]
        }
        let guest: JSONValue = [
            "type": "object",
            "properties": [
                "real_thing": ["type": "string", "enum": .array(RealThing.all.map { .string($0.id) }), "description": "The same as in place_beside, at its real size and weight. As it comes, it lies or stands on its underside with its front to -Y."],
                "turned": three("Degrees about X, then Y, then Z. [70, 0, 0] stands a phone up on its lower edge, leaning back by 20°. Leave out for as it comes."),
                "at": three("Where the middle of what it then stands on goes, in the model's millimetres: X, Y and the height. For a phone that leans it is the middle of its lower edge. Leave about half a millimetre of air to everything, because things that begin inside each other throw each other away."),
            ],
            "required": ["real_thing", "at"], "additionalProperties": false,
        ]
        return [
            "type": "object",
            "properties": [
                "kind": ["type": "string", "enum": .array(TrialQuestion.kinds.map { .string($0.word) })],
                "part": ["type": "string", "description": "For pull: the thing or the part to pull, by its name. Leave out when there is only one. For drive: the name of the value in the program, such as angle."],
                "towards": ["type": "string", "enum": .array(TrialQuestion.sides.map { .string($0.word) }), "description": "For tilt, the side of the ground that goes down; front if left out. For pull, which way; up if left out. The front faces -Y."],
                "most": ["type": "number", "exclusiveMinimum": 0, "description": "How far to go: degrees for tilt, 45 if left out and 80 at most; newtons for pull, 20 if left out. A finger gives about 10, a hand 50."],
                "to": ["type": "number", "description": "For drive: the number that the value goes to, within its least and most."],
                "seconds": ["type": "number", "minimum": 0, "maximum": 20, "description": "For drive: how long the value takes to go there, 1 if left out. The program may be slower."],
                "with": ["type": "array", "items": guest, "maxItems": 4, "description": "Real things to try the model with."],
                "expecting": ["type": "string", "description": "What comes of it if the model is right, with numbers."],
            ],
            "required": ["kind", "expecting"], "additionalProperties": false,
        ]
    }
}

/// What the assistant asked, in the core's words.
enum TrialQuestion {
    static let kinds: [(kind: AttemptKind, word: String)] = [(.stand, "stand"), (.tilt, "tilt"), (.pull, "pull"), (.drive, "drive")]
    static let sides: [(side: AttemptSide, word: String)] = [
        (.left, "left"), (.right, "right"), (.front, "front"), (.behind, "behind"), (.up, "up"), (.down, "down"),
    ]

    /// `nil` when the words are not known.
    static func ask(in input: JSONValue) -> AttemptAsk? {
        guard let kind = kinds.first(where: { $0.word == input["kind"]?.string })?.kind else { return nil }
        let named = input["towards"]?.string
        guard let side = named.map({ name in sides.first { $0.word == name }?.side }) ?? (kind == .pull ? .up : .front) else { return nil }
        if kind == .drive {
            guard let to = input["to"]?.number else { return nil }
            return AttemptAsk(kind: kind, part: input["part"]?.string, towards: side, most: to, seconds: input["seconds"]?.number ?? 1)
        }
        let most = input["most"]?.number ?? (kind == .tilt ? 45 : 20)
        return AttemptAsk(kind: kind, part: input["part"]?.string, towards: side, most: min(most, kind == .tilt ? 80 : 10_000), seconds: 0)
    }
}

/// Runs one question on a thread of its own, so that it holds up nobody.
private actor TrialAsker {
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.attempt", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private var attempt: Attempt?

    func begin(_ model: TrialModel, instances: [Instance], ask: AttemptAsk) throws {
        attempt = try Attempt(files: model.files, things: model.things, instances: instances, ask: ask)
    }

    func guest(_ files: [ProjectFile], model: String, instances: [Instance], turned: [Double], at: [Double]) throws -> AttemptGuest {
        try attemptGuest(files: files, model: model, instances: instances, turned: turned, at: at)
    }

    /// A tenth of a second of work. The answer, once there is one.
    func goOn() -> AttemptAnswer? {
        guard let attempt, attempt.goOn() else { return nil }
        return attempt.answer()
    }
}

extension AppModel {
    func tryModel(_ input: JSONValue, on page: ModelPage, work: TurnWork) async -> ToolResult {
        guard let ask = TrialQuestion.ask(in: input) else {
            return .failure("Say what to try: \(TrialQuestion.kinds.map(\.word).joined(separator: ", ")), and towards one of \(TrialQuestion.sides.map(\.word).joined(separator: ", ")). For drive, say where the value goes with `to`.")
        }
        // It is told what is recorded, never what a hand still holds.
        let now = await page.read()
        guard !now.isEmpty else { return .failure("There is nothing to try yet. Make the model first.") }
        guard let still = await page.still(of: now) else { return .failure("The model could not be finished. Try again.") }
        guard still.building.isEmpty else { return .failure("It cannot be tried yet, because this is still being built: \(still.building.joined(separator: ", ")). What is built is kept, so do something else and try it again later.") }
        guard still.missing.isEmpty, var scene = still.scene else { return .failure("The model does not build, so it cannot be tried. \(still.missing.first ?? "")") }
        var model = await page.tried(now)
        let asker = TrialAsker()
        do {
            for (number, wanted) in (input["with"]?.array ?? []).prefix(4).enumerated() {
                guard !work.isStopped else { return .failure(AgentTool.stopped) }
                let name = wanted["real_thing"]?.string ?? ""
                guard let thing = RealThing.with(id: name), let at = wanted["at"]?.array?.compactMap(\.number), at.count == 3 else {
                    return .failure("There is no real thing “\(name)”, or nothing says where it goes.")
                }
                let texts = Dictionary(model.files.compactMap { file in file.bytes.flatMap { String(data: $0, encoding: .utf8) }.map { (file.path, $0) } }) { first, _ in first }
                guard let copies = await thing.copies(for: texts), let device = renderer?.device else { return .failure("“\(thing.name)” could not be read.") }
                model.files += copies.files
                let project = Project(name: thing.name, entry: copies.path, with: nil)
                guard let drawn = await EngineHost.model(of: project, files: model.files, on: device) else { return .failure("“\(thing.name)” could not be made.") }
                let turned = wanted["turned"]?.array?.compactMap(\.number) ?? [0, 0, 0]
                let guest = try await asker.guest(model.files, model: copies.path, instances: drawn.build.instances, turned: turned, at: at)
                model.things.append(TrialThing(item: "with \(number)", name: thing.name, model: copies.path, values: [], place: guest.place))
                scene.build.instances += guest.instances
                scene.meshes.merge(drawn.meshes) { first, _ in first }
                scene.pictures.merge(drawn.pictures) { first, _ in first }
            }
            try await asker.begin(model, instances: scene.build.instances, ask: ask)
            var answer: AttemptAnswer?
            while answer == nil {
                guard !work.isStopped else { return .failure(AgentTool.stopped) }
                answer = await asker.goOn()
            }
            guard let answer else { return .failure(AgentTool.stopped) }
            return await told(answer, of: scene, expecting: input["expecting"]?.string ?? "", sees: !work.isBrief)
        } catch {
            return .failure("It could not be tried. \(message(for: error))")
        }
    }

    /// The answer in words, and a picture of how it ended.
    private func told(_ answer: AttemptAnswer, of scene: ModelScene, expecting: String, sees: Bool) async -> ToolResult {
        var result = ToolResult(text: answer.report)
        if !expecting.isEmpty { result.text += "\nYou expected: \(expecting)" }
        result.text += "\nIf that is not what came of it, change the model and try again before you say that it is done."
        // The system takes the GPU away from an app that has left the screen.
        guard sees, !Host.isInBackground else { return result }
        var end = scene
        (end.id, end.build.instances, end.build.bounds) = (UUID(), answer.instances, answer.bounds)
        // A bent part has a mesh of its own, with a key that no part had before.
        let finer = Dictionary(answer.skins.map { ($0.part, $0.mesh) }) { first, _ in first }
        for shape in answer.shapes {
            let part = Int(shape.part)
            guard end.build.instances.indices.contains(part), let drawn = end.meshes[end.build.instances[part].meshKey],
                  let base = finer[shape.part].map({ GPUMesh($0, device: drawn.vertices.device) }) ?? drawn,
                  let bent = GPUMesh(base, vertices: shape.vertices, edges: shape.edges) else { continue }
            var key = UInt64(part)
            while end.meshes[key] != nil { key += 1 }
            end.meshes[key] = bent
            end.build.instances[part].meshKey = key
        }
        // What fell far away is not in the box.
        guard let low = SIMD3<Float>(answer.bounds.min), let high = SIMD3<Float>(answer.bounds.max) else { return result }
        let sight = Vantage(version: "", direction: .corner, low: low, high: high)
        guard let picture = await renderer?.closeUp(of: end, like: sight, focus: nil, size: 768) else { return result }
        result.image = picture
        result.text += "\nThe picture shows how it ended, \(aimWords(aim: ViewDirection.corner.aim)). It is \(writtenNumber(number: Double(sight.width.rounded()))) mm wide at its middle."
        return result
    }
}

// MARK: - A pull that the person sees

extension AgentTool {
    static var pullInput: JSONValue {
        [
            "type": "object",
            "properties": [
                "part": ["type": "string", "description": "The part, by its name in the list of parts."],
                "newtons": ["type": "number", "exclusiveMinimum": 0, "description": "A finger gives about 10. A part takes no more than it can bear, and the result says so."],
                "towards": ["type": "string", "enum": .array(TrialQuestion.sides.map { .string($0.word) }), "description": "Up if left out. A tendon has a way of its own."],
                "seconds": ["type": "number", "minimum": .number(0.5), "maximum": 10, "description": "2 if left out. Then it is let go."],
            ],
            "required": ["part", "newtons"], "additionalProperties": false,
            "description": "With the view of the model, and only when the person asks to have a part pulled or moved with physics, or to see that.",
        ]
    }
}

extension AppModel {
    /// What a finger does, for whoever cannot drag or wants a certain force (D626).
    func pullPart(_ input: JSONValue, of document: ModelDocument, work: TurnWork) async -> ToolResult {
        guard let named = input["part"]?.string, let newtons = input["newtons"]?.number, newtons > 0 else { return .failure("Say which part to pull, and with how many newtons.") }
        let word = input["towards"]?.string ?? "up"
        guard let side = TrialQuestion.sides.first(where: { $0.word == word })?.side else { return .failure("Pull towards one of \(TrialQuestion.sides.map(\.word).joined(separator: ", ")).") }
        let desk = document.trial
        if !desk.isOn { document.turnOnGravity() }
        // Cutting up a hollow model takes a while.
        let end = ContinuousClock.now + .seconds(40)
        while desk.seenHand?.pulledParts.isEmpty != false {
            guard desk.isOn, ContinuousClock.now < end, !work.isStopped else {
                return .failure(work.isStopped ? AgentTool.stopped : desk.problem ?? "Physics could not be turned on.")
            }
            do { try await Task.sleep(for: .milliseconds(50)) } catch { return .failure(AgentTool.stopped) }
            // It is on, and everything is part of the ground.
            if desk.seenHand?.isTried == true { break }
        }
        guard let hand = desk.seenHand else { return .failure("The model is not on the screen.") }
        let parts = hand.pulledParts
        guard !parts.isEmpty else { return .failure("Physics is on, but nothing in this model can be pulled.") }
        guard let part = parts.first(where: { $0.title.localizedCaseInsensitiveCompare(named) == .orderedSame }) ?? parts.first(where: { $0.title.localizedCaseInsensitiveContains(named) }) else {
            let titles = parts.map(\.title).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
            return .failure("No part that can be pulled is called “\(named)”. There are: \(titles.prefix(40).joined(separator: ", ")).")
        }
        let seconds = min(max(input["seconds"]?.number ?? 2, 0.5), 10)
        guard let came = await hand.press(part.part, towards: side, newtons: newtons, for: .seconds(seconds)) else {
            return .failure("The person has a finger on the model, or physics ended, so “\(part.title)” was not pulled to the end.")
        }
        return ToolResult(text: "“\(part.title)” was pulled for \(writtenNumber(number: seconds)) s and let go, and the person saw it. \(came)\nPhysics is still on. Nothing in the model has changed. The person can keep how it lies now, or turn physics off.")
    }
}
