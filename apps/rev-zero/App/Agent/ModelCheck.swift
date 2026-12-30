import Foundation
import RevZeroCore

/// What the assistant has seen and promised during one request.
struct TurnWork {
    /// The revision of the model it last saw. A change prepared against an older one is refused.
    var base: UInt64
    /// What the scene calls the version of which it was shown everything. Empty as long as it has been shown none.
    var version = ""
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
    /// Whether its agent was stopped or paused, where the work goes on in a task of its own.
    var isPutDown: @MainActor () -> Bool = { false }
    /// Shows the person a picture as soon as a tool has taken it, in the step that goes on. A tool that does so shows the one
    /// in its result as well, which is not kept a second time.
    var see: @MainActor (TakenPicture) async -> Void = { _ in }
    /// What it changed beside others, the newest last, for the tool that takes it back. It outlives a turn, because “take
    /// that back” begins one.
    var own: [ModelDocument.OwnChange] = []
    /// Whether nobody else is at work, so that the newest change of all is the one that is meant.
    var isAlone = false
    /// The texts of the model as it knows them. `nil` until it was shown all that there is to show.
    var texts: [String: String]?
    /// The files that it was only told the names of, because they are long or show nothing.
    var unread: Set<String> = []
    private static let mostKept = 50

    /// Nothing it does lands from then on.
    var isStopped: Bool { Task.isCancelled || isPutDown() }

    /// What a change to something it was told of goes by.
    func seenVersion(of document: ModelDocument) -> String { version.isEmpty ? document.version : version }

    /// Whether it knows the model as it is now. Beside others it goes by each file and value instead.
    func hasSeenAll(of document: ModelDocument) -> Bool { seen != nil || editIsCurrent(base: base, current: document.revision) }

    /// It is shown the model as it is now, with its texts or without.
    mutating func saw(_ document: ModelDocument?, withText: Bool = true) {
        (base, version) = (document?.revision ?? 0, document?.version ?? "")
        texts = withText ? document?.files ?? [:] : nil
        unread = isBrief ? [] : withText ? document.map { $0.told(detail: .source).unread } ?? [] : Set(document?.files.keys.map { $0 } ?? [])
        if seen != nil { seen = document?.versions ?? [:] }
    }

    /// It is shown what is recorded. Anything that is on the screen otherwise was not shown to it, so it cannot change that.
    /// A report without the texts says nothing of a text that somebody has changed, so its view of the model stays as old as
    /// it is.
    mutating func saw(_ plain: ScenePlain?, of document: ModelDocument, whole isWhole: Bool) {
        let files = plain?.files ?? document.files
        guard isWhole || texts == files else { return }
        let hidden = plain.map(document.unrecorded) ?? []
        base = hidden.isEmpty ? document.revision : 0
        guard isWhole else { return }
        texts = files
        // Without room for the text of a model it goes by the names, values, places and finishes.
        unread = isBrief ? [] : document.told(detail: .source, of: plain).unread
        version = plain?.version ?? document.version
        if seen != nil { seen = document.versions.filter { !hidden.contains($0.key) } }
    }

    /// Its own change landed. When it had seen everything of the version before it and nobody else had changed anything, it
    /// has seen this one too. `inverse` takes it back.
    mutating func landed(_ answer: SceneAnswer?, on shown: String, of document: ModelDocument, undoneBy inverse: SceneChange? = nil) {
        guard case .landed(_, let next, let touched) = answer else { return }
        if touched.isEmpty, version == shown { version = next }
        if seen != nil, let inverse { own = own.suffix(Self.mostKept - 1) + [ModelDocument.OwnChange(of: document, at: next, undoneBy: inverse)] }
    }

    /// A size only holds for the values it was given for. The number of bodies outlives a slider, but not a change by
    /// another agent.
    func expected(at revision: UInt64) -> Expectation? {
        guard var expectation, seen == nil || expectedAt == revision else { return nil }
        if expectedAt != revision { expectation.size = [] }
        return expectation
    }

    /// Note a change it has just made, before anybody else can make one.
    mutating func wrote(_ document: ModelDocument, after revision: UInt64) {
        guard document.revision != revision else { return }
        changes += 1
        if base == revision {
            base = document.revision
            if texts != nil { texts = document.files }
        }
        guard seen != nil else { return }
        for (name, version) in document.versions where version == document.revision { seen?[name] = version }
    }

    /// The same where the change took a while, so others may have changed something meanwhile. Only when nobody has does the
    /// assistant know the model as it is now. `files` are those that it wrote.
    mutating func wrote(_ document: ModelDocument, after revision: UInt64, _ answer: SceneAnswer?, on shown: String, files: [String] = []) {
        guard case .landed(_, let next, let touched) = answer else { return }
        changes += 1
        guard document.version == next, !document.isHeld else { return }
        if base == revision, version == shown, touched.isEmpty {
            base = document.revision
            if texts != nil { texts = document.files }
        }
        for file in files { seen?[file] = document.versions[file] }
    }

    /// What it changed since then.
    func own(since began: TurnWork) -> [ModelDocument.OwnChange] {
        own.filter { change in !began.own.contains { $0.version == change.version } }
    }

    /// The newest of its own changes is taken back.
    mutating func tookBack(in document: ModelDocument) {
        guard let last = own.popLast() else { return }
        changes += 1
        // Nobody but itself has changed these since it did.
        for name in last.names { seen?[name] = document.versions[name] }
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
    /// Lines for the assistant, worst first. What a printer would have trouble with is only for a model made for one.
    func report(for design: DesignGoal) -> String {
        let lines = findings.map { finding in
            switch finding.weight {
            case .broken: "BROKEN: \(finding.text)"
            case .doubtful, .unchecked: "CHECK THIS: \(finding.text)"
            case .sound: "Note: \(finding.text)"
            }
        }
        let prints = design == .printing ? printing.map { "CHECK THIS: \($0)" } : []
        return ([summary] + lines + prints).filter { !$0.isEmpty }.joined(separator: "\n")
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
        await document.atRest()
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
