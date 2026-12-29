import Foundation
import RevZeroCore

/// What the assistant has seen and promised during one request.
struct TurnWork {
    /// The revision of the model it last saw. A change prepared against an older one is refused.
    var base: UInt64
    /// What it said a correct model would measure, and the revision that was said about.
    var expectation: Expectation?
    var expectedAt: UInt64?
    /// What it said a picture of a correct model would show.
    var look = ""
    /// The files whose sliders were tried, so an unchanged model is tried once.
    var tried: [String: String]?
    /// Whether results leave out the model's text and pictures, for a model that has no room for them.
    var isBrief = false
    /// The version of each file and value it last read, where several agents change one model. `nil` when it is alone.
    var seen: [String: UInt64]?
    /// Who does it, and for which message. The history of the scene says so.
    var author: SceneAuthor?
    /// Counts its own changes.
    var changes = 0
    /// What it changed beside others, the newest last, for `takeBack`. It outlives a turn, because “take that back” begins one.
    var own: [ModelDocument.OwnChange] = []
    private static let mostKept = 50
    /// Whether nobody else is at work, so that the newest change of all is the one that is meant.
    var isAlone = false

    /// A size only holds for the values it was given for. The number of bodies outlives a slider, but not a change by
    /// another agent.
    func expected(at revision: UInt64) -> Expectation? {
        guard var expectation, seen == nil || expectedAt == revision else { return nil }
        if expectedAt != revision { expectation.size = [] }
        return expectation
    }

    /// Note a change it has just made, before anybody else can make one. The rest is how the model was before it.
    mutating func wrote(_ document: ModelDocument, after revision: UInt64, _ before: ModelDocument.Snapshot, _ versions: [String: UInt64]) {
        guard document.revision != revision else { return }
        changes += 1
        guard seen != nil else { return }
        own = own.suffix(Self.mostKept - 1) + [document.change(since: before, versions)]
        for (name, version) in document.versions where version == document.revision { seen?[name] = version }
    }

    /// The same for a thing in the scene, with the path of its file when that is new.
    mutating func placed(in document: ModelDocument, after revision: UInt64, writing path: String? = nil) {
        guard document.revision != revision else { return }
        changes += 1
        guard seen != nil else { return }
        own = own.suffix(Self.mostKept - 1) + [document.changeOfThing()]
        if let path { seen?[path] = document.versions[path] }
    }
}

extension TurnWork {
    /// Take back its own newest change. False when somebody has changed the same since, whose work would be lost.
    mutating func takeBack(in document: ModelDocument) async -> Bool {
        if let step = own.last?.step {
            guard case .landed? = await document.undo(at: step) else { return false }
            own.removeLast()
            changes += 1
            return true
        }
        guard let last = own.last, document.takes(last.names, seen: last.became) else { return false }
        own.removeLast()
        document.takeBack(last, by: author)
        changes += 1
        for name in last.names {
            seen?[name] = document.versions[name]
            // It is again what its change before that had left.
            for place in own.indices where own[place].became[name] != nil && own[place].became[name] == last.was[name] {
                own[place].became[name] = document.versions[name]
            }
        }
        return true
    }
}

/// The result of measuring the model before a request may end.
struct ModelCheck {
    var verdict: Verdict
    /// For the assistant.
    var text = ""
    /// For the person, should it stay as it is.
    var plain = ""

    static let sound = ModelCheck(verdict: .sound)

    /// Sent in the person's place, so it says that it is not from them.
    var message: JSONValue { message(isLeading: false) }

    /// The same for one that leads, which has others correct it.
    func message(isLeading: Bool) -> JSONValue {
        let correct = isLeading ? "Have what is wrong corrected: write to the one that made that part, or start somebody for it, and wait for the report." : "Correct what is wrong."
        let note = """
        <automatic_check>
        This is from the app, not from the person. The model has these findings:
        \(text)

        \(correct) If a finding is exactly what the person asked for, leave it. Then write your reply to the \
        person again in full, without mentioning this check: they have not kept the last one. If you cannot correct \
        something, tell them plainly what is still wrong.
        </automatic_check>
        """
        return ["role": "user", "content": [["type": "text", "text": .string(note)]]]
    }
}

extension Inspection {
    /// Lines for the assistant, worst first.
    var report: String {
        let lines = findings.map { finding in
            switch finding.weight {
            case .broken: "BROKEN: \(finding.text)"
            case .doubtful, .unchecked: "CHECK THIS: \(finding.text)"
            case .sound: "Note: \(finding.text)"
            }
        }
        return ([summary] + lines).filter { !$0.isEmpty }.joined(separator: "\n")
    }
}

extension AppModel {
    /// Longest the assistant spends moving sliders before it answers.
    private static let trialTime = Duration.seconds(4)
    /// A model slower than this to build is not tried at other sizes.
    static let slowBuild = 1_200.0

    /// Measure a model as it is now, and try its sliders if the text is new.
    func check(_ work: inout TurnWork, of document: ModelDocument?) async -> ModelCheck {
        guard let document else { return .sound }
        await document.settled()
        if document.isEmpty { return .sound }
        if let failure = document.failure {
            return ModelCheck(verdict: .broken, text: "It does not build. \(failure)", plain: "The last change did not work, so you still see the version before it.")
        }
        let (engine, source, values) = (document.engine, document.source, document.overrideList)
        let now: Inspection
        do {
            now = try await engine.inspect(source: source, overrides: values, expected: work.expected(at: document.revision))
        } catch {
            return ModelCheck(verdict: .broken, text: "It could not be measured. \(message(for: error))", plain: "The shape could not be checked.")
        }
        var findings = now.findings.filter { $0.weight != .sound }
        if now.verdict != .broken, work.tried != document.files, (document.scene?.build.milliseconds ?? 0) < Self.slowBuild {
            work.tried = document.files
            findings += await trials(of: source, controls: document.parameters, values: values, against: now, on: engine)
        }
        guard let worst = findings.first else { return .sound }
        return ModelCheck(verdict: worst.weight, text: findings.map(\.text).joined(separator: "\n"), plain: worst.plain)
    }

    /// Move each control to its ends, one at a time, and collect what breaks. Every trial is its own call, so a
    /// change by the person goes in between.
    private func trials(
        of source: String, controls: [Parameter], values: [ParameterOverride], against now: Inspection, on engine: EngineHost
    ) async -> [Finding] {
        let clock = ContinuousClock()
        let end = clock.now + Self.trialTime
        var found: [Finding] = []
        for trial in controlTrials(controls: controls, overrides: values) {
            // Three are enough to act on; the rest usually share the cause.
            guard clock.now < end, found.count < 3, !Task.isCancelled else { break }
            do {
                let after = try await engine.inspect(source: source, overrides: values.filter { $0.name != trial.name } + [trial], expected: nil)
                if let finding = trialFinding(controls: controls, trial: trial, before: now, after: after) { found.append(finding) }
            } catch {
                found.append(Finding(
                    weight: .doubtful, text: "With \(trial.name) at \(trial.literal) it does not build. \(message(for: error))",
                    plain: "Some slider positions break the shape."
                ))
            }
        }
        return found
    }
}
