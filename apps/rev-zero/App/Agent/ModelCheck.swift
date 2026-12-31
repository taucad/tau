import Foundation
import RevZeroCore

/// What the assistant has seen and promised during one request.
struct TurnWork {
    /// The view of the scene that it works in. Empty until it has one: then it gets the one in front.
    var view = ""
    /// The revision of the model it last saw, as `ModelPage` counts them. A change prepared against an older one is refused.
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
    /// It has a variant of its own that is not started yet, so it only reads where it is.
    var isOnlyReading = false
    /// Whether nobody else is at work, so that the newest change of all is the one that is meant.
    var isAlone = false
    /// The texts of the model as it knows them. `nil` until it was shown all that there is to show.
    var texts: [String: String]?
    /// The files that it was only told the names of, because they are long or show nothing.
    var unread: Set<String> = []
    /// What it wrote last that does not build. The model does not have it.
    private(set) var draft: ModelDraft?
    /// Counts the drafts, so that each is looked at like a change: a turn never ends quietly on one.
    private(set) var drafts = 0
    private static let mostKept = 50

    mutating func keep(_ draft: ModelDraft) { (self.draft, drafts) = (draft, drafts + 1) }

    /// In another turn. What comes back tells it of the draft, or is `nil` when the draft is of no use any more.
    mutating func goesOn(from draft: ModelDraft, over now: ModelPage.Reading) -> String? {
        guard draft.over(now) != nil else { return nil }
        self.draft = draft
        return "The last change you wrote is not in the model. \(draft.why) It is kept as your draft, and edit_model goes on from it. Leave it if this request is about something else."
    }

    /// What it had read when the app was closed. It is `nil` once that was compared with the model, or when there is nothing.
    private(set) var kept: Known?

    /// What there is to keep of what it knows, for when the app is closed and it goes on.
    func known(in now: ModelPage.Reading) -> Known? {
        if let kept { return kept }
        guard let seen, now.view == view else { return nil }
        // Of what somebody has changed since then nobody knows any more what it had read.
        let names = seen.filter { now.versions[$0.key] == $0.value }.keys.sorted()
        return Known(view: view, things: names.map { .init(name: $0, stamp: now.stamp(of: $0)) }, unread: unread, draft: draft)
    }

    /// It goes on after the app was closed.
    mutating func wakes(knowing kept: Known?) { self.kept = kept }

    /// Before the first thing that it does then. What is as it had read it, it has read.
    mutating func recalls(_ now: ModelPage.Reading) {
        guard let kept else { return }
        self.kept = nil
        guard seen != nil, kept.view == now.view else { return }
        (seen, unread, draft) = ([:], kept.unread, kept.draft)
        for thing in kept.things { seen?[thing.name] = landingSeenAgain(kept: thing.stamp, stamp: now.stamp(of: thing.name), now: now.versions[thing.name]) }
    }

    /// Something it wrote is in the model, so what was not is of no use any more.
    mutating func dropDraft() { draft = nil }

    /// Nothing it does lands from then on.
    var isStopped: Bool { Task.isCancelled || isPutDown() }

    /// What a change to something it was told of goes by.
    func seenVersion(of now: ModelPage.Reading) -> String { version.isEmpty ? now.version : version }

    /// Whether it knows the model as it is now. Beside others it goes by each file and value instead.
    func hasSeenAll(of now: ModelPage.Reading) -> Bool { seen != nil || editIsCurrent(base: base, current: now.revision) }

    /// It is shown the model as it is now, with its texts or without.
    mutating func saw(_ now: ModelPage.Reading?, withText: Bool = true) {
        (base, version) = (now?.revision ?? 0, now?.version ?? "")
        view = now?.view ?? ""
        texts = withText ? now?.files ?? [:] : nil
        unread = isBrief ? [] : withText ? now?.told(detail: .source).unread ?? [] : Set(now?.files.keys.map { $0 } ?? [])
        if seen != nil { seen = now?.versions ?? [:] }
    }

    /// The same for a report. One without the texts says nothing of a text that somebody has changed, so its view of the
    /// model stays as old as it is.
    mutating func read(_ now: ModelPage.Reading, whole isWhole: Bool) {
        guard isWhole || texts == now.files else { return }
        base = now.revision
        guard isWhole else { return }
        texts = now.files
        // Without room for the text of a model it goes by the names, values, places and finishes.
        unread = isBrief ? [] : now.told(detail: .source).unread
        version = now.version
        if seen != nil { seen = now.versions }
    }

    /// It goes on in another view, of which it has seen nothing.
    mutating func moves(to view: String) {
        guard view != self.view else { return }
        (self.view, base, version, texts, expectation) = (view, 0, "", nil, nil)
        if seen != nil { seen = [:] }
    }

    /// It goes on in an idea that was just started from the version it knows, so all that it knows still holds.
    mutating func goesOn(in now: ModelPage.Reading) {
        guard !version.isEmpty else { return moves(to: now.view) }
        let (unread, expectation) = (unread, expectation)
        saw(now, withText: texts != nil)
        (self.unread, self.expectation) = (unread, expectation)
    }

    /// Its own change landed on the version `shown`. When it had seen everything of that and nobody else had changed
    /// anything, it has seen this one too. `inverse` takes it back.
    mutating func landed(_ answer: SceneAnswer?, _ change: SceneChange, on shown: String, of page: ModelPage, undoneBy inverse: SceneChange? = nil) {
        guard case .landed(_, let next, let touched) = answer else { return }
        changes += 1
        let landing = page.revision(of: next)
        if touched.isEmpty {
            if version == shown { version = next }
            if let landing, base == page.revision(of: shown) { base = landing }
        }
        for file in change.files where texts != nil { texts?[file.path] = file.bytes.flatMap { String(data: $0, encoding: .utf8) } }
        guard seen != nil else { return }
        // What somebody has changed again since then it has not seen.
        for (name, last) in page.now.versions where last == landing { seen?[name] = last }
        if let inverse { own = own.suffix(Self.mostKept - 1) + [ModelDocument.OwnChange(on: page, at: next, undoneBy: inverse)] }
    }

    /// A size only holds for the values it was given for. The number of bodies outlives a slider, but not a change by
    /// another agent.
    func expected(at revision: UInt64) -> Expectation? {
        guard var expectation, seen == nil || expectedAt == revision else { return nil }
        if expectedAt != revision { expectation.size = [] }
        return expectation
    }

    /// What it changed since then.
    func own(since began: TurnWork) -> [ModelDocument.OwnChange] {
        own.filter { change in !began.own.contains { $0.version == change.version } }
    }
}

/// What an agent knows of the model in its view, for as long as the app is closed: stamps, because landings are counted
/// anew each time a project is opened.
nonisolated struct Known: Codable, Sendable {
    let view: String
    let things: [Recollection.Change]
    let unread: Set<String>
    let draft: ModelDraft?

    /// The same in an idea that was started from that view.
    func moved(to view: String) -> Known { Known(view: view, things: things, unread: unread, draft: draft) }
}

/// Text of a model that does not build. It is kept beside the model and never in it, so that whoever wrote it can go on from
/// it, and the person has a model that works meanwhile.
nonisolated struct ModelDraft: Codable, Sendable {
    private let project: UUID
    private let view: String
    /// The files it has otherwise, `nil` for one it takes away, and what they were when it was written.
    private let files: [String: String?], was: [String: String?]
    private let start: String
    let why: String

    @MainActor init(_ change: SceneChange, over now: ModelPage.Reading, why: String) {
        files = Dictionary(uniqueKeysWithValues: change.files.map { ($0.path, $0.bytes.flatMap { String(data: $0, encoding: .utf8) }) })
        was = Dictionary(uniqueKeysWithValues: change.files.map { ($0.path, now.files[$0.path]) })
        (project, view, start, self.why) = (now.project.id, now.view, change.start ?? now.project.start, why)
    }

    /// The model with the draft in it. `nil` when somebody has changed one of its files since: then the draft is of no use.
    @MainActor func over(_ now: ModelPage.Reading) -> ModelPage.Reading? {
        guard now.project.id == project, now.view == view, was.allSatisfy({ now.files[$0.key] == $0.value }) else { return nil }
        var all = now.files
        for (path, text) in files { all[path] = text }
        return now.with(all, startingIn: start)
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
        return ([summary] + lines + making.map { "CHECK THIS: \($0)" }).filter { !$0.isEmpty }.joined(separator: "\n")
    }
}

extension AppModel {
    /// Longest the assistant spends moving sliders before it answers.
    private static let trialTime = Duration.seconds(4)
    /// A model slower than this to build is not tried at other sizes.
    static let slowBuild = 1_200.0

    /// Measure a model as it is recorded now, and try its sliders if the text is new.
    func check(_ work: inout TurnWork, of document: ModelDocument?) async -> ModelCheck {
        guard let document, let page = await page(for: &work, of: document) else { return .sound }
        let now = await page.built()
        if work.drafts > 0, let draft = work.draft, draft.over(now) != nil {
            return ModelCheck(
                verdict: .doubtful, text: "Your last change is not in the model. \(draft.why)\nCorrect it with edit_model, which goes on from your draft, or tell the person that it was not made.",
                plain: "The last change did not work, so you still see the version before it."
            )
        }
        if now.isEmpty { return .sound }
        if let failure = now.failure {
            return ModelCheck(verdict: .broken, text: "It does not build. \(failure)", plain: "The last change did not work, so you still see the version before it.")
        }
        let measured: Inspection
        // What takes long is done once, for the text that the work ends with.
        let (ways, isNew) = (ways(in: now.project), work.tried != now.files)
        let isJudged = now.isJudged(for: ways)
        let joined = isNew && needsJoinedCheck(isJudged: isJudged, parts: now.partCount, isLast: true)
        do {
            measured = try await page.measure(now, expected: work.expected(at: now.revision), for: ways, joined: joined)
        } catch {
            return ModelCheck(verdict: .broken, text: "It could not be measured. \(message(for: error))", plain: "The shape could not be checked.")
        }
        var findings = measured.findings.filter { $0.weight != .sound }
        if joined, !needsJoinedCheck(isJudged: isJudged, parts: now.partCount, isLast: false) {
            // No report of a change had these.
            findings += measured.making.map { Finding(weight: .doubtful, text: $0, plain: "Some of it is hard to make.") }
        }
        if measured.verdict != .broken, isNew, (now.build?.milliseconds ?? 0) < Self.slowBuild {
            work.tried = now.files
            findings += await trials(of: now, on: page, against: measured)
        }
        // Whatever landed meanwhile is known to whoever asked, before the result is.
        await document.answered()
        guard let worst = findings.first else { return .sound }
        return ModelCheck(verdict: worst.weight, text: findings.map(\.text).joined(separator: "\n"), plain: worst.plain)
    }

    /// Move each control to its ends, one at a time, and collect what breaks. Every trial is its own call, so what the
    /// person changes is built in between.
    private func trials(of now: ModelPage.Reading, on page: ModelPage, against measured: Inspection) async -> [Finding] {
        let clock = ContinuousClock()
        let end = clock.now + Self.trialTime
        var found: [Finding] = []
        let names = Set(now.parameters.map(\.name))
        for trial in controlTrials(controls: now.parameters, overrides: now.project.overrideList.filter { names.contains($0.name) }) {
            // Three are enough to act on; the rest usually share the cause.
            guard clock.now < end, found.count < 3, !Task.isCancelled else { break }
            do {
                let after = try await page.measure(now, with: [trial])
                if let finding = trialFinding(controls: now.parameters, trial: trial, before: measured, after: after) { found.append(finding) }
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
