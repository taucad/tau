import Foundation
import Observation
import RevZeroCore

/// One request at a time in one project, from what the person said to a finished change.
///
/// Each project at work has a session of its own, so several go on at once. The one on the screen is `AppModel.agent`.
///
/// Earlier turns are replayed as plain words and the model's current text is sent fresh with each request.
/// Nothing stale can be edited, and a long conversation stays cheap.
@Observable
final class AgentSession {
    /// The project it works on, whether the person sees it or not. `nil` before there is one, and once its work off the
    /// screen is over. Everything here reads the project through this, never through what is on the screen.
    private(set) var document: ModelDocument?
    /// Which project that is, or was last.
    private(set) var project: UUID?
    /// The view of its scene that the assistant works in: the one that its request was made in, until it goes to another
    /// itself. The person can look at any other meanwhile.
    var view: String?
    /// On its way to be put away, once nothing has come for a moment.
    @ObservationIgnored var resting: Task<Void, Never>?
    /// Being saved for the last time.
    @ObservationIgnored var closing: Task<Void, Never>?
    /// Whether anybody works for it, or will again without the person.
    var isAtWork: Bool { isWorking || team?.goesOn == true }
    /// Whether anybody works in this view of the scene.
    func isAtWork(in view: String) -> Bool { !workers(in: view).isEmpty }
    /// Who does, as the person knows them.
    func workers(in view: String) -> [String] {
        let others = team?.workers(in: view) ?? []
        return isWorking && view == self.view && !others.contains(SceneAuthor.assistant) ? [SceneAuthor.assistant] + others : others
    }
    /// The model that the assistant works on.
    var page: ModelPage? { self.document?.openPage(in: view) }
    /// The tools and the guide for circuits come with the first file that has one, and go with the last.
    private func hasCircuit(in view: String?) -> Bool {
        let model: (any ModelInWords)? = self.document?.openPage(in: view)?.now ?? self.document
        return model?.hasCircuit == true
    }

    private(set) var isWorking = false
    /// When the request under way was asked for.
    private var askedAt: Date?
    /// When what is done now began. How long the whole request took is said when it is over.
    var began: Date? { log?.since ?? askedAt }
    /// What it is doing, in a few words. Screens show it through `activity`.
    private(set) var progress = "" {
        didSet { if progress != oldValue { away.say(progress) } }
    }
    /// What was done for the request under way.
    private(set) var log: WorkLog?
    /// The reply as it arrives, and the last one until it is dismissed.
    private(set) var reply = ""
    /// The same as the conversation shows it.
    @ObservationIgnored let pen = Pen()
    private(set) var problem: String? { didSet { (isPutAway, isFolded) = (false, false) } }
    /// What is known of `problem`, where an answer did not come or was not right. It is kept with the project, and never
    /// stands in the conversation.
    private(set) var failure: AnswerFailure?
    /// The person put `problem` away over the model. The conversation keeps it, with what can be done about it.
    private(set) var isPutAway = false
    /// Its card left the place over the bar and stands in the conversation, where it can still be acted on.
    private(set) var isFolded = false
    /// `problem` is only the offer to go on with what the app left in the middle.
    private var isOffer: Bool { problem != nil && problem == team?.offer }
    /// True when `problem` is that nobody is signed in.
    private(set) var needsSignIn = false
    /// True when `problem` is that the account has too little credit.
    private(set) var needsCredit = false
    /// True when `problem` is the question whether requests may go to an outside AI.
    private(set) var needsPermission = false
    /// The companies that question names.
    private(set) var recipients: [String] = []
    /// True when `problem` is that the request ended while the person was in another app.
    private(set) var canGoOn = false
    /// There is a request that did not come to its end, whatever kept it from that.
    private(set) var canResume = false
    /// Work stands still until the person lets it go on, or writes something else.
    var waitsToGoOn: Bool { canResume && !isWorking && !isPaused }
    /// How the device would make what this request asks for. `either` when it is no new model, or is not clear.
    private(set) var making = Making.either

    /// Sent while the assistant works, in order. `followStep` in the core says when they go in.
    private(set) var waiting: [FollowUp] = []
    /// Why something sent while the assistant works was not taken.
    private(set) var objection: String?
    /// What the bar holds.
    var draft = Draft()
    /// Counts what came back into `draft`, for the bar to open.
    private(set) var returns = 0

    /// A model on this device to offer for one request, when Tau could not answer it. It never takes over by itself.
    private(set) var standIn: String?

    private struct Request {
        var words: String
        var pictures: [Attachment]
        /// The question it answers with a tap.
        var answers: ChatEntry.ID?
        /// The title of the choice, when it is one.
        var tapped: String?
        /// Its number on the project's one count of what the person says.
        var number: UInt64?
        /// Whether the conversation has it already.
        var isSaid = false
        /// Whether the person wants the assistant for it, and not a quick change.
        var isForAssistant = false
        /// The model on this device the person wants for this request alone.
        var standIn: String?
        /// Whether some of it may be done already.
        var isResumed = false
        /// What the project's agents are to do, when it is not to begin something new.
        var team = TeamPart.new

        /// Asked again, it has all that was said during it.
        mutating func take(in messages: [FollowUp]) {
            words = ([words] + messages.map { ChatEntry.told($0.words, number: $0.number) }).filter { !$0.isEmpty }.joined(separator: "\n\n")
            pictures = Array((pictures + messages.flatMap(\.pictures)).prefix(Attachment.limit))
        }
    }

    private enum TeamPart {
        /// The words are new.
        case new
        /// They stand still, and the person says to go on.
        case held
        /// They have gone on by themselves: an agent reported to the coordinator.
        case woken
    }

    /// What the assistant asks the person at the end of this request.
    @ObservationIgnored private var asking: Asking?

    /// The agents of the open project. The assistant that talks with the person is one of them.
    private(set) var team: Team?
    /// Whether the person paused the project. Nothing begins here then.
    var isPaused: Bool { self.document?.about.isPaused == true }

    /// Values changed on the device, without the assistant.
    private struct Quick {
        var project: UUID
        /// The change itself. Anything done to the model after it has a later one.
        var revision: UInt64
        /// What the scene calls it, so that a press for it never takes back anything else.
        var version: String
        var values: [Adjustment]
        var request: Request
    }
    private var quick: Quick?

    /// Whether the last request was answered by a quick change that is still the newest one.
    var canTakeBack: Bool {
        guard let quick, let document = self.document, document.id == quick.project else { return false }
        return editIsCurrent(base: quick.revision, current: document.revision)
    }

    /// A command done or a question answered on the device, without the assistant.
    private struct Obeyed {
        var request: Request
        /// The change it took back or made again, to be reversed when the words were read wrongly.
        var step: (command: Command, project: UUID, revision: UInt64, version: String)?
    }
    private var obeyed: Obeyed?
    /// What it wrote last that does not build, for the next turn to go on from.
    private var unbuilt: ModelDraft?

    /// An example that already is what was asked for, and the request it was found for.
    private var offer: (example: Example, request: UInt64)?
    /// Counts the requests.
    private var count: UInt64 = 0

    /// The example to show beside the work, while the work goes on.
    var example: Example? {
        offer.flatMap { offerStands(offeredFor: $0.request, current: count, isWorking: isWorking) ? $0.example : nil }
    }

    /// Whether the assistant can still have the last request, which the app answered by itself.
    var canAskInstead: Bool { canTakeBack || obeyed != nil }

    /// What a request may wait for the readings on the device, all together. After that the assistant gets it.
    private static let patience = Duration.milliseconds(1_500)

    /// Whether the model has answered anything to this request. From then on another one cannot take over unseen.
    @ObservationIgnored private var hasAnswer = false
    /// What the person was not told yet of the request under way.
    @ObservationIgnored var lastWords = LastWords()
    /// Whether the system ended the request while the app was away.
    @ObservationIgnored private var wasCutShort = false
    /// Whether the person paused the project during the request, which the assistant has alone.
    @ObservationIgnored private var wasHeld = false
    private var away: AwayWork { app.away }
    /// What to ask again with `alternative` or `standIn`, after it was cut short, or once there is credit or permission.
    @ObservationIgnored private var unanswered: Request? { didSet { canResume = unanswered != nil } }
    @ObservationIgnored private var task: Task<Void, Never>?
    /// What went in during this request.
    @ObservationIgnored private var heard: [FollowUp] = []
    /// What the conversation gets once there is a project to have one.
    @ObservationIgnored private var unsaid: [ChatEntry] = []
    /// How many messages were counted before there is a project to count them.
    @ObservationIgnored private var early: UInt64 = 0
    /// Numbers that a message had before it came into a project that was there already, and those it has now.
    @ObservationIgnored private var renumbered: [UInt64: UInt64] = [:]
    /// The model that gave the last answer to the assistant alone, which the person can change in the middle of its work.
    @ObservationIgnored private var speaker: String?
    /// For messages that are passed on.
    @ObservationIgnored var sent = SentPictures()
    /// How far the app is with a project for a request that began without one.
    @ObservationIgnored private var placing = Placing.idle
    @ObservationIgnored private var naming: Task<Void, Never>?
    /// The person's choice of a model when this request began.
    @ObservationIgnored private var chosen: String?
    /// The project is about to be left, so nothing that waits may begin.
    @ObservationIgnored private var isLeaving = false
    /// The answer that is being given to the assistant's own question, and the model that gives it.
    @ObservationIgnored private var answering: (task: Task<Reply, any Error>, model: String)?
    /// Whether the person broke that answer off to have a message read.
    @ObservationIgnored private var isBrokenOff = false
    @ObservationIgnored unowned let app: AppModel

    init(app: AppModel) { self.app = app }

    /// While the assistant works this waits for the first moment that does not interrupt it. Returns false when it was
    /// not taken, and `objection` says why.
    @discardableResult
    func send(_ words: String, pictures: [Attachment] = [], answering question: ChatEntry.ID? = nil, tapped: String? = nil) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !pictures.isEmpty else { return false }
        var message = FollowUp(words: words.isEmpty ? "Use this picture." : words, pictures: pictures, answers: question, tapped: tapped)
        objection = nil
        guard !isPaused else {
            objection = "This project is on hold. Tap Go on first."
            return false
        }
        guard isWorking else {
            // The device would read an answer without its question as a command of its own.
            start(Request(words: message.words, pictures: message.pictures, answers: question, tapped: tapped, isForAssistant: question != nil))
            return true
        }
        if let refusal = refusalOfRequest(words: message.words) {
            objection = refusalWords(refusal: refusal)
            return false
        }
        if follow(.sent) == .wait {
            message.aside = whereItIsSaid(to: view)
            message.number = nextNumber()
            waiting.append(message)
        }
        handOver()
        return true
    }

    /// For an agent that works in one view of the scene while the person writes to it in front of another.
    func whereItIsSaid(to view: String?) -> String? {
        guard let document = self.document, let view, view != document.view else { return nil }
        return "They look at “\(document.idea ?? "Main")” while they write this, and you work in “\(document.openPage(in: view)?.now.idea ?? "Main")”."
    }

    func dismissObjection() { objection = nil }

    // MARK: - Its own questions

    /// The assistant ends its turn with this question. `nil` takes it back.
    func ask(_ question: Asking?) { asking = question }

    /// The person takes one of the answers the assistant offers, or another one later.
    func answer(_ id: ChatEntry.ID, with choice: String) {
        guard let entry = self.document?.project.chat.first(where: { $0.id == id }), let question = entry.question, question.answer != choice else { return }
        switch self.document?.settle(id, .personAnswered, answer: choice) {
        case .deliver: send(choice, answering: id, tapped: choice)
        case .correct: send("I decided otherwise. \(entry.text) \(choice)", tapped: choice)
        default: break
        }
    }

    /// Put the question into the conversation, where it is answered, and into the note over the bar.
    private func sayQuestion(by model: String?, staysHere: Bool? = nil, work: WorkLog? = nil) -> Bool {
        guard let asking, let document = self.document else { return false }
        self.asking = nil
        // It asks something else now.
        if let open = document.openQuestion { document.settle(open.id, .dropped) }
        document.say(asking.entry(from: 0, by: model, staysHere: staysHere, work: work), in: view)
        return true
    }

    // MARK: - What waits

    /// Those that wait here, and not with the project's agents.
    private var kept: [FollowUp] { waiting.filter { !$0.isHanded } }

    private func follow(_ event: FollowEvent) -> FollowEffect {
        followStep(state: FollowState(isWorking: isWorking, waiting: UInt32(kept.count)), event: event).effect
    }

    /// The person wants to change it before it goes in.
    func takeBack(_ id: FollowUp.ID) {
        guard let message = kept.first(where: { $0.id == id }) else { return }
        waiting.removeAll { $0.id == id }
        draft.take(back: message)
        returns += 1
    }

    /// Whose choice of a model counts: this session's project, also while another one is on screen.
    /// The defaults as they were when the request under way began, where it began without a project. The one that it makes gets them,
    /// whatever the person picks for others meanwhile.
    @ObservationIgnored private var begun: ProjectSeed?
    /// What a project that is made here now begins with.
    var seed: ProjectSeed { isWorking ? begun ?? .now : .now }
    /// The defaults were changed for this request.
    func beginWithDefaults() { begun = self.document == nil ? .now : nil }
    /// The project that says how the work goes: the open one, or the one that this request is going to make.
    var own: Project? { self.document?.about ?? (isWorking ? begun.map { Project(name: "", with: $0) } : nil) }

    /// Whether the person can have it read at once. The project's agents would all have to stop for a message that may not
    /// go to them, and that is for the stop button.
    func canHurry(_ message: FollowUp) -> Bool { message.isHanded || team?.isAttending != true }

    /// The person does not want it to wait. An answer that is being given is broken off and asked for again with the message.
    /// Tools that run are left to finish, so no change is half made, and the message goes in right after them.
    func hurry(_ id: FollowUp.ID) {
        guard let place = waiting.firstIndex(where: { $0.id == id }), canHurry(waiting[place]) else { return }
        guard !waiting[place].isHanded else {
            team?.cutIn()
            return
        }
        switch follow(.hurried(canJoin: answering.map { canJoin($0.model) } ?? true)) {
        case .cutIn:
            isBrokenOff = answering != nil
            answering?.task.cancel()
        case .takeOver:
            waiting.insert(waiting.remove(at: place), at: 0)
            stop()
        case .none, .begin, .wait, .join, .next, .giveBack, .keep: break
        }
    }

    /// Whether what waits may go to the model that is at work. Not when the person has picked another one since, which
    /// can be one on this device so that nothing leaves it.
    private func canJoin(_ model: String) -> Bool {
        mayJoin(
            isOnDevice: ModelCatalog.isOnDevice(model), isSameChoice: app.models.choice(app.content.pack, in: own) == chosen,
            canSee: app.models.canSee(model), hasPictures: !kept.allSatisfy(\.pictures.isEmpty)
        )
    }

    /// The assistant is about to be asked, so this is the moment for what waits.
    private func join(_ model: String) -> [JSONValue] {
        guard follow(.asking(canJoin: canJoin(model))) == .join else { return [] }
        let joining = kept
        waiting.removeAll { !$0.isHanded }
        hear(joining)
        return joining.flatMap(\.blocks)
    }

    /// These are part of the request now.
    private func hear(_ messages: [FollowUp]) {
        heard += messages
        for message in messages {
            let entry = ChatEntry(message.words, with: message.pictures, answers: message.answers, number: message.number, tapped: message.tapped)
            sent.keep(message.pictures, of: entry.id)
            unsaid.append(entry)
        }
        sayUnsaid()
    }

    /// The number of what the person says now. A project counts for itself, and before there is one this does.
    private func nextNumber() -> UInt64 {
        guard let document = self.document else {
            early += 1
            return early
        }
        countEarly(in: document)
        return document.nextNumber()
    }

    /// What was counted before there was a project goes on in its count. In one that has messages already it comes after those.
    private func countEarly(in document: ModelDocument) {
        guard early > 0 else { return }
        let before = document.project.said ?? 0
        document.note { $0.said = before + early }
        early = 0
        guard before > 0 else { return }
        func moved(_ number: UInt64?) -> UInt64? {
            guard let number else { return nil }
            renumbered[number] = number + before
            return number + before
        }
        for place in unsaid.indices { unsaid[place].number = moved(unsaid[place].number) }
        for place in waiting.indices { waiting[place].number = moved(waiting[place].number) }
    }

    /// The number of the message of the person's that holds these words of theirs, which an agent names and quotes.
    func said(_ quote: String, in number: UInt64?) -> UInt64? {
        let written = (self.document?.project.chat ?? []) + unsaid + (team?.threads ?? []).flatMap(\.chat)
        let all = written.filter(\.isPersons).compactMap { entry in entry.number.map { PersonSaid(number: $0, words: entry.inTheirWords) } }
        return saidQuoted(written: all, number: number.map { renumbered[$0] ?? $0 }, quote: quote)
    }

    private func sayUnsaid() {
        guard let document = self.document else { return }
        countEarly(in: document)
        for entry in unsaid {
            // Whatever they write after a question is their answer to it.
            if entry.role == .person, entry.answers == nil, let open = document.openQuestion { document.settle(open.id, .personAnswered, answer: entry.text) }
            document.say(entry)
            savePictures(of: entry, in: document.id)
        }
        unsaid = []
    }

    /// The conversation shows them from these files once the app was closed.
    func savePictures(of entry: ChatEntry, in project: UUID) {
        let pictures = sent[entry.id]
        guard !pictures.isEmpty else { return }
        Task { await app.store.keep(sent: pictures, of: project) }
    }

    /// The project's agents have a rule of their own for words that arrive while the coordinator is busy: it reads them
    /// when it is next asked, and does not end before that.
    private func handOver() {
        guard let team, team.isAttending, let model = team.member(0)?.pick.model, canJoin(model) else { return }
        for place in waiting.indices where !waiting[place].isHanded {
            waiting[place].isHanded = true
            team.hear(waiting[place].blocks)
        }
    }

    /// The coordinator reads what it was handed. An answer it had finished stays in the conversation.
    private func handedAreRead(after isAnswered: Bool) {
        let read = waiting.filter(\.isHanded)
        guard !read.isEmpty else { return }
        if isAnswered {
            if !reply.isEmpty { self.document?.say(ChatEntry(id: pen.close(as: reply), role: .assistant, text: reply, author: team?.member(0)?.speaker ?? team?.member(0)?.pick.model), in: view) }
            clearReply()
        }
        waiting.removeAll(where: \.isHanded)
        hear(read)
    }

    /// The request is over. What still waits begins now, or goes back to the person.
    private func settle(_ end: RequestEnd) {
        switch follow(.ended(how: end)) {
        case .next:
            guard let next = kept.first else { return }
            waiting.removeAll { $0.id == next.id }
            isWorking = false
            start(Request(words: next.words, pictures: next.pictures, answers: next.answers, tapped: next.tapped, number: next.number, isForAssistant: next.answers != nil))
        case .giveBack:
            for message in kept.reversed() { draft.take(back: message) }
            waiting = []
            returns += 1
        case .keep:
            hear(kept)
            waiting = []
        case .none, .begin, .wait, .join, .cutIn, .takeOver: break
        }
    }

    /// Ask again on this device, this once. Auto stays chosen.
    func askHere() {
        guard let standIn, var request = unanswered, !isWorking else { return }
        request.standIn = standIn
        if request.isSaid { self.document?.keepRequestHere() }
        start(request)
    }

    /// Take the quick change back.
    func takeBack() async {
        guard canTakeBack, !isWorking, let version = quick?.version else { return }
        quick = nil
        dismiss()
        await document?.undo(at: version)
    }

    /// It was read wrongly: take it back, and let the assistant have the same words.
    func askInstead() {
        guard canAskInstead, !isWorking, var request = obeyed?.request ?? quick?.request else { return }
        let document = self.document
        let version = obeyed?.step?.version ?? quick?.version
        // A quick change is always undone at its own version.
        let back = obeyed == nil ? Command.undo : obeyed?.step.flatMap { step in
            wayBack(command: step.command, isCurrent: document?.id == step.project && editIsCurrent(base: step.revision, current: document?.revision ?? 0))
        }
        quick = nil
        dismiss()
        (request.isSaid, request.isForAssistant) = (true, true)
        Task {
            // The assistant starts from the model as it was before.
            if back == .redo { await document?.redo(at: version) } else if back != nil { await document?.undo(at: version) }
            start(request)
        }
    }

    /// Change the values a request asks for, when it asks for nothing else. Returns whether it is dealt with.
    private func change(_ request: Request, within patience: Duration) async -> Bool {
        let last = canTakeBack ? quick?.values ?? [] : []
        quick = nil
        guard !request.isForAssistant, request.pictures.isEmpty, let document = self.document, !document.isEmpty else { return false }
        await document.caughtUp()
        let base = document.revision
        let values = await QuickChange.reading(of: request.words, in: document, last: last, within: patience)
        // Stopped, or the project was closed: there is nothing left to answer.
        guard !Task.isCancelled, self.document === document else { return true }
        // An Undo that was pressed meanwhile has changed the values that the words were read against.
        await document.caughtUp()
        guard !Task.isCancelled, self.document === document else { return true }
        var step = quickStep(phase: .reading, event: .read(understood: values != nil, base: base, current: document.revision))
        guard step.effect == .change, let values else { return false }
        progress = "Adjusting sizes"
        _ = document.set(Dictionary(values.map { ($0.parameter, $0.literal) }) { first, _ in first })
        step = quickStep(phase: step.next, event: .changed(revision: document.revision))
        let revision = document.revision
        await document.settled()
        let version = document.version
        guard self.document === document else { return true }
        step = quickStep(phase: step.next, event: .built(succeeded: document.failure == nil, current: document.revision))
        switch step.effect {
        case .answer:
            quick = Quick(project: document.id, revision: revision, version: version, values: values, request: request)
            reply = values.sentence
            return true
        case .takeBackAndHand:
            await document.undo(at: version)
            return Task.isCancelled
        default: return Task.isCancelled
        }
    }

    /// Do what a request commands, or answer it from the model. Returns whether it is dealt with.
    private func obey(_ request: Request, within patience: Duration) async -> Bool {
        // Many of these are about the screen, so they are for the project on it.
        guard !request.isForAssistant, request.pictures.isEmpty, app.agent === self else { return false }
        let document = self.document
        // What was just changed is in the version that “undo” is about.
        await document?.caughtUp()
        let (base, version) = (document?.revision ?? 0, document?.version)
        let command = await QuickCommand.reading(of: request.words, in: app, within: patience)
        guard !Task.isCancelled, self.document === document else { return true }
        // Something else was changed meanwhile, and “undo” would take that back.
        guard app.agent === self, let command, editIsCurrent(base: base, current: document?.revision ?? 0) else { return false }
        guard let said = await app.obey(command, at: version) else { return Task.isCancelled }
        reply = said
        obeyed = Obeyed(request: request)
        if let document, changesModel(command: command.command) {
            obeyed?.step = (command.command, document.id, document.revision, document.version)
        }
        return true
    }

    /// Look for an example beside the assistant's work, which does not wait for it.
    private func findExample(for words: String) {
        let request = count
        Task {
            guard let example = await ExampleOffer.example(for: words, measurements: app.measurements) else { return }
            if offerStands(offeredFor: request, current: count, isWorking: isWorking) { offer = (example, request) }
        }
    }

    /// Open a copy of the example that was offered, in place of the assistant's work.
    func openExample() {
        guard let example else { return }
        offer = nil
        Task { do { try await app.open(example, inPlaceOfWork: true) } catch { app.problem = message(for: error) } }
    }

    /// Nothing has gone out yet. What was asked goes now; a conversation is started by its own button.
    func allow() {
        guard needsPermission, !isWorking else { return }
        app.models.allowed.formUnion(recipients)
        if let unanswered { start(unanswered) } else { dismiss() }
    }

    /// The question names every company that a request can go to now, so that a yes is asked for once.
    private func ask(for company: String) {
        recipients = companiesToAsk(wanted: company, listed: app.models.recipients, talks: app.conversation.isAvailable)
        needsPermission = true
    }

    /// Before a spoken conversation, which has no request to wait with.
    func askPermission(for company: String) {
        guard !isWorking else { return }
        dismiss()
        problem = consentQuestion()
        ask(for: company)
    }

    /// What is in the way, and what can be done about it. The core says which buttons that makes (`remedy`).
    var trouble: Trouble? {
        guard !isWorking, !isPaused, let cause = troubleCause(
            needsSignIn: needsSignIn, needsCredit: needsCredit, hasProblem: problem != nil, wasLeftOpen: isOffer, waits: canResume
        ) else { return nil }
        let isCleared = cause == .signedOut && app.account.isSignedIn || cause == .noCredit && app.credit.topUp == .enough
        return Trouble(cause: cause, waits: canResume, isShared: team?.isPaused == true, isCleared: isCleared, isComing: needsCredit && app.credit.topUp == .coming, hasOther: failure?.hasOther == true)
    }

    /// Go on with a request that did not come to its end. It can cost credit, so only the person's tap does this.
    func goOn() {
        guard var request = unanswered, !isWorking else { return }
        // Not a quick change: that could be made twice.
        (request.isForAssistant, request.isResumed) = (true, true)
        start(request)
    }

    /// The project that was opened, with the agents it had. Some of them may have been at work when it was closed.
    func meet(_ document: ModelDocument) async {
        let record = await app.store.team(of: document.id)
        guard self.document === document, team?.project != document.id else { return }
        let team = Team(document, record, app: app, session: self)
        team.onProgress = { [weak self] in self?.progress = $0 }
        team.onText = { [weak self] text in if let text { self?.write(text) } else { self?.beginReply() } }
        team.onWake = { [weak self, weak team] in
            guard let self else { return }
            Task { [weak self] in
                await self?.finished()
                // The project was left meanwhile. Its agents go on when the person is back and says so.
                guard let self, let team, self.team === team, !isLeaving else { return }
                start(Request(words: "", pictures: [], isSaid: true, isForAssistant: true, team: .woken))
            }
        }
        team.onHold = { [weak self] cause in
            guard let self else { return }
            Task { [weak self] in
                await self?.finished()
                // It may go on by now, or have been said already.
                guard let self, let team = self.team, team.isPaused, !isWorking, !canGoOn else { return }
                clear()
                if isPaused { return keepForLater() }
                tellOfHold(cause)
                hold()
            }
        }
        team.onFree = { [weak self] in
            // The card was about what held them.
            guard let self, !isWorking, unanswered?.team == .held else { return }
            clear()
        }
        team.onUnattended = { [weak self, weak team] in
            guard let self else { return }
            Task { [weak self] in
                await self?.finished()
                guard let self, let team, self.team === team, !isLeaving, team.isMoving, team.isAtWork(0) else { return }
                start(Request(words: "", pictures: [], isSaid: true, isForAssistant: true, team: .held))
            }
        }
        team.onFail = { [weak self, weak team] failure in
            guard let self else { return }
            Task { [weak self] in
                await self?.finished()
                guard let self, let team, self.team === team, !isWorking, problem == nil, team.member(0)?.trouble == failure else { return }
                show(failure)
                unanswered = Request(words: "Go on.", pictures: [], isSaid: true, isForAssistant: true)
            }
        }
        team.onRest = { [weak self] in
            guard let self, !isWorking else { return }
            away.end(for: self, succeeded: self.team?.isIdle == true)
            app.cameToRest(self)
        }
        self.team = team
        team.onRead = { [weak self] isAnswered in self?.handedAreRead(after: isAnswered) }
        team.mendChoices()
        if isPaused { team.hold() }
        guard !isWorking else { return }
        if team.offer == nil, !isPaused, !canResume { recallFailure(in: document) }
        if isPaused, let words = document.project.pause?.request, team.isIdle, !canGoOn {
            // What the assistant alone was asked before the person paused it.
            canGoOn = true
            unanswered = Request(words: words, pictures: [], isSaid: true)
        }
        guard let offer = team.offer else { return }
        if isPaused { return hold() }
        // It may have said already what is in the way.
        if problem == nil { problem = offer }
        hold()
    }

    /// Why everybody stands still, or the offer to go on with what the app left in the middle.
    private func tellOfHold(_ cause: any Error) { if let offer = team?.offer { problem = offer } else { tell(cause) } }

    private func show(_ failure: AnswerFailure) { (self.failure, problem) = (failure, failure.words) }

    /// Why the last answer did not come, if the project knows. An agent's stands with the agents.
    private func keep(_ failure: AnswerFailure?) {
        if failure == nil { team?.forgetTrouble() }
        guard let document = self.document, document.project.failure != failure else { return }
        // It may stand with the agents already.
        document.note { $0.failure = team?.member(0)?.trouble == nil ? failure : nil }
    }

    /// The last thing in the conversation is that a request failed, and the app was closed since. It can still go on.
    private func recallFailure(in document: ModelDocument) {
        let chat = document.project.chat
        let kept = team?.member(0)?.trouble ?? document.project.failure
        // An older app wrote it into the conversation.
        let old = chat.last.flatMap { $0.role == .problem && !$0.text.isEmpty ? $0.text : nil }
        guard problem == nil, let words = kept?.words ?? old else { return }
        if kept == nil || kept?.waits == true {
            guard let asked = chat.last(where: { $0.role == .person }) else { return }
            let pictures = (asked.shown ?? []).compactMap { team?.sentPicture($0) }.map { Attachment(data: $0, preview: $0) }
            guard isRecalled(
                hasProblem: false, wasDeclined: kept == nil && words == Self.declined, pictures: UInt32(asked.pictures ?? 0), kept: UInt32(pictures.count)
            ) else { return }
            unanswered = Request(words: asked.text, pictures: pictures, answers: asked.answers, tapped: asked.tapped, number: asked.number, isSaid: true, isForAssistant: true)
        }
        (failure, problem) = (kept, words)
        needsSignIn = kept?.reason == .signedOut && !app.account.isSignedIn
        needsCredit = kept?.reason == .noCredit || words == message(for: GatewayError.credit(needs: nil))
        if needsCredit { app.credit.recallRefusal() }
        // It is no news, so it waits in the conversation.
        isPutAway = true
    }

    /// What an older app said of a request that it did not offer to ask again.
    private static let declined = "The assistant declined this request."

    /// The person can let the agents of the project go on.
    private func hold() {
        canGoOn = mayGoOn(needsCredit: needsCredit, needsPermission: needsPermission)
        unanswered = Request(words: "", pictures: [], isSaid: true, isForAssistant: true, team: .held)
    }

    /// The person paused the project. What is under way stops where it is.
    func pause() {
        let isShared = team?.isIdle == false
        team?.hold()
        // The agents' own request ends by itself once they stand still.
        guard isWorking, !isShared else { return }
        wasHeld = true
        task?.cancel()
    }

    /// The person resumed it, so what stood still goes on.
    func resume() async {
        // It may not have come to a stand yet.
        await finished()
        guard !isPaused else { return }
        team?.letGo()
        if canGoOn { goOn() } else { keepInReach() }
    }

    /// Agents that stand still can always go on, whatever was said, asked or put away since.
    private func keepInReach() {
        guard !isWorking, !isPaused, unanswered == nil, team?.isPaused == true else { return }
        hold()
        // Over the model it would take the place of what was just said.
        if problem == nil { isPutAway = true }
    }

    /// Agents stand still because the person paused the project, with nobody waiting for the coordinator.
    private func keepForLater() {
        hold()
        self.document?.note { $0.pause?.request = "" }
    }

    private func start(_ request: Request) {
        guard !isWorking, !isPaused else { return }
        if let id = self.document?.id { app.notices.goesOn(id) }
        // Before anything else reads it, on the device or outside.
        if let refusal = refusalOfRequest(words: request.words) {
            clear()
            problem = refusalWords(refusal: refusal)
            return
        }
        isWorking = true
        askedAt = .now
        if request.team == .new { keep(nil) }
        var request = request
        if !request.isSaid, request.number == nil { request.number = nextNumber() }
        let asks = request
        // An agent that was woken by a report may have begun already.
        if log == nil || request.team == .new { log = WorkLog() }
        needsSignIn = false
        forgetCredit()
        needsPermission = false
        canGoOn = false
        wasCutShort = false
        wasHeld = false
        failure = nil
        standIn = nil
        unanswered = nil
        progress = "Thinking"
        clearReply()
        problem = nil
        hasAnswer = false
        // The project's agents keep their own.
        lastWords = LastWords()
        obeyed = nil
        offer = nil
        objection = nil
        heard = []
        if request.team == .new { asking = nil }
        beginWithDefaults()
        chosen = app.models.choice(app.content.pack, in: own)
        count += 1
        let staysHere = request.standIn != nil || app.models.isPrivate(app.content.pack, in: own) ? true : nil
        let entry = ChatEntry(request.words, with: request.pictures, staysHere: staysHere, answers: request.answers, number: request.number, tapped: request.tapped)
        sent.keep(request.pictures, of: entry.id)
        speaker = nil
        renumbered = [:]
        task = Task {
            let (place, request) = (self.document?.id, asks)
            var (isHeld, isAnswered) = (false, false)
            let isNew = self.document?.isEmpty ?? true
            // A request made on the project list belongs to the project it ends up in.
            if !request.isSaid { unsaid = [entry] }
            if place != nil { sayUnsaid() }
            // What goes on stays where it is, whatever the person looks at by now.
            if request.team == .new, !request.isResumed || view == nil {
                self.document?.endGesture()
                await self.document?.goOn()
                view = self.document?.view
            }
            let end = ContinuousClock.now + Self.patience
            let isGoingOn = request.team != .new
            var isDone = isGoingOn ? false : await change(request, within: Self.patience)
            if !isDone, !isGoingOn { isDone = await obey(request, within: end - .now) }
            progress = isDone ? "" : "Thinking"
            if !isDone, !isGoingOn, !Task.isCancelled { findProject(for: request) }
            let pack = app.content.pack
            let (design, isNewKernel) = (app.design(of: own).rule, app.awaitsKernel(in: self.document))
            // Beside the choice of a model, so that the two wait once. A picture has to be understood, which the words
            // do not show.
            let kernel = !isDone && !isGoingOn && request.pictures.isEmpty && isNewKernel && designLeavesKernelOpen(design: design) ? Task { await KernelChoice.making(of: request.words, measurements: app.measurements) } : nil
            let isAuto = app.models.choice(pack, in: own) == nil && request.standIn == nil
            let demand = (isAuto || app.team(of: own) == .auto) && !isDone && !isGoingOn ? await Router.demand(of: request.words, pictures: request.pictures.count, in: self.document, measurements: app.measurements) : .standard
            var pick = request.standIn.map { ModelPick(model: $0, effort: app.models.effort(in: pack, for: $0, of: own)) } ?? app.models.pick(for: demand, pack, in: own)
            let likely = await kernel?.value ?? .either
            making = isNewKernel ? makingFor(design: design, likely: likely) : .either
            // After what the assistant waits for, so that this does not hold it up.
            if !isDone, isNew, !request.isForAssistant, request.pictures.isEmpty { findExample(for: request.words) }
            do {
                // Paused while the words were read, so nothing was done about them.
                if isPaused, reply.isEmpty { wasHeld = true }
                if wasHeld, reply.isEmpty { throw CancellationError() }
                if !isDone, app.models.destination(of: pick, pack, in: own) == .nowhere {
                    let trouble = app.models.trouble(with: pick.model, pack) ?? "\(app.models.name(of: pick.model)) cannot answer now."
                    throw DeviceModelError.cannotAnswer("\(trouble) Pick another model to go on.")
                }
                let topology = app.team(of: own).topology ?? AgentTopology(for: demand)
                let isLeading = isLeading(topology, request)
                @MainActor func next() -> ModelPick {
                    guard isLeading else { return app.models.pick(for: demand, pack, in: own) }
                    return app.models.pick(for: .coordinator, startedBy: .coordinator, in: topology.rules, model: app.models.choice(pack, in: own) ?? "", pack, in: own)
                }
                if isLeading { pick = next() }
                while !isDone {
                    do {
                        if isGoingOn || isForTeam(topology, request) {
                            pick = team?.member(0)?.pick ?? pick
                            try await share(request, topology)
                            pick = team?.member(0)?.pick ?? pick
                        } else {
                            do { try await turn(request, with: pick, topology) } catch let moved as TeamMoved {
                                try await share(moved, topology)
                                pick = team?.member(0)?.pick ?? pick
                            }
                        }
                        break
                    } catch let error where takesOver(fault: error.answerFault, isAuto: isAuto, hasAnswer: hasAnswer) {
                        // Nothing was said or changed yet, so the next model can take over. A model that failed is not
                        // picked again, so this ends.
                        let failed = pick.model
                        app.models.rest(failed, after: error)
                        pick = next()
                        if pick.model == failed { throw error }
                    }
                }
                isAnswered = true
            } catch let paused as TeamPaused where paused.isClosed {
                // It asks when it is opened again.
            } catch let paused as TeamPaused {
                if !paused.isHeld { tellOfHold(paused.cause) }
                canGoOn = mayGoOn(needsCredit: needsCredit, needsPermission: needsPermission)
                isHeld = true
            } catch where wasHeld {
                canGoOn = true
            } catch let error where wasCutShort || error is AwayError {
                problem = message(for: AwayError.stopped)
                canGoOn = true
            } catch is CancellationError {
            } catch let error as URLError where error.code == .cancelled {
            } catch {
                let model = speaker ?? pick.model
                tell(error, of: model)
                let fault = if case TeamError.ended(_, let cause) = error { cause?.answerFault ?? .other } else { error.answerFault }
                // The project's agents have let it rest already.
                if team?.member(0)?.trouble == nil { app.models.rest(model, after: error) }
                if isOfferedHere(isShown: app.showsDeviceModels, fault: fault, isAuto: isAuto, hasAnswer: hasAnswer, hasPictures: !request.pictures.isEmpty) { standIn = app.models.standIn(pack) }
            }
            await endPlacing()
            // The conversation keeps all of it, also after a stop.
            let ending = requestEnded(isLeaving: isLeaving, isHeld: isPaused || wasHeld, isAnswered: isAnswered, isCancelled: Task.isCancelled, wasCutShort: wasCutShort)
            if isAnswered || isHeld || isLeaving {
                // Agents that stand still keep it, and read it when they go on.
                handedAreRead(after: false)
            } else {
                // Agents whose work is over forget what they had not read.
                for place in waiting.indices { waiting[place].isHanded = false }
            }
            sayUnsaid()
            unsaid = []
            if isKept(hasProblem: problem != nil && failure?.waits != nil, wasDeclined: false, needsPermission: needsPermission, canGoOn: canGoOn) {
                unanswered = request
                unanswered?.isSaid = request.isSaid || self.document != nil
                unanswered?.take(in: heard)
                if isHeld { unanswered?.team = .held }
                if isPaused { self.document?.note { $0.pause?.request = isHeld ? "" : unanswered?.words } }
            }
            var work = log?.closed
            log = nil
            // Nobody who asked for something is left without a word, whatever the model does.
            var isByApp = false
            if appSpeaks(isAnswered: isAnswered, hasProblem: problem != nil, hasQuestion: asking != nil, isSilent: reply.allSatisfy(\.isWhitespace)) {
                reply = ""
                if let last = lastWords.said(isLast: team?.isLast ?? true, of: work, in: team) { (reply, isByApp) = last }
            }
            if !reply.isEmpty {
                self.document?.say(ChatEntry(id: pen.close(as: reply), role: .assistant, text: reply, staysHere: staysHere, author: isDone || isByApp ? ChatEntry.app : team?.member(0)?.speaker ?? speaker ?? pick.model, work: work), in: view)
                work = nil
            }
            // Words before a tool, after which nothing more was said, were no answer.
            pen.drop()
            if isAnswered, let question = asking?.text, sayQuestion(by: speaker ?? pick.model, staysHere: staysHere, work: work) {
                (reply, work) = (question, nil)
            }
            // No failure stands in the conversation. It is kept beside it until the work goes on.
            if let failure, !isHeld, !needsPermission { keep(failure) }
            if let work { self.document?.keep(work) }
            // The app may be suspended as soon as the system hears that this is over.
            if away.isAway { await self.document?.saveNow() }
            // Threads may be at work still.
            let goesOn = follow(.ended(how: ending)) == .next
            if Task.isCancelled, !goesOn, !isPaused, !wasHeld, !wasCutShort, problem == nil, team?.offer == nil { self.document?.markInterrupted() }
            if team?.isMoving != true, !goesOn { away.end(for: self, succeeded: problem == nil && !canGoOn && !Task.isCancelled) }
            settle(ending)
            if goesOn {
                // Unless it was refused.
                if !isWorking { app.cameToRest(self) }
                return
            }
            isWorking = false
            progress = ""
            keepInReach()
            team?.passOnCopies()
            app.cameToRest(self)
        }
    }

    // MARK: - Something new

    private func place(_ event: PlacingEvent) -> PlacingEffect {
        let step = placingStep(state: placing, event: event)
        placing = step.next
        return step.effect
    }

    /// The assistant may think for minutes before it asks for a project. A small model finds the name meanwhile, so that
    /// the project is there at once: it can be left, and is in the list. When no name comes, the assistant makes it.
    private func findProject(for request: Request) {
        // Whoever chose a model on this device was told that nothing leaves it.
        guard request.standIn == nil, !app.models.isPrivate(app.content.pack, in: own), let words = app.content.pack.naming,
              place(.began(hasProject: self.document != nil)) == .ask
        else { return }
        naming = Task { [weak self] in
            let name = await self?.name(for: request, words)
            guard let self, !Task.isCancelled, place(.named(found: name != nil, hasProject: self.document != nil)) == .make, let name else { return }
            // The assistant makes one when this fails.
            try? await app.create(named: name, in: self)
            _ = place(.made(succeeded: self.document != nil))
            sayUnsaid()
        }
    }

    private func name(for request: Request, _ words: [String]) async -> String? {
        #if DEBUG
        if Demo.view != nil { return await DemoTogether.nextName() }
        #endif
        let pack = app.content.pack
        let projects = app.projects.prefix(30).map(\.name).joined(separator: "\n")
        let ask: JSONValue = ["type": "text", "text": .string("<projects>\n\(projects)\n</projects>\n\nThe person says: \(request.words)")]
        // Another model gets a try when the first one is down.
        for _ in 0..<2 {
            guard let pick = app.models.pickForAside(pack, in: own) else { return nil }
            do {
                let reply = try await send(
                    [["role": "user", "content": .array(request.pictures.map(\.block) + [ask])]], to: pick,
                    as: [["type": "text", "text": .string(words.joined(separator: "\n\n"))]], with: [], atMost: 1_000
                ) { _ in }
                return projectNameIn(answer: reply.text)
            } catch let error where modelFailed(fault: error.answerFault) {
                app.models.rest(pick.model, after: error)
            } catch { return nil }
        }
        return nil
    }

    /// Returns once no project is being made for the request.
    func placed() async { if placing == .making { await naming?.value } }

    /// The assistant wants a new project. Returns whether it has the one that was made for it.
    func takesEarlyProject() async -> Bool {
        await placed()
        let effect = place(.newWanted(isEmpty: self.document?.isEmpty ?? true))
        if effect == .own { naming?.cancel() }
        return effect == .take
    }

    /// The assistant opens another project. Returns the one that was made for it, when that has to go.
    func leavesEarlyProject() async -> Project? {
        await placed()
        let effect = place(.otherWanted(isEmpty: self.document?.isEmpty ?? true))
        if effect == .own { naming?.cancel() }
        return effect == .replace ? self.document?.project : nil
    }

    /// What was said in a project that goes belongs to the one that is open now.
    func bring(_ chat: [ChatEntry]) {
        unsaid = chat.filter { $0.modelLine == nil }.map { entry in
            var entry = entry
            // It was counted in the other project.
            if let number = entry.number {
                entry.number = nextNumber()
                renumbered[number] = entry.number
            }
            return entry
        } + unsaid
        sayUnsaid()
    }

    /// The request is over. A project that is being made is still finished, so that what was said has its place.
    private func endPlacing() async {
        await placed()
        _ = place(.ended)
        naming?.cancel()
        naming = nil
    }

    /// Write down what the assistant did, also when it goes on by itself.
    func note(_ change: (inout WorkLog) -> Void) {
        var new = log ?? WorkLog()
        change(&new)
        log = new
    }

    /// A tool has taken a picture and goes on.
    func see(_ taken: TakenPicture, in call: String) async {
        guard log?.isAt(call) == true, let project = document?.id, let name = await app.store.keep(picture: taken.data, of: project) else { return }
        // It may have been stopped meanwhile.
        guard log?.isAt(call) == true else { return }
        note { $0.see(WorkPicture(name: name, title: taken.title, words: taken.words), in: call) }
    }

    /// The coordinator has read what the person wrote in a session, with nobody waiting for it here. The conversation says
    /// so only when it did something about it.
    func endAside(_ words: String, otherwise: String, by model: String?, changed: Bool) {
        // A new request has begun, and has its own.
        guard !isWorking else { return }
        let work = log?.closed
        log = nil
        if changed || work?.passed?.contains(where: \.isSent) == true {
            self.document?.say(ChatEntry(role: .assistant, text: words.isEmpty ? otherwise : words, author: model, work: work), in: view)
        }
        _ = sayQuestion(by: model)
    }

    /// What went wrong, and what the person can do about it.
    private func tell(_ error: any Error, of model: String? = nil) {
        var error = error
        if case TeamError.ended(let failure, let cause) = error {
            show(failure)
            error = cause ?? error
        } else {
            show(AnswerFailure(error, of: model, called: model.map(app.models.name(of:)) ?? "The model"))
        }
        if case AccountError.signedOut = error { needsSignIn = true }
        if case PermissionError.missing(let company) = error {
            problem = message(for: error)
            ask(for: company)
        }
        if case GatewayError.credit(let needs) = error {
            needsCredit = true
            app.credit.refused(needs: needs)
        }
    }

    /// Whether the project's agents get a request, and not the assistant alone. They do when they are at work already.
    private func isForTeam(_ topology: AgentTopology, _ request: Request) -> Bool {
        let team = team.flatMap { $0.project == self.document?.id ? $0 : nil }
        let taker = requestTaker(
            mayShare: mayShare(request), hasTeam: team != nil, isSolo: topology == .solo, isIdle: team?.isIdle ?? true, hasThreads: team?.hasThreads ?? false
        )
        if taker == .assistantAlone { team?.stopAll() }
        return taker == .team
    }

    /// Whether other agents may have a part of a request. None may where nothing leaves the device.
    private func mayShare(_ request: Request) -> Bool {
        RevZeroCore.mayShare(standsIn: request.standIn != nil, isPrivate: app.models.isPrivate(app.content.pack, in: own), hasRoles: hasRoles)
    }

    /// Whether the assistant leads others in a request, and so leaves the change of the model to them, also before there is a project.
    private func isLeading(_ topology: AgentTopology, _ request: Request) -> Bool { topology.isLed && mayShare(request) }

    private var hasRoles: Bool { AgentRole.allCases.allSatisfy { app.content.pack.roles?[$0.name] != nil } }

    /// The project's agents answer a request, or go on.
    private func share(_ request: Request, _ topology: AgentTopology) async throws {
        guard let team else { return }
        // They look for another model by themselves.
        hasAnswer = true
        do {
            switch request.team {
            case .held: try await team.goOn()
            case .woken: try await team.coordinatorEnds()
            case .new:
                team.adopt(topology, chose: app.team(of: own).topology != nil)
                let words: JSONValue = ["type": "text", "text": .string(ChatEntry.told(request.words, number: request.number))]
                let pick = team.pick(for: .coordinator)
                let said = heard.flatMap(\.blocks) + join(pick.model)
                try await team.talk([words] + request.pictures.map(\.block) + said, with: pick)
            }
        } catch let moved as TeamMoved {
            try await share(moved, topology)
        }
    }

    /// The assistant opened another project in the middle of its turn, and goes on there.
    private func share(_ moved: TeamMoved, _ topology: AgentTopology) async throws {
        guard let team, team.project == self.document?.id else { throw AwayError.stopped }
        // What the agents of the project before had not read goes along.
        for place in waiting.indices { waiting[place].isHanded = false }
        var messages = moved.messages
        let joined = join(moved.pick.model)
        if !joined.isEmpty { messages.add(joined) }
        do {
            team.adopt(topology, chose: app.team(of: own).topology != nil)
            try await team.take(messages, with: moved.pick)
        } catch let again as TeamMoved {
            try await share(again, topology)
        }
    }

    /// Ends the request and the workers that are part of it. Threads go on. What was sent meanwhile is worked on next.
    func stop() {
        task?.cancel()
        if !isWorking { team?.stopMain() }
    }

    /// Stop and say goodbye to the open project, before another takes its place. What was said stays in its conversation.
    func leave() async {
        isLeaving = true
        defer { isLeaving = false }
        // What the project's agents were at is kept with it.
        await team?.close()
        team = nil
        if isWorking {
            task?.cancel()
            await task?.value
        }
        clear()
        draft = Draft()
    }

    // MARK: - Its project

    func take(_ document: ModelDocument) { (self.document, project, view) = (document, document.id, nil) }

    /// - Parameter ofPlace: Whether it forgets which project it was, too.
    func letGo(ofPlace: Bool = true) {
        (document, view) = (nil, nil)
        if ofPlace { project = nil }
    }

    /// Its work off the screen is over. What it said stays until the person has been back, and what they can do about a
    /// problem. Its agents are read from disk again then.
    func rest() async {
        await team?.close()
        team = nil
        // A copy that is read again counts its changes from the start.
        (quick, obeyed, offer) = (nil, nil, nil)
    }

    /// Nothing that waits begins from now on, because `leave` follows.
    func beginToLeave() { isLeaving = true }

    /// Returns when nothing is being worked on, and nothing waits.
    func finished() async { while isWorking, let task { await task.value } }

    // MARK: - Writing the reply

    /// Words as they arrive. `pen` shows them.
    private func write(_ words: String) {
        reply += words
        pen.write(words)
        if progress == "Thinking" { progress = "Writing" }
    }

    /// A model is asked for new words. What it said last stays on the screen until they come.
    private func beginReply() {
        reply = ""
        pen.renew()
    }

    private func clearReply() {
        reply = ""
        pen.drop()
    }

    /// The person has read it. What can still go on stays in the conversation.
    func putAway() {
        guard canResume, !isWorking else { return dismiss() }
        clearReply()
        needsPermission = false
        obeyed = nil
        isPutAway = true
    }

    /// There is enough credit again. That is news, also to somebody who put the refusal away.
    func creditArrived() { if needsCredit { isPutAway = false } }

    private func forgetCredit() {
        if needsCredit { app.credit.settled() }
        needsCredit = false
    }

    /// The person signed in, so that is no longer in the way.
    func signedIn() { if !canResume { dismiss() } }

    /// The card goes from its place over the bar. What can still go on is not forgotten: it stands in the conversation.
    func fold() {
        guard self.document != nil, trouble?.waits == true else { return dismiss() }
        putAway()
        isFolded = true
    }

    /// The person has done with what is said, also with what went wrong.
    func dismiss() {
        if failure != nil { keep(nil) }
        clear()
    }

    private func clear() {
        clearReply()
        problem = nil
        failure = nil
        needsSignIn = false
        forgetCredit()
        needsPermission = false
        canGoOn = false
        standIn = nil
        unanswered = nil
        obeyed = nil
        keepInReach()
    }

    private func turn(_ request: Request, with first: ModelPick, _ topology: AgentTopology) async throws {
        var pick = first
        let pack = app.content.pack
        var messages = history(toTau: !ModelCatalog.isOnDevice(pick.model))
        let earlier = messages.count
        let isBrief = ModelCatalog.isOnDevice(pick.model) && pack.profile(for: pick.model)?.pictures == false
        var work = TurnWork(base: 0, isBrief: isBrief)
        // “Go on” begins another turn, and the text that did not build is nowhere else.
        defer { unbuilt = work.draft }
        work.view = view ?? ""
        // It is told what is recorded, never what a hand still holds.
        let now = await reading(for: &work)
        view = now?.view
        let resumed = request.isResumed ? "\n\n(You were interrupted while you worked on this, so some of it may be done. Look at the model before you change it.)" : ""
        let team = isLeading(topology, request) ? topology.rules : nil
        let left = now.flatMap { now in unbuilt.flatMap { work.goesOn(from: $0, over: now) } }.map { "\n\n(\($0))" } ?? ""
        let words: JSONValue = ["type": "text", "text": .string(app.screenDescription(for: pick, in: self, on: now, isLeading: team != nil) + "\n\n" + ChatEntry.told(request.words, number: request.number) + resumed + left)]
        let memory = ModelCatalog.isOnDevice(pick.model) ? [] : [self.team?.memoryTitles].compactMap(\.self)
        // Another model may have heard some of it already, and not have answered.
        messages.append(["role": "user", "content": .array([words] + memory + request.pictures.map(\.block) + heard.flatMap(\.blocks))])
        work.saw(now, withText: team == nil)
        // Nothing is said in a project before there is one.
        work.author = (self.document?.newestRequest ?? unsaid.last?.id).map { SceneAuthor(name: SceneAuthor.assistant, request: $0) }
        var state = turnInitial()
        var check = ModelCheck.sound
        var added = await context(of: self.document?.project)
        let place = self.document?.id

        while true {
            // Another model counts from the next request on. One on this device answers only what is asked of it from the start.
            if request.standIn == nil, !ModelCatalog.isOnDevice(pick.model), let now = app.models.choice(pack, in: own), now != pick.model, !ModelCatalog.isOnDevice(now) {
                pick = ModelPick(model: now, effort: app.models.effort(in: pack, for: now, of: own))
                chosen = now
            }
            speaker = pick.model
            // The tools have finished, so this interrupts nothing. Results come first in a message; the provider wants that.
            let joined = join(pick.model)
            if !joined.isEmpty {
                messages.add(joined)
                lastWords.beAsked()
                state = turnHeard(state: state)
            }
            // It began without a project and has made or opened one, which has agents.
            if place == nil, self.document != nil, isForTeam(topology, request) { throw TeamMoved(messages: messages, pick: pick) }
            // The request may have opened another project, which brings its own.
            if self.document?.id != added.project { added = await context(of: self.document?.project) }
            let answer: Reply
            do {
                answer = try await breakable(pick.model) { [self, messages, added] in
                    try await askThrough(pack, pick, messages, request, after: earlier, with: added.blocks, leading: team)
                }
            } catch where isBrokenOff && !Task.isCancelled {
                if let said = keepHalf(by: pick.model) { messages.append(said) }
                progress = "Thinking"
                continue
            }
            hasAnswer = true
            lastWords.hear(answer)
            app.models.answered(pick.model)
            try Task.checkCancellation()
            let ending = answerEnding(reason: answer.stopReason)
            if ending == .cutOff { throw GatewayError.stream("That was too much for one go. Ask for a smaller step.") }
            if ending == .refused { throw TeamError.ended(AnswerFailure(Self.declined, hasOther: true), nil) }
            var step = turnStep(state: state, wantsTools: ending == .tools, stopped: Task.isCancelled)
            if step.decision == .check {
                progress = "Checking the model"
                let start = Date.now
                check = await app.check(&work, of: self.document)
                note { $0.checked(since: start, check) }
                step = turnChecked(state: step.next, verdict: check.verdict, stopped: Task.isCancelled)
            }
            state = step.next
            switch step.decision {
            // `check` cannot follow a check; that is proved.
            case .finish, .check:
                // A model on this device has no room for another round. The app speaks for it.
                guard lastWords.end(isLast: true) == .asks, !ModelCatalog.isOnDevice(pick.model) else {
                    // It may stand by a test that asks less, but not without a word.
                    if !check.eased.isEmpty { show(AnswerFailure(told: check.eased)) }
                    return
                }
                lastWords.ask()
                messages.append(answer.message)
                messages.append(["role": "user", "content": [LastWords.request]])
                progress = "Thinking"
                continue
            case .finishFlawed:
                show(AnswerFailure(told: check.problem))
                return
            case .repair:
                messages.append(answer.message)
                messages.append(check.message)
                progress = "Correcting the model"
                continue
            case .stopped: throw CancellationError()
            case .giveUp: throw TeamError.ended(AnswerFailure("The assistant could not get this right. Try describing it another way."), nil)
            case .runTools: break
            }
            messages.append(answer.message)
            var results: [JSONValue] = []
            for call in answer.calls {
                try Task.checkCancellation()
                if call.name == TeamTool.askPerson.rawValue {
                    results.append(ask(as: call).message(for: call))
                    continue
                }
                if let tool = TeamTool(calledAs: call.name), TeamTool.memory.contains(tool) {
                    let result = await useMemory(tool, call)
                    results.append(result.message(for: call))
                    state = turnToolResult(state: state, failed: result.failed, changed: false)
                    continue
                }
                let tool = AgentTool(rawValue: call.name)
                if let team, let tool, !AgentTool.offered(to: .coordinator, in: team, tests: app.tests != nil, circuit: true).contains(tool) {
                    results.append(ToolResult.failure(Denial.notPermitted.words).message(for: call))
                    state = turnToolResult(state: state, failed: true, changed: false)
                    continue
                }
                progress = tool?.progress ?? "Working"
                // What is no tool of ours did nothing, so there is nothing to tell.
                if let tool { note { $0.begin(tool.progress, tool.detail(of: call.input), isCode: tool.showsCode, call: call.id) } }
                let before = (project: self.document?.id, changes: work.changes, drafts: work.drafts)
                work.see = { [weak self] in await self?.see($0, in: call.id) }
                let result = await app.run(call, work: &work, in: self)
                // Asked without a project, and this made or opened one: its conversation begins with the request.
                sayUnsaid()
                if self.document != nil { view = work.view }
                let changed = self.document != nil && self.document?.id == before.project && work.changes != before.changes
                if changed { lastWords.hasChanged = true }
                // Tests that ran may have put right what the last check found.
                state = turnToolResult(state: state, failed: result.failed, changed: changed || work.drafts != before.drafts || result.ranTests && testsReopen(verdict: state.verdict))
                var picture: UUID?
                if let image = result.image, log?.hasSeen(in: call.id) != true, let id = self.document?.id { picture = await app.store.keep(picture: image, of: id) }
                if let tool, case let end = result.end(of: tool) { note { $0.finish(call: call.id, as: end.words, end.how, picture: picture, sight: result.sight, detail: result.told?.words) } }
                results.append(result.message(for: call))
            }
            guard asking == nil else { return }
            messages.append(["role": "user", "content": .array(results)])
            progress = "Thinking"
        }
    }

    /// The assistant alone reads or writes the project's memory.
    private func useMemory(_ tool: TeamTool, _ call: ToolCall) async -> ToolResult {
        // It is kept with the project.
        guard let team, team.project == self.document?.id else { return .failure("No project is open, so there is no memory yet.") }
        func words(failed: Bool = false) -> String { tool.words(for: call.input, as: team.word, about: nil, failed: failed) ?? "" }
        note { $0.begin(words(), tool.detail(of: call.input), call: call.id) }
        let result = await team.useMemory(tool, call.input ?? [:])
        note { $0.finish(call: call.id, as: words(failed: result.failed), result.failed ? .failed(result.text) : .done) }
        return result
    }

    /// The assistant alone asks the person. That ends its turn.
    private func ask(as call: ToolCall) -> ToolResult {
        // There is no conversation yet to answer it in.
        guard self.document != nil else { return .failure("No project is open. Ask in your answer instead.") }
        do { asking = try Asking(call.input ?? [:]) } catch { return .failure(error.words) }
        return ToolResult(text: "Asked.")
    }

    /// An answer that `hurry` can break off, without an end to the request.
    private func breakable(_ model: String, _ ask: @escaping @MainActor () async throws -> Reply) async throws -> Reply {
        let task = Task { try await ask() }
        answering = (task, model)
        isBrokenOff = false
        defer { answering = nil }
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    /// What was said before an answer was broken off stays in the conversation, and the assistant is told that it said it.
    private func keepHalf(by model: String) -> JSONValue? {
        let said = reply.trimmingCharacters(in: .whitespacesAndNewlines)
        reply = ""
        // Without anything to read now, the answer is simply asked for again.
        guard !said.isEmpty, !kept.isEmpty else {
            pen.renew()
            return nil
        }
        hasAnswer = true
        unsaid.append(ChatEntry(id: pen.close(as: said), role: .assistant, text: said, author: model))
        sayUnsaid()
        return ["role": "assistant", "content": [["type": "text", "text": .string(said)]]]
    }

    /// Ask, and ask again when the connection broke only because the app was away.
    private func askThrough(
        _ pack: ContentPack, _ pick: ModelPick, _ messages: [JSONValue], _ request: Request, after earlier: Int, with added: [JSONValue],
        leading team: Topology?
    ) async throws -> Reply {
        var pickUps: UInt32 = 0
        while true {
            // A model on this device needs the graphics processor, which an app in the background may not use.
            if !ModelCatalog.isOnDevice(pick.model) { away.begin(for: self) { [weak self] in await self?.cutShort() } }
            let (wasAway, departures) = (away.isAway, away.departures)
            do {
                return try await ask(pack, pick, messages, request, after: earlier, with: added, leading: team)
            } catch let error where isLineBroken(fault: error.answerFault) {
                switch lineBroke(left: wasAway || away.departures != departures, isAway: away.isAway, pickUps: pickUps) {
                case .tell: throw error
                case .offer: throw AwayError.stopped
                case .wait:
                    away.end(for: self, succeeded: false)
                    try await away.untilBack()
                case .askAgain: break
                }
                try Task.checkCancellation()
                pickUps += 1
                progress = "Going on"
            }
        }
    }

    /// The system ended the time in the background, or the person did on the Lock Screen.
    private func cutShort() async {
        if let team, !team.isIdle { team.suspend() }
        guard isWorking else { return }
        guard team?.isIdle != false else {
            // They keep where they are, and the request ends by itself.
            await self.document?.saveNow()
            return
        }
        wasCutShort = true
        task?.cancel()
        // The app is suspended right after this, perhaps before the request has come to its end.
        await self.document?.saveNow()
    }

    /// `messages` has `request` after the `earlier` ones. `added` is what the person gave the project. `team` is whom the
    /// assistant leads once there is a project.
    private func ask(
        _ pack: ContentPack, _ pick: ModelPick, _ messages: [JSONValue], _ request: Request, after earlier: Int, with added: [JSONValue],
        leading team: Topology?
    ) async throws -> Reply {
        #if DEBUG
        if ["talk-working", "offer", "working", "working-conversation", "working-list", "working-parameters", "working-typing", "working-waiting", "analysis-live"].contains(Demo.view) { try await Task.sleep(for: .seconds(600)) }
        try Demo.breakLine(of: away)
        try await Demo.linger(from: { beginReply() }) { write($0) }
        if let scripted = try await DemoTogether.nextReply(in: document?.project.name) {
            reply = scripted.text
            return scripted
        }
        if let scripted = Demo.nextReply(to: messages) {
            reply = scripted.text
            return scripted
        }
        if Demo.view?.hasPrefix("no-credit") == true { throw GatewayError.credit(needs: Demo.price) }
        #endif
        // Only the newest reply is shown; what came before a tool call was a step, not the answer.
        beginReply()
        if ModelCatalog.isOnDevice(pick.model) {
            let ask = DeviceAsk(
                words: request.words, pictures: request.pictures.count, added: added + [self.team?.memoryInShort].compactMap(\.self),
                earlier: Array(messages.prefix(earlier)), steps: Array(messages.dropFirst(earlier + 1))
            )
            return try await app.reply(to: ask, from: pick, pack, in: self) { [weak self] text in self?.write(text) }
        }
        let canSee = app.models.canSee(pick.model)
        let tools = AgentTool.offered(to: .coordinator, in: team ?? AgentTopology.solo.rules, sees: canSee, tests: app.tests != nil, circuit: hasCircuit(in: view))
        let variants = app.makesVariants(in: document)
        if let team {
            return try await send(
                Self.with(added, messages), to: pick, as: system(pack, words(for: .coordinator, in: team, pack), for: tools),
                with: .array(tools.map { $0.definition(variants: variants) } + TeamTool.alone(hasProject: self.document != nil))
            ) { [weak self] text in self?.write(text) }
        }
        return try await send(
            Self.with(added, messages), to: pick, as: system(pack, pack.instructions + [roleBrief(topology: AgentTopology.solo.rules, role: AgentRole.coordinator.rawValue)], for: tools),
            with: .array(tools.map { $0.definition(variants: variants) } + TeamTool.alone(hasProject: self.document != nil))
        ) { [weak self] text in self?.write(text) }
    }

    /// Every request that leaves the device passes here, so none goes out unasked.
    private func send(
        _ messages: [JSONValue], to pick: ModelPick, as system: [JSONValue], with tools: JSONValue, by agent: UInt32 = 0, atMost limit: Int? = nil,
        onText: @escaping @MainActor @Sendable (String) -> Void
    ) async throws -> Reply {
        try PermissionError.check(app.models.recipient(of: pick.model), allowed: app.models.allowed)
        let body: JSONValue = [
            "model": .string(pick.model),
            "max_tokens": .number(Double(limit ?? app.content.pack.maximumTokens)),
            "stream": true,
            "thinking": ["type": "adaptive", "display": "omitted"],
            "output_config": ["effort": .string(pick.effort.rawValue)],
            "system": .array(system),
            "tools": tools,
            "messages": .array(Self.marked(app.models.canSee(pick.model) ? messages : messages.map(\.withoutPictures))),
        ]
        let origin = RequestOrigin(project: self.document?.id, agent: agent, kernel: app.kernelLabel(in: self))
        let provider = app.providers.provider(for: pick.model)
        guard !ModelCatalog.isOnDevice(pick.model) else { return try await provider.reply(to: body, for: origin, onText: onText) }
        return try await app.credit.line.send { try await provider.reply(to: body, for: origin, onText: onText) }
    }

    // MARK: - One agent among several

    /// The model that an agent goes on with, as it is recorded and with its shapes.
    func reading(for work: inout TurnWork) async -> ModelPage.Reading? {
        guard let document = self.document else { return nil }
        return await app.page(for: &work, of: document)?.built()
    }

    /// How a turn of an agent begins: what was said before, and the model as it is now.
    func opening(for member: TeamMember, on now: ModelPage.Reading?) -> (earlier: [JSONValue], blocks: [JSONValue], showsModel: Bool) {
        let chat = member.role == .coordinator ? self.document?.project.chat ?? [] : member.chat
        let isLeading = team.map { roleLeads(topology: $0.topology, role: member.role.rawValue) } ?? false
        let screen: String? = switch member.role {
        case .coordinator: app.screenDescription(for: member.pick, in: self, on: now, isLeading: isLeading)
        case .thread, .worker, .helper: now.map { now in
            // A helper writes no model.
            let brief = member.role != .helper ? app.kernelBrief(in: self).map { "\n\($0)" } ?? "" : ""
            let idea = now.idea.map { "You work in the idea “\($0)”, which stands beside the main model. What you change is changed in the idea alone.\n" } ?? ""
            return "<model_now>\n\(idea)\(now.summary(withSource: true))\(brief)\n\(app.designBrief(in: self))\n</model_now>"
        }
        }
        var blocks: [JSONValue] = screen.map { [["type": "text", "text": .string($0)]] } ?? []
        if let titles = team?.memoryTitles { blocks.append(titles) }
        if let earlier = now.flatMap({ member.recollection.words(in: $0) }) { blocks.append(["type": "text", "text": .string(earlier)]) }
        // It has not seen their numbers before: earlier turns are only what was said.
        if let sessions = team?.roster(for: member) { blocks.append(["type": "text", "text": .string(sessions)]) }
        return (turns(of: chat, toTau: true), blocks, screen != nil)
    }

    /// Ask an agent's model.
    func ask(
        for member: TeamMember, in topology: Topology, onText: @escaping @MainActor @Sendable (String) -> Void
    ) async throws -> Reply {
        if let id = self.document?.id { app.notices.goesOn(id, team?.surface(of: member)?.number ?? 0) }
        away.begin(for: self) { [weak self] in await self?.cutShort() }
        #if DEBUG
        let isSaid = try await DemoStream.linger(to: member.role == .coordinator ? "" : member.title, onText)
        if !isSaid, member.role == .coordinator { try await Demo.linger(onText) }
        if let scripted = try await app.credit.line.send({ try await DemoTeam.nextReply(for: member) }) {
            if !isSaid { onText(scripted.text) }
            return scripted
        }
        #endif
        let pack = app.content.pack
        let tools = AgentTool.offered(to: member.role, in: topology, sees: app.models.canSee(member.pick.model), others: team?.hasOthers == true, tests: app.tests != nil, circuit: hasCircuit(in: member.id == 0 ? view : member.view))
        if member.added == nil { member.added = await context(of: self.document?.project).blocks }
        let words = words(for: member.role, in: topology, pack)
        let (variants, isStarter) = (app.makesVariants(in: own), member.role.starts(in: topology).contains(.thread))
        return try await send(
            Self.with(member.added ?? [], member.messages), to: member.pick, as: system(pack, words, for: tools),
            with: .array(tools.map { $0.definition(variants: variants, among: isStarter) } + TeamTool.definitions(of: member.role, in: topology, others: team?.hasThreads == true, variants: variants, naming: app.models.offers(pack, in: own))), by: member.id, onText: onText
        )
    }

    /// What an agent of this role is told: how Rev0 works, who does what in this team, how to do its own part, and what the
    /// person chose the team for.
    private func words(for role: AgentRole, in topology: Topology, _ pack: ContentPack) -> [String] {
        let isLead = role == .coordinator && roleLeads(topology: topology, role: role.rawValue)
        // An app from before D243 has threads that only lead, and still reads their words under the name of the role.
        let named = isLead ? "lead" : role == .thread ? "workingThread" : role.name
        let own = pack.roles?[named] ?? pack.roles?[role.name]
        var words = (own?.blocks ?? []).filter(pack.instructions.indices.contains).map { pack.instructions[$0] }
        words.append(roleBrief(topology: topology, role: role.rawValue))
        words += own?.words ?? []
        if role != .coordinator { return words + [pack.teams?["tasks"]].compactMap(\.self) }
        let team = AgentTopology.allCases.first { $0.rules == topology }
        return words + [team.flatMap { pack.teams?[$0.rawValue] }].compactMap(\.self)
    }

    /// What the person added to a project, as it is sent.
    private func context(of project: Project?) async -> (project: UUID?, blocks: [JSONValue]) {
        guard let project, project.context != nil else { return (project?.id, []) }
        return (project.id, await app.store.blocks(of: project))
    }

    /// It comes before everything that was said, so the provider keeps it from one request to the next.
    private static func with(_ context: [JSONValue], _ messages: [JSONValue]) -> [JSONValue] {
        guard !context.isEmpty, case .object(var first) = messages.first, case .array(let said) = first["content"],
              case .object(var end) = context.last
        else { return messages }
        end["cache_control"] = ["type": "ephemeral"]
        first["content"] = .array(Array(context.dropLast()) + [.object(end)] + said)
        return [.object(first)] + messages.dropFirst()
    }

    /// The person's own instructions come last, so that a change to them leaves the rest in the provider's cache.
    private func system(_ pack: ContentPack, _ words: [String], for tools: [AgentTool]) -> [JSONValue] {
        var blocks = instructions(pack, words, for: tools)
        let own = app.standingInstructions(in: self.document)
        if !own.isEmpty { blocks.append(["type": "text", "text": .string(own)]) }
        return blocks
    }

    /// First what every request has, in the same words every time, so the provider's prompt cache holds. Then what only
    /// one kernel needs, without the kernel that was decided against, and what the project is designed for.
    ///
    /// The provider takes four cache marks at most: these two, the one after a project's context, and the newest message.
    private func instructions(_ pack: ContentPack, _ words: [String], for tools: [AgentTool]) -> [JSONValue] {
        let model: (any ModelInWords)? = page?.now ?? self.document
        let open = model.flatMap { document -> Making? in
            guard !document.isEmpty else { return nil }
            return switch document.project.kernel {
            case .openscad: .solids
            case .replicad: .exact
            default: .either
            }
        }
        let explained = makingToExplain(decided: making, open: open)
        let ofOneKernel = [AgentTool.lookUpLibrary, .writeExactModel].filter(tools.contains)
        let design = pack.designs?[app.design(of: own).rawValue]
        // The rules are of no use to who cannot write a model.
        let writes = tools.contains { [.writeModel, .writeExactModel, .writeAssembly].contains($0) }
        let others = writes ? app.otherWays(in: self.document).compactMap { pack.designs?[$0.rawValue]?.rules } : []
        let besides = others.isEmpty ? [] : ["Some parts here are made in another way than the project is designed for. What follows is for those parts alone."] + others
        let goal = [design?.aim, writes ? design?.rules : nil].compactMap(\.self) + besides
        func guides(_ tools: [AgentTool]) -> [String] { tools.compactMap { pack.guides?[$0.rawValue] } }
        let parts = [
            words + guides(tools.filter { !ofOneKernel.contains($0) }),
            guides(ofOneKernel.filter { needsGuide(explained: explained, about: $0 == .writeExactModel ? .exact : .solids) })
                + [tools.contains(.connectPins) ? pack.guides?[Self.circuits] : nil].compactMap(\.self) + goal,
        ]
        return parts.filter { !$0.isEmpty }.map {
            ["type": "text", "text": .string($0.joined(separator: "\n\n")), "cache_control": ["type": "ephemeral"]]
        }
    }

    /// The guide for circuits in the pack, which is of no tool. An app from before it never asks for it.
    private static let circuits = "electronics"

    /// How a circuit is written, for one that asks for a part where there is no circuit yet. Once in a turn: from the first
    /// file with a circuit on it stands before the conversation.
    func circuitGuide(for work: inout TurnWork) -> String? {
        guard !hasCircuit(in: work.view), !work.knowsCircuits, let guide = app.content.pack.guides?[Self.circuits] else { return nil }
        work.knowsCircuits = true
        return guide
    }

    /// Mark the end of the newest message, so each step of a turn reads the one before from cache.
    private static func marked(_ messages: [JSONValue]) -> [JSONValue] {
        guard case .object(var last) = messages.last, case .array(var blocks) = last["content"], case .object(var block) = blocks.last
        else { return messages }
        block["cache_control"] = ["type": "ephemeral"]
        blocks[blocks.count - 1] = .object(block)
        last["content"] = .array(blocks)
        return messages.dropLast() + [.object(last)]
    }

    /// Earlier turns in words. The core says which of them a model reads, and that nothing said to one on this device goes to Tau.
    func history(toTau: Bool) -> [JSONValue] {
        // The newest entry is the request itself, which is sent with the screen.
        turns(of: (self.document?.project.chat ?? []).filter { $0.modelLine == nil }.dropLast(), toTau: toTau)
    }

    private func turns(of chat: some Sequence<ChatEntry>, toTau: Bool) -> [JSONValue] {
        let entries = chat.filter { $0.modelLine == nil }.map { entry in
            HistoryEntry(
                isPerson: entry.role == .person, isFault: entry.role == .problem, staysHere: entry.staysHere == true,
                text: team?.words(of: entry) ?? ChatEntry.told(entry.questionInWords, number: entry.number), pictures: UInt32(clamping: entry.pictures ?? 0)
            )
        }
        return toldHistory(entries: entries, toTau: toTau).map {
            ["role": .string($0.isPerson ? "user" : "assistant"), "content": [["type": "text", "text": .string($0.text)]]]
        }
    }
}

private extension [JSONValue] {
    /// Put more into the newest message, which is the person's.
    mutating func add(_ blocks: [JSONValue]) {
        guard case .object(var last) = self.last, last["role"]?.string == "user", case .array(let said) = last["content"] else {
            return append(["role": "user", "content": .array(blocks)])
        }
        last["content"] = .array(said + blocks)
        self[count - 1] = .object(last)
    }
}

/// What the assistant is doing now. There is one for each project, and every place that shows it reads the same: the
/// conversation, the project's row in the list, the bar, and the Lock Screen through `AwayWork`.
struct Activity: Equatable {
    /// In the person's words, such as “Building the model”.
    let words: String
    /// When the request began.
    let start: Date
}

extension AgentSession {
    /// Nothing while nobody has asked for anything.
    var activity: Activity? {
        guard let began else { return nil }
        let now = doing(isAtWork: isAtWork, isAnswering: isWorking, isOpen: app.agent === self, isLoading: app.language.isLoading, isTold: !progress.isEmpty)
        return doingWords(doing: now, words: team?.word ?? .sessions, told: progress).map { Activity(words: $0, start: began) }
    }
}
