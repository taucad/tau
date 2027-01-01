import Foundation
import Observation
import os
import RevZeroCore

/// The agents behind one project, and everything they are owed.
///
/// The core's `tree_step` decides who works, waits, rests and ends, and is proved to leave nobody stuck. This carries it
/// out. Every event goes through `step`, the tree is saved before anything is done about it, and `perform` gives each
/// agent what `tree_owes` says. No rule about agents is written here a second time.
@Observable
final class Team {
    let project: UUID
    private(set) var tree: Tree
    /// The rules this tree runs under. They change only while nobody is at work.
    private(set) var topology: Topology
    /// Every agent in a seat, every thread that ever was, and the workers that finished last.
    private(set) var members: [TeamMember]
    /// What the agents keep for each other, the oldest first.
    private(set) var memory: [MemoryEntry]
    /// Why nothing moves, when something is in the way.
    private(set) var obstacle: (any Error)?

    /// What the coordinator is doing.
    @ObservationIgnored var onProgress: ((String) -> Void)?
    /// The coordinator's words as they arrive. `nil` begins a new reply.
    @ObservationIgnored var onText: ((String?) -> Void)?
    /// The coordinator is about to read what the person sent while it worked. True when it had finished an answer before.
    @ObservationIgnored var onRead: ((Bool) -> Void)?
    /// A report has put the coordinator back to work, with nothing said by the person.
    @ObservationIgnored var onWake: (() -> Void)?
    /// Nobody waits for the coordinator, and nothing moves before the person does something about this.
    @ObservationIgnored var onHold: ((any Error) -> Void)?
    /// Threads that went on after the coordinator's last words have come to rest, or stand still.
    @ObservationIgnored var onRest: (() -> Void)?
    /// What held everybody is out of the way.
    @ObservationIgnored var onFree: (() -> Void)?
    /// The coordinator is at work and nobody waits for what it says.
    @ObservationIgnored var onUnattended: (() -> Void)?
    /// The coordinator's model failed while nobody waited for it.
    @ObservationIgnored var onFail: ((AnswerFailure) -> Void)?

    private struct Job {
        var ticket: UInt32
        var began = Date.now
        var task: Task<Void, Never>
    }
    @ObservationIgnored private var jobs: [Int: Job] = [:]
    /// The time left for what every seat is owed. The core counts it down, and gives the answer itself when it is over.
    @ObservationIgnored private var dues: [Due] = []
    @ObservationIgnored private var ticking: Task<Void, Never>?
    @ObservationIgnored private var pumping: Task<Void, Never>?
    @ObservationIgnored private var isDirty = false
    /// Goes on when the disk has taken what it refused.
    @ObservationIgnored private var later: Task<Void, Never>?
    /// The project was left. Whoever opens it again has a tree of their own.
    @ObservationIgnored private var isClosed = false
    /// The revision of each view that the tree was last told of.
    @ObservationIgnored private var revisions: [String: UInt64] = [:]
    @ObservationIgnored private var watchers: [CheckedContinuation<Void, Never>] = []
    /// Whether what is in the way goes by itself, once the person is back.
    @ObservationIgnored private var isAway = false
    /// What the person wrote in sessions while the coordinator was at work on a request. It reads that afterwards.
    @ObservationIgnored private var copies: [(session: TeamMember, entry: ChatEntry)] = []
    /// Those it reads now, by their place.
    @ObservationIgnored private(set) var reading: [(session: TeamMember, entry: ChatEntry.ID)] = []
    /// The sessions whose copies the coordinator reads now. Nobody waits for it then, and what it says is not shown unless
    /// it did something. `nil` at all other times.
    @ObservationIgnored private var origins: [TeamMember]?
    /// How often the coordinator had changed the model before it read them.
    @ObservationIgnored private var changesBefore = 0
    /// The words that come with this step answer what the coordinator said aside.
    @ObservationIgnored private var isReportAside = false
    /// Whether a request of the person's waits for the coordinator.
    @ObservationIgnored private var isAttended = false
    /// The person said something that the coordinator has not read.
    @ObservationIgnored private var isAsked = false
    /// The answer the coordinator is giving, and whether the person broke it off to have their words read.
    @ObservationIgnored private var speaking: Task<Reply, any Error>?
    @ObservationIgnored private var spoken = ""
    @ObservationIgnored private var isBrokenOff = false
    /// How each thread stood when the person was told of it last, by its number.
    @ObservationIgnored private var stood: [UInt32: ThreadStands] = [:]
    /// A waiting thread is being given its seat, which takes several steps.
    @ObservationIgnored private var isSeating = false
    /// The system ended the time in the background, and not the app.
    private var wasSuspended = false
    /// The seats of those that wait for a free place, in the middle of their tools.
    @ObservationIgnored private var queue: Set<UInt8> = []
    /// Set when the coordinator went on to another project.
    @ObservationIgnored private var moved: [JSONValue]?
    @ObservationIgnored private unowned let app: AppModel
    /// Whose agents these are. What was begun may outlast its end, so this holds on to it until the project is left.
    @ObservationIgnored private let session: AgentSession
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "team")

    init(_ document: ModelDocument, _ record: TeamRecord?, app: AppModel, session: AgentSession) {
        (self.app, self.session) = (app, session)
        project = document.id
        let solo = AgentTopology.solo.rules
        memory = record?.notes ?? []
        guard let record else {
            (tree, topology, members) = (treeInitial(), solo, [])
            return
        }
        members = record.members.map(TeamMember.init)
        // A project from before a worker and a helper took the places of three roles keeps everybody it had.
        let kept = topologyCarried(topology: record.topology)
        // A reason to stand still that this app does not know is read as time away, and so is the person's own hold: it is
        // written in the project, and `AgentSession.meet` gives it again.
        let saved = treeMended(tree: treeCarried(topology: record.topology, tree: record.tree))
        // The same roles may have other limits by now.
        let rules = AgentTopology.allCases.map(\.rules).first { $0.roles == kept.roles } ?? kept
        if topologyIsSound(topology: rules), treeFits(topology: rules, tree: saved) {
            (tree, topology) = (saved, rules)
            // Nothing is owed while the rest is put right, and nothing is asked before the person says so.
            for event in [TreeEvent.interrupt(why: .suspended), .landed(copy: 0)] { tree = treeStep(topology: topology, tree: tree, event: event).next }
        } else {
            log.error("The agents of a project were not as they can be, and begin again")
            (tree, topology) = (treeRestart(births: record.tree.births, confined: false), solo)
            for member in members where member.aside == nil { member.aside = Self.brokenOff }
        }
        // It was being started when the app ended.
        for member in members where member.aside == nil && treeSeat(tree: tree, id: member.id) == nil { member.aside = Self.brokenOff }
        let links = shelfMended(all: shelf)
        for member in members where member.role == .thread { member.replacedBy = links.first { $0.number == member.number }?.replacedBy }
        if session.view == nil { session.view = member(0)?.view }
        Task { [members] in await document.find(members.flatMap(\.chat)) }
        bringToPerson()
        // What the person was told is over, unless something was left in the middle: then they say when it goes on.
        if treeGoOnOffer(tree: tree, waiting: waiting) == 0 { resume([.suspended, .closed]) }
        for member in threads { stood[member.number] = standing(of: member) }
        resolveUnused()
    }

    // MARK: - What the app asks

    var isIdle: Bool { tree.phase == .idle }
    var isPaused: Bool { tree.phase == .paused }
    var isMoving: Bool { tree.phase == .running }
    /// Whether something will still happen without the person doing anything.
    var goesOn: Bool { isMoving || isAway || treePauses(tree: tree) == [.offline] }

    private static let brokenOff = TeamRecord.Aside(outcome: .stopped, reports: false, isResolved: false)

    /// How many threads have words of the person's and no seat.
    private var waiting: UInt8 { UInt8(clamping: members.count(where: \.isQueued)) }

    /// The one offer to go on with everything that the app left in the middle, in words. `nil` when there is nothing.
    var offer: String? {
        let count = treeGoOnOffer(tree: tree, waiting: waiting)
        guard count > 0 else { return nil }
        return "Rev0 \(wasSuspended ? "was stopped" : "closed") while \(count == 1 ? "this was" : "\(count) were") at work."
    }

    /// The coordinator was stopped by the person, or its model failed. What arrives for it waits until they write to it.
    private var isMainHalted: Bool { tree.agents[0].phase == .resting && [.stopped, .failed].contains(tree.agents[0].outcome) }

    /// How many reports, messages and copies wait for the coordinator until the person writes to it.
    var updatesWait: Int { isMainHalted ? member(0)?.arrived.count { $0.kind != .person } ?? 0 : 0 }

    /// The pictures that can still go along with a message that is passed on.
    func sentPicture(_ name: UUID) -> Data? {
        session.sent.picture(name)?.data ?? (try? Data(contentsOf: app.store.sentPicture(name, of: project)))
    }

    /// The team that the person chose for this project.
    var choice: TeamChoice { app.team(in: session.document) }

    /// The project's own conversation.
    var conversation: [ChatEntry] { session.document?.id == project ? session.document?.about.chat ?? [] : [] }

    func member(_ id: UInt32) -> TeamMember? { members.first { $0.id == id } }

    /// The agent as the core has it. `nil` once it has left its seat.
    func agent(_ id: UInt32) -> Agent? { treeSeat(tree: tree, id: id).map { tree.agents[Int($0)] } }

    /// The view of the scene that an agent works in.
    private func view(of member: TeamMember) -> String { (member.id == 0 ? session.view ?? session.document?.view : member.view) ?? SceneKeeper.mainView }

    /// What is said in a thread is about the view that it works in.
    private func placed(_ entry: ChatEntry, by member: TeamMember) -> ChatEntry {
        guard let document = session.document, document.id == project else { return entry }
        return document.placed(entry, in: view(of: member))
    }

    private func set(_ view: String, of member: TeamMember) {
        // The project may be another one by now, or closed.
        guard !view.isEmpty, session.document?.id == project else { return }
        member.view = view
        if member.id == 0 { session.view = view }
    }

    /// Those who work in this view, as the person knows them. Whoever only waits is not one of them.
    func workers(in view: String) -> [String] {
        guard isMoving else { return [] }
        return members.filter { member in self.view(of: member) == view && agent(member.id).map { ![.resting, .waiting].contains($0.phase) } ?? false }
            .map { $0.id == 0 ? SceneAuthor.assistant : $0.title }
    }

    func isAtWork(_ id: UInt32) -> Bool { agent(id).map { $0.phase != .resting } ?? false }

    /// The coordinator only waits for threads, which the person can see by themselves. So they can go on talking with it.
    private var isFree: Bool { agent(0)?.phase == .waiting && !isWaitingForWorkers }

    private var isWaitingForWorkers: Bool { members.contains { $0.starter == 0 && $0.id != 0 && $0.role != .thread && isAtWork($0.id) } }

    /// Work under other rules from now on. Not while anybody is at work: those keep the rules they began with. What only
    /// waits after a pause ends when the person `chose` another team and asks for something, or their choice would be
    /// passed over without a word. The project keeps what was made.
    func adopt(_ new: AgentTopology, chose: Bool) {
        let rules = new.rules
        if chose, isPaused, rules != topology { stopAll() }
        guard isIdle, rules != topology else { return }
        for id in treeStrangers(topology: rules, tree: tree) { release(id) }
        topology = rules
    }

    /// The person's words for the coordinator. Returns when it has ended, and throws what kept it from that.
    func talk(_ blocks: [JSONValue], with pick: ModelPick) async throws {
        let coordinator = coordinator(pick)
        coordinator.receive(.person, blocks)
        // It only waited, so its turn goes on, and it has read another idea than the one that this is about.
        if !coordinator.messages.isEmpty, let view = session.view, view != coordinator.work.view {
            coordinator.work.moves(to: view)
            let idea = session.document?.idea ?? "Main"
            coordinator.receive(.app, "(From the app: The person says this about “\(idea)”, which is open now. What you do next lands there, and whoever you start works there. Read the model before you change it.)")
        }
        isAsked = true
        spoke(to: 0, Self.words(in: blocks))
        resume(passing)
        step(.said(to: 0))
        try await coordinatorEnds()
    }

    /// Whether the coordinator is at work on a request of the person's, and so reads what is said to it meanwhile.
    var isAttending: Bool { isAttended && isMoving && isAtWork(0) }

    /// More from the person in the middle of the coordinator's work. The core counts it, so the coordinator reads it when
    /// its tools have finished, and does not end before that.
    func hear(_ blocks: [JSONValue]) {
        guard isAttending, let coordinator = member(0) else { return }
        coordinator.receive(.person, blocks)
        isAsked = true
        spoke(to: 0, Self.words(in: blocks))
        step(.said(to: 0))
    }

    private static func words(in blocks: [JSONValue]) -> String { blocks.compactMap { $0["text"]?.string }.joined(separator: "\n") }

    /// The person does not want those words to wait. The answer the coordinator is giving ends where it is, and it reads them.
    /// Threads go on. Tools that run are left to finish, and the coordinator reads the words right after them.
    func cutIn() {
        guard isAttending, let speaking, member(0)?.arrived.isEmpty == false else { return }
        isBrokenOff = true
        speaking.cancel()
    }

    /// Take over a turn that began elsewhere, at the point where its model is asked again.
    func take(_ messages: [JSONValue], with pick: ModelPick) async throws {
        stopAll()
        let coordinator = coordinator(pick)
        coordinator.pick = pick
        resume(passing)
        step(.said(to: 0))
        (coordinator.messages, coordinator.lastWords) = (messages, session.lastWords)
        try await coordinatorEnds()
    }

    /// The person says to go on after a pause.
    func goOn() async throws {
        let coordinator = tree.agents[0]
        var words = member(0)?.lastWords ?? session.lastWords
        // One that only waits or rests has nothing to say about it. The app would say that nothing was done.
        words.goOn(isAtWork: origins == nil && (!Self.isQuiet(coordinator) || coordinator.phase == .waiting && Self.unread(coordinator) > 0))
        member(0)?.lastWords = words
        session.lastWords = words
        resume(passing)
        // Threads may be at work without it, and nobody waits for what it says to a copy.
        if isAtWork(0), origins == nil { try await coordinatorEnds() }
    }

    /// Everybody's work ends: another team was chosen, or nothing may leave the device.
    func stopAll() {
        copies = []
        for member in members where member.isQueued { stopWaiting(member) }
        step(.stop)
    }

    /// The person stops the answer in the project's own conversation, and the workers that are part of it. Threads go on.
    func stopMain() { step(.stopOne(agent: 0)) }

    /// The person paused the project. Whoever is at work keeps where they are, and nobody begins.
    func hold() { step(.interrupt(why: .held)) }

    /// They resumed it.
    func letGo() { step(.resume(why: .held)) }

    /// The reasons to stand still that end when the person writes anywhere or says to go on. Their own hold does not.
    private var passing: [Pause] { goOnLifts().filter(treePauses(tree: tree).contains) }

    /// The device has a network again, so what waited for it goes on by itself.
    func reconnected() { if treePauses(tree: tree).contains(.offline) { resume([.offline]) } }

    /// The project is closed. Whoever is at work goes on when it is opened again and the person says so.
    func close() async {
        onHold = nil
        step(.interrupt(why: .closed))
        await pumping?.value
        // What the disk has not taken by now, the store goes on trying.
        isClosed = true
        later?.cancel()
    }

    /// The system ended the time in the background.
    func suspend() {
        wasSuspended = true
        step(.interrupt(why: .suspended))
    }

    /// Stop one session and everything it started. Other agents leave it alone until the person has spoken.
    func stop(_ id: UInt32) {
        guard let member = member(id) else { return }
        if member.isQueued { return stopWaiting(member) }
        let before = member.halt
        member.halt = .fresh
        if step(.stopOne(agent: id)) != .stopped { member.halt = before }
    }

    /// The words of a thread wait for a place no more. They stay in its conversation.
    private func stopWaiting(_ member: TeamMember) {
        enter(.setAside, member, in: tree)
        member.halt = .fresh
        member.arrived.removeAll { $0.kind == .person }
        Self.markInterrupted(&member.chat)
        change()
    }

    /// The line “Interrupted” stands where the work ended.
    private static func markInterrupted(_ chat: inout [ChatEntry]) {
        if let last = chat.lastIndex(where: { $0.modelLine == nil }) { chat[last].interrupted = true }
    }

    /// The person said something to an agent, and may want more of what they had stopped below it.
    private func spoke(to id: UInt32, _ words: String) {
        for member in sessions(of: id) where member.halt == .fresh { member.halt = .past }
        // What it can answer a question with, on their behalf.
        for member in members {
            for place in member.chat.indices where member.chat[place].question?.isOpen == true { member.chat[place].question?.hear(words, to: id) }
        }
    }

    /// The person's words for a thread, which is given its seat again when it had left it.
    /// While there is none, the words wait in the thread.
    func say(_ words: String, pictures: [Attachment] = [], to id: UInt32) {
        guard let member = member(id), member.role == .thread else { return }
        // The same words are refused here as in the project's own conversation.
        if let refusal = refusalOfRequest(words: words) {
            member.chat.append(ChatEntry(role: .problem, text: refusalWords(refusal: refusal)))
            return change()
        }
        let open = openQuestion(of: member)
        // The answer to its own question belongs nowhere else.
        if let open, open.choices?.contains(where: { $0.title == words }) == true { return answer(open.id, of: member, with: words) }
        let note = startsThreads ? "\n\n(From the app: The main conversation has a copy. This work stays here: go on with it.)" : ""
        let entry = ChatEntry(words, with: pictures, number: nextNumber())
        let aside = session.whereItIsSaid(to: view(of: member)).map { "\n\n(From the app: \($0))" } ?? ""
        tell(member, entry, "The person writes to you: \(ChatEntry.told(words, number: entry.number))\(aside)\(note)", pictures)
        if let open { settle(member, open.id, .personAnswered, answer: words) }
        guard startsThreads else { return }
        copies.append((member, entry))
        passOnCopies()
    }

    /// The number of what the person says or taps now, on the project's one count.
    private func nextNumber() -> UInt64? { session.document?.id == project ? session.document?.nextNumber() : nil }

    /// How many messages and choices of the person's were counted.
    private var said: UInt64 { app.about(project)?.said ?? 0 }

    /// The thread that took over the work of this one, where the person's words may belong by now.
    func takenOver(_ member: TeamMember) -> TeamMember? {
        guard member.role == .thread, case .offer(let other) = wordsIn(all: shelf, number: member.number) else { return nil }
        return session(numbered: other)
    }

    /// The threads with what the core needs to know of their links.
    private var shelf: [Shelved] {
        members.filter { $0.role == .thread }.map { Shelved(number: $0.number, isResolved: standing(of: $0) == .resolved, replacedBy: $0.replacedBy) }
    }

    /// Returns whether the links allow it.
    @discardableResult
    private func link(_ event: ShelfEvent, in shelf: [Shelved]) -> Bool {
        let step = shelfChanged(all: shelf, event: event)
        for member in members where member.role == .thread { member.replacedBy = step.all.first { $0.number == member.number }?.replacedBy }
        return step.isDone
    }

    /// The place of a session changes. `before` is the tree before the step that goes with it.
    private func enter(_ event: RecordEvent, _ member: TeamMember, in before: Tree) {
        let (wasResolved, shelf, old) = (member.aside?.isResolved == true, shelf, member.id)
        member.take(event, in: before)
        if member.id != old { for other in members where other.starter == old && other !== member { other.starter = member.id } }
        guard wasResolved, member.aside?.isResolved != true else { return }
        // What the person said before this asks for nothing any more.
        member.reopenedSince = said
        if member.role == .thread { link(.reopen(number: member.number), in: shelf) }
    }

    /// What the person says or does reaches a session, at once or as soon as it has a seat.
    /// `isWritten` is false when they passed on words that are not theirs, which nobody may quote as theirs.
    private func tell(_ member: TeamMember, _ entry: ChatEntry, _ words: String, _ pictures: [Attachment] = [], isWritten: Bool = true) {
        member.halt = nil
        spoke(to: member.id, isWritten ? entry.text : "")
        session.sent.keep(pictures, of: entry.id)
        session.savePictures(of: entry, in: project)
        member.chat.append(placed(entry, by: member))
        member.cause = entry.id
        member.changedAt = .now
        member.hasNews = newsAfter(had: hasNews(member), event: .written, isInFront: true)
        member.receive(.person, [["type": "text", "text": .string(words)]] + pictures.map(\.block))
        if let document = session.document, document.id == project {
            // As with a request to the assistant: what they hold is let go. It works where it did, so the screen stays.
            document.endGesture()
        }
        resume(passing)
        guard takesSeat(member) else {
            enter(.queued, member, in: tree)
            return change()
        }
        step(.said(to: member.id))
    }

    // MARK: - Questions

    /// The person takes one of the answers a session offers, or another one later. It counts whoever has the question.
    func answer(_ id: ChatEntry.ID, of member: TeamMember, with choice: String) {
        guard let entry = member.chat.first(where: { $0.id == id }), let question = entry.question, !question.isWithdrawn else { return }
        if question.isOpen {
            let number = nextNumber()
            tell(member, ChatEntry(role: .person, text: choice, answers: id, number: number, tapped: choice), "The person answers your question “\(entry.text)”: \(ChatEntry.told(choice, number: number))")
        } else {
            guard question.answer != choice else { return }
            let number = nextNumber()
            tell(
                member, ChatEntry(role: .person, text: "I decided otherwise. \(entry.text) \(choice)", number: number, tapped: choice),
                "The person decided otherwise about “\(entry.text)”: \(ChatEntry.told(choice, number: number)). Change what you did for the answer before."
            )
        }
        settle(member, id, .personAnswered, answer: choice)
    }

    /// The person lets an agent decide a question, or has it find the answer. `nil` stands for the main conversation.
    func pass(_ id: ChatEntry.ID, of member: TeamMember, to decider: TeamMember?) {
        guard let entry = member.chat.first(where: { $0.id == id }), entry.question?.isOpen == true else { return }
        let words = Self.request(entry, of: member, because: "The person gives you this question to decide.")
        if let decider {
            guard decider !== member else { return }
            let link = QuestionLink(session: member.number, title: member.title, entry: entry.id)
            tell(decider, ChatEntry(role: .person, text: entry.text, asks: link, forwarded: Forwarded(conversation: member.number, title: member.title, entry: entry.id)), words, isWritten: false)
            // While it waits for a place nobody is there who could answer, so the person still can.
            guard !decider.isQueued else { return }
        } else {
            let coordinator = coordinator(pick(for: .coordinator))
            if !isAttended, !session.isWorking, Self.isQuiet(tree.agents[0]) { readAside([]) }
            coordinator.receive(.question, words)
            resume(passing)
            step(.said(to: 0))
        }
        settle(member, id, .passed(by: .person, to: .agent(id: decider?.id ?? 0)))
    }

    /// A thread that the person gave a question to has its seat now, and so the question.
    private func takeQuestions(_ decider: TeamMember) {
        for entry in decider.chat.reversed().prefix(while: { $0.role == .person }) {
            guard let found = entry.asks.flatMap(question(at:)), found.entry.question?.isWithPerson == true else { continue }
            settle(found.session, found.entry.id, .passed(by: .person, to: .agent(id: decider.id)))
        }
    }

    /// A question as the agent reads it that is to answer it.
    private static func request(_ entry: ChatEntry, of member: TeamMember, because reason: String) -> String {
        let choices = (entry.choices ?? []).map { "\n- \($0.title)\($0.detail.map { ": \($0)" } ?? "")\($0.isAdvised == true ? " (it advises this)" : "")" }.joined()
        return """
        <question from="\(member.number)" title="\(member.title)">
        \(entry.text)\(entry.question?.why.map { "\nWhat it changes: \($0)" } ?? "")\(choices)
        </question>
        \(reason) Answer it with answer_question, for agent \(member.number). If you do not know, look it up or give it away with pass_question. If you end without either, the person gets it.
        """
    }

    /// The one place where a question changes. The person sees it in the main conversation too as soon as it is theirs.
    @discardableResult
    private func settle(_ member: TeamMember, _ id: ChatEntry.ID, _ event: QuestionEvent, answer: String? = nil, origin: Forwarded? = nil) -> QuestionEffect {
        guard let place = member.chat.firstIndex(where: { $0.id == id }), var question = member.chat[place].question else { return .refuse }
        let effect = question.take(event)
        guard effect != .refuse else { return effect }
        if let answer { (question.answer, question.answeredAt, question.origin) = (answer, .now, question.isInTheirWords ? origin : nil) }
        switch (question.state.phase, question.state.holder) {
        case (.byAgent(let agent), _), (.forPerson(let agent), _), (.open, .agent(let agent)): question.agent = name(of: agent)
        default: break
        }
        member.chat[place].question = question
        if question.isWithPerson { show(member.chat[place], of: member) }
        change()
        return effect
    }

    private func name(of id: UInt32) -> String { id == 0 ? session.document?.project.name ?? "The main conversation" : title(of: id) }

    /// Put a question of a session into the main conversation, once.
    private func show(_ entry: ChatEntry, of member: TeamMember) {
        guard let document = session.document, document.id == project, !document.project.chat.contains(where: { $0.asks?.entry == entry.id }) else { return }
        document.say(ChatEntry(role: .assistant, text: entry.text, author: entry.author, asks: QuestionLink(session: member.number, title: member.title, entry: entry.id)))
    }

    /// Whoever has a question and rests, waits or is gone will not answer it, so the person gets it.
    private func bringToPerson() {
        for member in members {
            guard let entry = openQuestion(of: member), case .agent(let id) = entry.question?.state.holder else { continue }
            if treeMayAnswer(tree: tree, id: id) { continue }
            settle(member, entry.id, .rested(id: id))
        }
    }

    private func dropQuestions(of member: TeamMember, but kept: ChatEntry.ID? = nil) {
        for entry in member.chat where entry.question?.isOpen == true && entry.id != kept { settle(member, entry.id, .dropped) }
    }

    /// Only a coordinator that can give work to a thread has a use for a copy.
    private var startsThreads: Bool { topology.roles.first.map { $0.starts & (1 << AgentRole.thread.rawValue) != 0 } ?? false }

    /// The coordinator reads what the person wrote in sessions, so that it can move work to where it belongs. The session
    /// answers them. While the coordinator is at work on a request this waits for the end of it.
    func passOnCopies() {
        guard !copies.isEmpty, !isAttended, !session.isWorking, session.document?.id == project else { return }
        let coordinator = coordinator(pick(for: .coordinator))
        if !isMainHalted {
            if Self.isQuiet(tree.agents[0]) { readAside(copies.map(\.session)) } else {
                guard origins != nil else { return }
                origins? += copies.map(\.session)
            }
            reading += copies.map { (session: $0.session, entry: $0.entry.id) }
        }
        for copy in copies {
            coordinator.receive(.copy, """
            <copy session="\(copy.session.number)" title="\(copy.session.title)">
            The person wrote this in “\(copy.session.title)”, which answers them and goes on with it. You get a copy so that you know.
            \(ChatEntry.told(copy.entry.text, number: copy.entry.number))
            </copy>
            Use no tool and end, unless they ask for something that “\(copy.session.title)” cannot do. The person does not see what you say then. Do not do the work yourself, and do not answer the person's question.
            """)
            // The words were said to the thread. One that the person stopped or that failed is not woken by them.
            step(.copied)
        }
        copies = []
    }

    private func readAside(_ sessions: [TeamMember]) {
        origins = sessions
        member(0)?.said = ""
        // From rest it begins with a new count.
        changesBefore = tree.agents[0].phase == .resting ? 0 : member(0)?.work.changes ?? 0
    }

    /// The coordinator has read a copy. What it did about it is written down in the project's own conversation.
    private func endAside() {
        guard origins != nil else { return }
        let titles = Set((origins ?? []).map(\.title)).sorted().map { "“\($0)”" }.joined(separator: " and ")
        (origins, reading) = (nil, [])
        let member = member(0)
        session.endAside(member?.said ?? "", otherwise: titles.isEmpty ? "I took care of a question." : "I passed on what you wrote in \(titles).", by: member?.pick.model, changed: (member?.work.changes ?? 0) > changesBefore)
    }

    /// What an attempt to resolve a thread meets. The core says it (`resolve_meets`).
    private func meets(_ who: Resolver, _ member: TeamMember) -> ResolveMeets {
        let unused = UInt64(max(0, Date.now.timeIntervalSince(max(member.changedAt, member.seenAt))))
        return resolveMeets(by: who, of: sessionResolving(tree: tree, record: member.record(in: tree), holder: holder(of: member), hasNews: hasNews(member), unused: unused))
    }

    /// The person is done with a thread, whatever it is doing.
    func resolve(_ member: TeamMember) { resolve(member, by: .person) }

    /// Work in it and below it ends in the same step, and questions of theirs go. `event` is the agent's own, where one asked.
    /// Returns what the tree said to it.
    @discardableResult
    private func resolve(_ member: TeamMember, by who: Resolver, with event: TreeEvent? = nil) -> Answer {
        guard case .resolves(_, let drops) = meets(who, member) else { return .ignored }
        let all = [member] + inside(member)
        if agent(member.id) != nil {
            let answer = step(event ?? .resolveOne(agent: member.id))
            guard answer == .released else { return answer }
        }
        for one in all {
            if drops { dropQuestions(of: one) }
            enter(.resolved, one, in: tree)
            one.aside?.isByPerson = who == .person ? true : nil
            one.aside?.isByTime = who == .time ? true : nil
            (one.trouble, one.hasNews) = (nil, false)
        }
        change()
        return .released
    }

    /// Threads that nobody used for a week are put with the resolved ones. The core says which. Nothing is lost: one goes on
    /// as soon as somebody writes to it.
    func resolveUnused() { for member in threads { resolve(member, by: .time) } }

    /// The person takes that back. It gets its seat again when somebody writes to it.
    func reopen(_ member: TeamMember) {
        enter(.opened, member, in: tree)
        // Used now, or it would be resolved again at once.
        member.seenAt = .now
        change()
    }

    /// The person has it open, or had until now.
    func saw(_ member: TeamMember) {
        let hadNews = hasNews(member)
        member.seenAt = .now
        member.hasNews = newsAfter(had: hadNews, event: .opened, isInFront: true)
        if hadNews { change() }
    }

    /// Something happened in it that the person may not have seen.
    private func news(_ event: NewsEvent, in member: TeamMember) {
        member.hasNews = newsAfter(had: hasNews(member), event: event, isInFront: app.isInFront(member, of: session))
    }

    /// The person says that an entry never makes room for a newer one, or that it may.
    func keep(_ entry: MemoryEntry, _ isKept: Bool) {
        guard let place = memory.firstIndex(where: { $0.id == entry.id }) else { return }
        memory[place].isKept = isKept ? true : nil
        change()
    }

    /// The person takes an entry out of the memory.
    func forget(_ entry: MemoryEntry) {
        memory.removeAll { $0.id == entry.id }
        change()
    }

    // MARK: - One step

    @discardableResult
    private func step(_ event: TreeEvent) -> Answer {
        noticeChanges()
        let before = tree
        let answer = take(event)
        follow(before, event)
        return answer
    }

    /// The tree takes an event, and with it the times of what it is owed.
    private func take(_ event: TreeEvent) -> Answer {
        let step = treeTimedStep(topology: topology, tree: tree, dues: dues, event: .tree(event: event))
        (tree, dues) = (step.next, step.dues)
        return step.answer
    }

    /// The clock runs while the agents do. Without it nothing would end what never answers.
    private func keepTime() {
        guard ticking == nil, tree.phase == .running, !isClosed else { return }
        ticking = Task { [weak self] in
            let clock = SuspendingClock()
            var last = clock.now
            while self?.isTimed == true {
                try? await Task.sleep(for: .seconds(1), clock: clock)
                let now = clock.now
                self?.tick(UInt32(clamping: Int((now - last) / .milliseconds(1))))
                last = now
            }
            self?.ticking = nil
        }
    }

    private var isTimed: Bool { tree.phase == .running && !isClosed }

    /// Time passed. The core names one answer after another that did not come in its time.
    private func tick(_ passed: UInt32) {
        var passed = passed
        while isTimed {
            let before = tree
            let step = treeTimedStep(topology: topology, tree: tree, dues: dues, event: .tick(passed: passed))
            dues = step.dues
            guard let late = step.late else { return }
            tree = step.next
            if let member = member(before.agents[Int(late.agent)].id) { missed(late.owed, by: member, since: jobs[Int(late.agent)]?.began ?? .now) }
            follow(before, nil)
            passed = 0
        }
    }

    /// The core went on without what the app owed this agent. It is told what it did not get, in place of it.
    private func missed(_ owed: Owed, by member: TeamMember, since began: Date) {
        log.error("An agent went on without \(String(describing: owed), privacy: .public), which took too long")
        switch owed {
        case .nothing, .timer: break
        case .reply: failed(member, URLError(.timedOut), picked: member.pick)
        case .check:
            let result = ModelCheck(verdict: .unchecked, text: lateCheck(), plain: lateCheckTold())
            member.finding = result
            (member.plain, member.eased) = (result.plain, "")
            note(for: member) { $0.checked(since: began, result) }
        case .tools:
            let calls = member.answer?.calls ?? []
            // They run one after another, so the first without a result is the one that did not end.
            let stuck = calls.first { member.results[$0.id] == nil }?.id
            for call in calls where member.results[call.id] == nil {
                let words = lateTool(hasBegun: call.id == stuck)
                member.results[call.id] = .failure(words)
                if call.id == stuck { note(for: member) { $0.finish(call: call.id, as: "Stopped a step that took too long", .failed(words)) } }
            }
            handIn(calls.map { (member.results[$0.id] ?? .failure("It did not run.")).message(for: $0) }, of: member)
        }
    }

    /// The model changed since the last event, by whomever. It is told first, so that no measurement of the model before
    /// clears the change.
    private func noticeChanges() {
        guard let document = session.document, document.id == project else { return }
        var copies: Set<UInt32> = []
        for member in members {
            guard let agent = agent(member.id), let revision = document.openPage(in: view(of: member))?.revision else { continue }
            if revision != revisions[view(of: member), default: 1] { copies.insert(agent.variant) }
        }
        for member in members { if let page = document.openPage(in: view(of: member)) { revisions[page.view] = page.revision } }
        for copy in copies.sorted() { _ = take(.landed(copy: copy)) }
    }

    /// What a step means for the app's side of each agent.
    private func follow(_ before: Tree, _ event: TreeEvent?) {
        defer { isReportAside = false }
        var changed: [UInt32] = []
        for (seat, old) in before.agents.enumerated() where old.phase != .free {
            let new = tree.agents[seat]
            let (did, does) = (old.phase != .resting, new.phase != .resting && new.phase != .free)
            if did, !does, old.id != 0, let member = member(old.id), member.work.changes > 0 || member.hasChangedBelow { changed.append(member.starter) }
            // A thread that is resolved at its work leaves with it broken off.
            let outcome = new.phase == .free && old.durable ? .stopped : new.outcome
            if did, !does { ended(old, as: outcome, before) } else if !did, does, let member = member(old.id) {
                member.forget()
                // What it was woken by may be written down already.
                member.log = member.log ?? WorkLog()
            }
            if new.phase == .free, let member = member(old.id) {
                // A worker leaves with its work, and the seat says how that ended.
                if did, !old.durable { member.aside = .init(outcome: outcome, reports: old.reports, isResolved: false) } else { enter(.setAside, member, in: before) }
                member.forget()
                forgetOldWorkers()
            }
        }
        // After those that this wakes have begun anew.
        for id in changed { member(id)?.hasChangedBelow = true }
        // A request that is void ends now. Its answer would be ignored anyway.
        for (seat, job) in jobs where tree.phase != .running || tree.agents[seat].ticket != job.ticket {
            job.task.cancel()
            jobs[seat] = nil
        }
        let (did, does) = (!Self.isQuiet(before.agents[0]), !Self.isQuiet(tree.agents[0]))
        if did, !does { endAside() }
        bringToPerson()
        let hasNews = Self.unread(tree.agents[0]) > Self.unread(before.agents[0])
        // A copy of what the person wrote in a thread is no news for them either.
        switch coordinatorWakes(
            isAttended: isAttended, wasAsked: event == .said(to: 0) || event == .copied, wasQuiet: !did, isQuiet: !does, isAside: origins != nil, hasNews: hasNews,
            isNewsAside: isReportAside
        ) {
        case .nothing: break
        case .aside: readAside([])
        case .toPerson:
            guard let onWake else { break }
            (isAttended, origins, reading) = (true, nil, [])
            member(0)?.lastWords = .woken
            onWake()
        }
        if did, !does, !isAttended, tree.agents[0].outcome == .failed, let trouble = member(0)?.trouble { onFail?(trouble) }
        change()
        seatWaiting()
    }

    private static func isQuiet(_ agent: Agent) -> Bool { RevZeroCore.isQuiet(phase: agent.phase) }

    /// Words and reports that have arrived for an agent, and that it has not answered.
    private static func unread(_ agent: Agent) -> Int { Int(agent.inbox) + Int(agent.carries) }

    /// The work of an agent is over. Its starter gets the report when the core says that it hears of it.
    private func ended(_ old: Agent, as outcome: Outcome, _ before: Tree) {
        guard let member = member(old.id) else { return }
        let parent = Int(old.parent)
        let asking = outcome == .asked ? member.asking : nil
        if old.id != 0, outcome == .done, let last = member.lastWords.said(isLast: true, of: member.log, in: self) { member.said = last.words }
        member.trouble = trouble(outcome, member)
        let words = [member.said, asking?.text ?? ""].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let isHeard = old.id != 0 && Self.unread(tree.agents[parent]) > Self.unread(before.agents[parent])
        if isHeard, let starter = self.member(tree.agents[parent].id) {
            let kind = outcome == .asked ? Passed.Kind.question : .report
            note(for: member) { $0.pass(Passed(kind: kind, isSent: true, other: starter.number, title: starter.title)) }
            note(for: starter) { $0.pass(Passed(kind: kind, isSent: false, other: member.number, title: member.title, text: words)) }
            // The person sees a question by itself, so what the coordinator says to it is worth showing only when it did something.
            if starter.id == 0 { isReportAside = member.isToldAside || asking != nil }
        }
        if isHeard { member.isToldAside = false }
        var question: ChatEntry?
        if old.id != 0 {
            var work = member.log?.closed
            // What the person saw it say before it was stopped stays.
            let half = outcome == .stopped ? member.pen.now.half : nil
            let said = half ?? member.said
            if !said.isEmpty {
                member.chat.append(placed(ChatEntry(id: member.pen.close(as: said), role: .assistant, text: said, author: half == nil ? member.speaker ?? member.pick.model : member.flight ?? member.pick.model, work: work), by: member))
                work = nil
            }
            member.pen.drop()
            if let asking, let place = member.chat.lastIndex(where: { $0.question?.isOpen == true && $0.text == asking.text }) {
                // Asked again after other words, it is still the same question, and whoever has it keeps it.
                question = member.chat.remove(at: place)
            } else if let asking {
                question = asking.entry(from: old.id, toldTo: isHeard ? tree.agents[parent].id : nil, by: member.speaker ?? member.pick.model, work: work)
                work = nil
            }
            // One that ends without an answer to what it asked has no more use for it.
            if questionsLapse(outcome: outcome) { dropQuestions(of: member) }
            if var question {
                if case .agent(let id) = question.question?.state.holder { question.question?.agent = name(of: id) }
                member.chat.append(question)
                if question.question?.isWithPerson == true { show(question, of: member) }
            }
            if let work, let last = member.chat.indices.last { member.chat[last].work = work }
            member.log = nil
            if outcome == .stopped { Self.markInterrupted(&member.chat) }
            if !member.tasks.isEmpty, member.tasksPlace == nil { member.tasksPlace = member.chat.last?.id }
        }
        if isHeard, let starter = self.member(tree.agents[parent].id) {
            let asked = question.map { question in
                let isWithPerson = question.question?.isWithPerson != false
                return EndingQuestion(
                    words: isWithPerson ? question.questionInWords : Self.request(question, of: member, because: "You may know the answer."), isWithPerson: isWithPerson
                )
            }
            starter.receive(outcome == .asked ? .question : .report, agentReport(ended: EndedAgent(
                number: member.number, title: member.title, said: member.said, outcome: outcome, isHalted: member.halt != nil,
                fault: member.finding?.words ?? member.plain, eased: member.eased, question: asked, hasVariant: member.variant?.view != nil
            )))
        }
        // No answer was taken to what its request carried, so that waits with the rest for the person's next words. Theirs
        // are in the conversation. Every other end comes after all was read.
        member.arrived = [.stopped, .failed].contains(outcome) ? (member.carried + member.arrived).filter { $0.kind != .person } : []
        member.carried = []
        member.flight = nil
        // They know of what they stopped themselves.
        if old.id != 0, outcome != .stopped { news(outcome == .asked ? .asked : [.failed, .gaveUp, .declined].contains(outcome) ? .failed : .turnEnded, in: member) }
        member.progress = ""
        member.changedAt = .now
        // What it still asks the scene for does not land.
        if old.id != 0, let document = session.document, document.id == project { document.seat(old.id, named: member.title, in: nil) }
        // What the coordinator said last is asked for by whoever waits for its end.
        if old.id != 0 { member.forget() }
    }

    /// For the person, when an agent did not simply finish.
    private func trouble(_ outcome: Outcome, _ member: TeamMember) -> AnswerFailure? {
        switch endingTold(outcome: outcome, hasEased: !member.eased.isEmpty) {
        case .nothing: return nil
        case .eased: return AnswerFailure(told: member.eased)
        case .flaw: return AnswerFailure(told: member.plain.isEmpty ? "One thing is still not right." : member.plain)
        case .gaveUp: return AnswerFailure("The assistant could not get this right. Try describing it another way.")
        case .declined: return AnswerFailure("The assistant declined this request.", hasOther: true)
        case .noAnswer:
            let model = member.unanswered ?? member.pick.model
            guard let error = member.failure else { return AnswerFailure("\(app.models.name(of: model)) did not answer.", hasOther: true) }
            return AnswerFailure(error, of: model, called: app.models.name(of: model))
        }
    }

    /// Who stands in another way than when the person was told last. The core says whether they hear of it outside the app.
    private func tellOfStandings() {
        guard let document = session.document, document.id == project else { return }
        for member in members where member.role == .thread {
            let now = standing(of: member)
            guard let before = stood.updateValue(now, forKey: member.number), before != now else { continue }
            if now == .open(status: .working) { app.notices.goesOn(project, member.number) } else { app.tell(of: member, now, status(of: member), in: document.about) }
        }
    }

    private func change() {
        guard !isClosed else { return }
        tellOfStandings()
        isDirty = true
        guard pumping == nil else { return }
        pumping = Task {
            while isDirty {
                isDirty = false
                var isWritten = true
                do { try await app.store.save(record, of: project) } catch {
                    isWritten = false
                    waitForDisk(error)
                }
                if agentsGoOn(isWritten: isWritten, hasNewer: isDirty) { giveWhatIsOwed() }
            }
            pumping = nil
            let rests = runRests(phase: tree.phase, isAttended: isAttended, isMainAtWork: isAtWork(0), isMainFree: isFree, isAway: isAway)
            if rests.isOver { onRest?() }
            guard rests.letsGo else { return }
            let watching = watchers
            watchers = []
            for watcher in watching { watcher.resume() }
            if rests.tellsWhy { onHold?(cause) }
        }
    }

    /// The disk refused what the agents are at. The store tries again, and they go on from there when it is written.
    private func waitForDisk(_ error: any Error) {
        guard later == nil else { return }
        app.problem = "What the agents did could not be saved yet: \(message(for: error)) Rev0 keeps it and tries again. Leave the app open until there is room."
        later = Task { [weak self, store = app.store, project] in
            await store.written(.agents(project))
            guard let self, !isClosed else { return }
            later = nil
            change()
        }
    }

    private var record: TeamRecord {
        if let view = session.view, session.document?.id == project { member(0)?.view = view }
        return TeamRecord(tree: tree, topology: topology, members: members.map { $0.record(in: reading(of: $0)) }, notes: memory)
    }

    /// The view that an agent works in as it stands. `nil` when it has read nothing of it, or the project was closed.
    private func reading(of member: TeamMember) -> ModelPage.Reading? {
        guard !member.messages.isEmpty, let document = session.document, document.id == project else { return nil }
        return document.openPage(in: view(of: member))?.now
    }

    /// The one place where work begins.
    private func giveWhatIsOwed() {
        keepTime()
        for (seat, owed) in treeOwes(tree: tree).enumerated() where owed != .nothing && jobs[seat] == nil {
            let agent = tree.agents[seat]
            guard let member = member(agent.id) else {
                log.fault("An agent in a seat is not known")
                continue
            }
            jobs[seat] = Job(ticket: agent.ticket, task: Task { await perform(owed, for: member, in: UInt8(seat), agent.ticket) })
        }
    }

    private func isCurrent(_ seat: UInt8, _ ticket: UInt32) -> Bool { tree.phase == .running && tree.agents[Int(seat)].ticket == ticket }

    /// Whoever was started by another works for the message that the first of them was started for.
    private func author(for member: TeamMember) -> SceneAuthor? {
        guard let document = session.document else { return nil }
        let name = member.id == 0 ? SceneAuthor.assistant : member.title
        if member.id != 0, let cause = member.cause { return SceneAuthor(name: name, request: cause, number: member.id) }
        var first = member
        // Nobody is started by one that came later.
        while first.id != 0, !document.project.chat.contains(where: { $0.id == first.request }), let starter = self.member(first.starter), starter.id < first.id {
            first = starter
        }
        guard let request = first.id == 0 ? document.newestRequest : first.request else { return nil }
        return SceneAuthor(name: name, request: request, number: member.id)
    }

    private func perform(_ owed: Owed, for member: TeamMember, in seat: UInt8, _ ticket: UInt32) async {
        switch owed {
        case .nothing: break
        case .reply: await ask(member, seat, ticket)
        case .tools: await runTools(of: member, seat, ticket)
        case .check:
            say("Checking the model", for: member)
            let start = Date.now
            var work = member.work
            let result = await app.check(&work, of: session.document, isShared: member.hasChangedBelow)
            guard isCurrent(seat, ticket) else { return }
            member.work = work
            set(work.view, of: member)
            member.finding = result.verdict == .sound ? nil : result
            (member.plain, member.eased) = (result.problem, result.eased)
            note(for: member) { $0.checked(since: start, result) }
            step(.checked(agent: seat, ticket: ticket, verdict: result.verdict))
        case .timer:
            let tries = tree.agents[Int(seat)].retries
            do { try await Task.sleep(for: .seconds(secondsUntilRetry(tries: tries))) } catch { return }
            step(.timerFired(agent: seat, ticket: ticket))
        }
    }

    // MARK: - Asking a model

    private func ask(_ member: TeamMember, _ seat: UInt8, _ ticket: UInt32) async {
        switch beforeAsking(hasQuestion: member.id == 0 && member.asking != nil, hasArrived: !member.arrived.isEmpty, hasFault: member.finding != nil) {
        case .ask: break
        case .end:
            member.messages.append(["role": "assistant", "content": [["type": "text", "text": "I have asked the person."]]])
            member.carried = []
            step(.reply(agent: seat, ticket: ticket, ending: .done))
            return
        case .withdraw:
            member.asking = nil
            session.ask(nil)
            member.receive(.app, "(From the app: This came before the person saw your question. If you still need the answer, ask again.)")
        }
        say(member.finding == nil ? "Thinking" : "Correcting the model", for: member)
        // The person chose a model on this device since the work began, and was told that nothing leaves it.
        guard !app.models.isPrivate(app.content.pack, in: app.about(project)) else { return pause(.modelPaused, for: TeamError.keptHere) }
        // Also when somebody begins to wait for it in the middle of this answer: it is asked again for them.
        let isAside = origins != nil
        if !member.arrived.isEmpty {
            if member.id != 0 || isAsked { member.lastWords.beAsked() } else { member.lastWords.hearNews() }
            if member.id == 0 { isAsked = false }
        }
        if member.id == 0, !isAside {
            if !member.arrived.isEmpty { onRead?(member.messages.last?["role"]?.string == "assistant") }
            onText?(nil)
        }
        if member.id != 0 { member.pen.renew() }
        // Another model counts from the next request on, also in the middle of a turn.
        sends(member)
        await compose(for: member)
        guard isCurrent(seat, ticket) else { return }
        let hears: @MainActor @Sendable (String) -> Void = { [weak self] text in
            guard let self else { return }
            // The person sees a session write, whoever it works for.
            guard member.id == 0 else { return member.pen.write(text) }
            guard !isAside else { return }
            spoken += text
            onText?(text)
        }
        do {
            let asking = Task { [session, topology] in
                try await session.ask(for: member, in: topology, onText: hears)
            }
            if member.id == 0 { (speaking, spoken, isBrokenOff) = (asking, "", false) }
            defer { if member.id == 0, speaking == asking { speaking = nil } }
            let reply = try await withTaskCancellationHandler { try await asking.value } onCancel: { asking.cancel() }
            guard isCurrent(seat, ticket) else { return }
            answered(member)
            take(reply, for: member, seat, ticket)
        } catch {
            guard isCurrent(seat, ticket) else { return }
            guard member.id != 0 || !isBrokenOff else {
                isBrokenOff = false
                // To the core this is an answer like any other: words have arrived, so the coordinator is asked again.
                answered(member)
                let half = spoken.trimmingCharacters(in: .whitespacesAndNewlines)
                if !half.isEmpty { member.messages.append(["role": "assistant", "content": [["type": "text", "text": .string(half)]]]) }
                step(.reply(agent: seat, ticket: ticket, ending: .done))
                return
            }
            fail(error, for: member, seat, ticket)
        }
    }

    /// Put what has arrived into the request.
    private func compose(for member: TeamMember) async {
        if member.messages.isEmpty {
            var work = TurnWork(base: 0, seen: [:], own: member.work.own)
            work.view = view(of: member)
            let now = await session.reading(for: &work)
            let start = session.opening(for: member, on: now)
            member.messages = start.earlier + [["role": "user", "content": .array(start.blocks + member.arrived.flatMap(\.blocks))]]
            // It has read the model as it is now.
            if start.showsModel, let now {
                work.saw(now, withText: !roleLeads(topology: topology, role: member.role.rawValue))
                member.work = work
                set(work.view, of: member)
            }
            carry(member)
            return
        }
        // Its work ended with an answer whose tools did not run, and then went on for words that had arrived.
        if let calls = member.answer?.calls, !calls.isEmpty {
            member.messages.append(["role": "user", "content": .array(calls.map { ToolResult.failure("It did not run.").message(for: $0) })])
            member.answer = nil
        }
        let answers = member.messages.last?["role"]?.string == "assistant"
        if answers, let finding = member.finding { member.messages.append(finding.message(isLeading: roleLeads(topology: topology, role: member.role.rawValue))) }
        member.finding = nil
        if !member.arrived.isEmpty {
            if case .object(var last) = member.messages.last, last["role"]?.string == "user", case .array(let blocks) = last["content"] {
                last["content"] = .array(blocks + member.arrived.flatMap(\.blocks))
                member.messages[member.messages.count - 1] = .object(last)
            } else {
                member.messages.append(["role": "user", "content": .array(member.arrived.flatMap(\.blocks))])
            }
            carry(member)
        } else if member.messages.last?["role"]?.string == "assistant" {
            member.messages.append(["role": "user", "content": [["type": "text", "text": "(From the app:) Go on, in smaller steps."]]])
        }
    }

    /// What has arrived is in the request now. It stays at hand until an answer is taken.
    private func carry(_ member: TeamMember) { (member.carried, member.arrived) = (member.carried + member.arrived, []) }

    private func take(_ reply: Reply, for member: TeamMember, _ seat: UInt8, _ ticket: UInt32) {
        let ending = answerEnding(reason: reply.stopReason)
        member.messages.append(reply.message)
        if !reply.text.isEmpty { member.said = reply.text }
        member.lastWords.hear(reply)
        if ending == .done, owesWords(member, isLast: member.id != 0 || isLast) {
            // To the core this is an answer whose tools have nothing to do: the model is asked again.
            member.lastWords.ask()
            member.messages.append(["role": "user", "content": [LastWords.request]])
            (member.answer, member.results, member.running) = (nil, [:], [:])
            step(.reply(agent: seat, ticket: ticket, ending: .tools))
            return
        }
        (member.answer, member.results, member.running) = (ending == .tools || ending == .cutOff || !reply.calls.isEmpty ? reply : nil, [:], [:])
        step(.reply(agent: seat, ticket: ticket, ending: ending))
    }

    // MARK: - Which model

    /// What the project says about models.
    private var choices: ProjectChoice { app.models.choices(app.content.pack, in: app.about(project)) }

    /// Whether an agent of this role has a model of its own from its start (`keeps_own_model`).
    private func keepsOwn(_ role: AgentRole, startedBy starter: UInt32) -> Bool {
        keepsOwnModel(isThread: role == .thread, isWorker: role == .worker, byCoordinator: starter == 0)
    }
    func choosesModel(_ member: TeamMember) -> Bool { member.id != 0 && keepsOwn(member.role, startedBy: member.starter) }
    /// Every agent with a model of its own.
    var choosers: [TeamMember] { members.filter(choosesModel) }

    /// The one whose model counts for an agent: itself, or the nearest above it that has one. `nil` is the coordinator.
    private func chooser(of member: TeamMember) -> TeamMember? { choosesModel(member) ? member : member.id == 0 ? nil : path(to: member).last(where: choosesModel) }

    /// The thread whose own or whose worker's work this is. `nil` is the project's own conversation.
    func surface(of member: TeamMember) -> TeamMember? {
        member.role == .thread ? member : member.id == 0 ? nil : path(to: member).last { $0.role == .thread }
    }

    /// The person puts the card of a thread away. What failed stays so, and the card stands in the conversation. What is only
    /// told goes.
    func fold(_ member: TeamMember) {
        guard member.trouble?.waits != true else { return member.isFolded = true }
        member.trouble = nil
        change()
    }

    /// The coordinator's last failure is over.
    func forgetTrouble() {
        guard let member = member(0), member.trouble != nil else { return }
        member.trouble = nil
        change()
    }

    private func choice(of member: TeamMember) -> ThreadChoice {
        var choice = chooser(of: member)?.ownChoice ?? threadChoiceInitial()
        choice.flight = member.flight
        return choice
    }

    /// The model that an agent asks next, and whose choice it is. An empty name is Auto.
    func modelNow(of member: TeamMember?) -> ChoiceNow { choiceNow(project: choices, thread: member.map(choice) ?? threadChoiceInitial()) }

    /// The same as the person reads it.
    func modelTitle(of member: TeamMember?) -> String {
        let now = modelNow(of: member)
        return now.from == .only ? "Only \(app.models.title(of: now.model))" : app.models.title(of: now.model)
    }

    /// Nothing may leave the device.
    private var isLocal: Bool { app.models.isPrivate(app.content.pack, in: app.about(project)) }

    /// One step of the request under way, as the core keeps it (`flight_named`).
    private func flies(_ member: TeamMember, _ event: FlightMeets) -> FlightNamed {
        let named = flightNamed(project: choices, thread: choice(of: member), event: event)
        member.flight = named.thread.flight
        return named
    }

    /// A request is about to go. Under Auto the app picks for a new turn and stays with that, and otherwise the choice counts.
    private func sends(_ member: TeamMember) {
        let picked = member.messages.isEmpty || !modelNow(of: member).model.isEmpty ? pick(for: member) : member.pick
        let model = flies(member, .sent(picked: picked.model, isLocal: isLocal)).asks ?? picked.model
        member.pick = ModelPick(model: model, effort: app.models.accepted(picked.effort, by: model, app.content.pack))
        member.trouble = nil
    }

    private func answered(_ member: TeamMember) {
        member.speaker = flies(member, .answered).madeBy ?? member.pick.model
        app.models.answered(member.speaker ?? member.pick.model)
        member.carried = []
    }

    /// Returns whether the next request would go to another model.
    @discardableResult
    private func failed(_ member: TeamMember, _ error: any Error, picked: ModelPick) -> Bool {
        let named = flies(member, .failed(picked: picked.model, isLocal: isLocal))
        (member.failure, member.unanswered) = (error, named.failed)
        return named.goesElsewhere
    }

    /// The person has chosen another model on the card of one of them. Each thread whose own model did not answer, and that
    /// has another one in force now, goes on too.
    func goOnElsewhere(but asked: TeamMember? = nil) {
        for member in threads where member !== asked && member.trouble?.hasOther == true && standing(of: member) == .open(status: .failed) {
            let now = modelNow(of: member).model
            if now != member.trouble?.model ?? now { say("Go on.", to: member.id) }
        }
    }

    /// Whether the model of an agent whose turn is about to end is asked for words first.
    private func owesWords(_ member: TeamMember, isLast: Bool) -> Bool {
        isAskedForWords(
            closing: member.lastWords.end(isLast: isLast), hasArrived: !member.arrived.isEmpty, isMain: member.id == 0, isAttended: isAttended,
            isAside: origins != nil
        )
    }

    /// Nobody beside the coordinator is at work, so nothing more will come in.
    var isLast: Bool { !members.contains { $0.id != 0 && isAtWork($0.id) } }

    /// Why no answer came, in the core's terms. What stands in everybody's way pauses all of them.
    private func fail(_ error: any Error, for member: TeamMember, _ seat: UInt8, _ ticket: UInt32) {
        // A line that broke is sent again. Only without any network does the work wait, until the device says that it is back.
        let met = error.answerFault
        let fault = met == .line(isOffline: true) && app.deviceModels.isConnected ? .line(isOffline: false) : met
        // Another model takes over only while this one has said nothing.
        let hasAnswered = member.messages.contains { $0["role"]?.string == "assistant" && $0["content"]?.array?.contains { $0["type"]?.string != "text" } == true }
        app.models.rest(member.flight ?? member.pick.model, after: error)
        // The person's choice is never changed behind their back.
        let isChosen = !modelNow(of: member).model.isEmpty
        if getsAnotherModel(hasFailed: modelFailed(fault: fault), isChosen: isChosen, hasAnswered: hasAnswered) { member.pick = pick(for: member) }
        let goesElsewhere = failed(member, error, picked: member.pick)
        switch faultMeets(fault: fault, isAway: app.away.isAway, hasAnswered: hasAnswered, goesElsewhere: goesElsewhere) {
        case .one(let failure):
            step(.failed(agent: seat, ticket: ticket, failure: failure))
        case .all(let why):
            pause(why, for: error)
            guard why == .suspended else { return }
            isAway = true
            Task {
                try? await app.away.untilBack()
                isAway = false
                resume([.suspended])
            }
        }
    }

    private func pause(_ why: Pause, for error: any Error) {
        obstacle = error
        step(.interrupt(why: why))
    }

    private func resume(_ reasons: [Pause]) {
        for why in reasons { step(.resume(why: why)) }
        if treePauses(tree: tree).isEmpty {
            (obstacle, wasSuspended) = (nil, false)
            onFree?()
            if isAtWork(0), !isAttended, origins == nil, !session.isWorking { onUnattended?() }
        }
        seatWaiting()
    }

    // MARK: - Tools

    private func runTools(of member: TeamMember, _ seat: UInt8, _ ticket: UInt32) async {
        let calls = member.answer?.calls ?? []
        for call in calls where member.results[call.id] == nil {
            let before = (changes: member.work.changes, drafts: member.work.drafts)
            let result: ToolResult
            if let tool = TeamTool(calledAs: call.name) {
                await placeIsFree(for: tool, call.input ?? [:], by: member, seat, ticket)
                guard isCurrent(seat, ticket) else { return }
                let detail = tool.detail(of: call.input)
                let named = addressed(by: call.input?["agent"])
                let other = named.map { $0.id == 0 ? self.name(of: 0) : $0.title } ?? (tool == .switchModel && member.id != 0 ? member.title : nil)
                if let words = tool.words(for: call.input, as: word, about: other) { note(for: member) { $0.begin(words, detail, session: named?.number, call: call.id) } }
                result = tool == .chooseVariant ? await choose(call.input ?? [:], by: member, seat, ticket) : tool == .switchModel ? switchModel(call.input ?? [:], by: member, seat, ticket) : run(tool, call.input ?? [:], by: member, seat, ticket)
                if let words = tool.words(for: call.input, as: word, about: other, failed: result.failed) {
                    let started = tool == .startAgent && !result.failed ? members.last?.number : nil
                    note(for: member) { $0.finish(call: call.id, as: words, result.failed ? .failed(result.text) : .done, session: started) }
                }
                if tool == .messageAgent, result.failed, let detail, named !== member {
                    note(for: member) { $0.pass(Passed(kind: .lost, isSent: true, other: named?.number ?? .max, title: named?.title ?? "", text: detail)) }
                }
                // A question ends the turn.
                guard isCurrent(seat, ticket) else { return }
                member.results[call.id] = result
            } else {
                guard let ran = await run(call, by: member, seat, ticket) else { return }
                result = ran
            }
            if member.work.changes != before.changes {
                member.lastWords.hasChanged = true
                if member.id != 0 { news(.landed, in: member) }
            }
            // Tests that ran may have put right what the last check found.
            let isReopened = result.ranTests && agent(member.id).map { testsReopen(verdict: $0.turn.verdict) } == true
            step(.toolResult(agent: seat, ticket: ticket, failed: result.failed, changed: (member.work.changes, member.work.drafts) != before || isReopened))
        }
        guard isCurrent(seat, ticket) else { return }
        var results = calls.map { (member.results[$0.id] ?? .failure("It did not run.")).message(for: $0) }
        var rests = calls.contains { $0.name == TeamTool.wait.rawValue }
        // The person's request is over when the coordinator only waits for threads.
        if rests, member.id == 0, !isWaitingForWorkers, owesWords(member, isLast: false) {
            member.lastWords.ask()
            results.append(LastWords.request)
            rests = false
        }
        handIn(results, of: member)
        if let document = session.document, document.id != project {
            // The coordinator went on to another project, and takes its turn there.
            moved = member.messages
            stopAll()
            return
        }
        step(.toolsDone(agent: seat, ticket: ticket, wait: rests))
    }

    /// The results go to the model with its next request.
    private func handIn(_ results: [JSONValue], of member: TeamMember) {
        if !results.isEmpty { member.messages.append(["role": "user", "content": .array(results)]) }
        (member.answer, member.results, member.running) = (nil, [:], [:])
    }

    /// One of the assistant's own tools. It finishes also when its agent is stopped, so a change is whole or not made, and
    /// is not run a second time when the agent goes on. Returns `nil` when nobody waits for it any more.
    private func run(_ call: ToolCall, by member: TeamMember, _ seat: UInt8, _ ticket: UInt32) async -> ToolResult? {
        guard let tool = AgentTool(rawValue: call.name) else { return keep(.failure("There is no tool named \(call.name)."), of: call, for: member) }
        let sees = app.models.canSee(member.pick.model)
        // Somebody may have begun or ended since it was told what it has.
        guard [hasOthers, !hasOthers].contains(where: { AgentTool.offered(to: member.role, in: topology, sees: sees, others: $0, tests: app.tests != nil, circuit: true).contains(tool) }),
              treeAllows(topology: topology, tree: tree, agent: seat, ticket: ticket, needs: toolNeeds(tool: tool.kind))
        else { return keep(.failure(Denial.notPermitted.words), of: call, for: member) }
        if tool == .createProject || tool == .openProject, tree.agents.dropFirst().contains(where: { $0.phase != .free && $0.phase != .resting }) {
            return keep(.failure("Other agents are at work in this project. Wait for them."), of: call, for: member)
        }
        say(tool.progress, for: member)
        note(for: member) { $0.begin(tool.progress, tool.detail(of: call.input), isCode: tool.showsCode, call: call.id) }
        let isPutDown: @MainActor () -> Bool = { [weak self] in
            guard let self else { return true }
            return !treeAllows(topology: topology, tree: tree, agent: seat, ticket: ticket, needs: toolNeeds(tool: tool.kind))
        }
        let see: @MainActor (TakenPicture) async -> Void = { [weak self, weak member] taken in
            if let self, let member { await self.see(taken, in: call.id, by: member) }
        }
        let task = member.running[call.id] ?? Task {
            let began = member.work
            var work = began
            if work.view.isEmpty { work.view = view(of: member) }
            work.author = author(for: member)
            work.isPutDown = isPutDown
            work.see = see
            work.isAlone = !members.contains { $0.id != member.id && isAtWork($0.id) }
            let result = await run(call, tool, by: member, work: &work)
            // An agent that was stopped and asked something new meanwhile was shown the model anew. This saw another one.
            // It may have been sent to another idea meanwhile.
            if member.running[call.id] != nil, member.work.view == began.view {
                member.work = work
                set(work.view, of: member)
            } else { member.work.own += work.own(since: began)
            }
            if let document = session.document, document.id == project, let now = document.openPage(in: work.view)?.now {
                member.recollection.take(result, work, since: began, in: now)
            }
            var picture: UUID?
            if let image = result.image, log(of: member)?.hasSeen(in: call.id) != true { picture = await app.store.keep(picture: image, of: project) }
            let end = result.end(of: tool)
            note(for: member) { $0.finish(call: call.id, as: end.words, end.how, picture: picture, sight: result.sight, detail: result.told?.words) }
            return keep(result, of: call, for: member)
        }
        member.running[call.id] = task
        let result = await task.value
        return isCurrent(seat, ticket) ? result : nil
    }

    // MARK: - Variants of their own

    /// Run a tool where its agent works. A thread with a variant of its own gets the idea for it with its first change, so
    /// that one which only answers leaves nothing behind.
    private func run(_ call: ToolCall, _ tool: AgentTool, by member: TeamMember, work: inout TurnWork) async -> ToolResult {
        if tool.isLook, let named = call.input?["variant"], addressed(by: named) !== member {
            // It looks at somebody else's, and goes on where it was.
            guard let other = addressed(by: named), let view = other.variant?.view else { return .failure("There is no such variant, or nothing in it was changed yet.") }
            var aside = TurnWork(base: 0, isBrief: work.isBrief, isPutDown: work.isPutDown)
            aside.view = view
            return await app.run(call, work: &aside, in: session)
        }
        guard member.variant != nil else { return await app.run(call, work: &work, in: session) }
        let changes = toolNeeds(tool: tool.kind) & permissionBit(permission: .change) != 0
        var isStarted = await hasVariant(member)
        var name: String?
        // When the one it worked in was used or put away it hears of that first, and nothing is changed.
        if changes, !isStarted, work.view != member.variant?.view {
            guard app.makesVariants(in: session.document) else { return .failure("\(variantsAreOff) Your own was not started, so nothing was changed. Report that.") }
            name = await beginVariant(for: member, work: &work)
            guard name != nil else { return .failure(work.isStopped ? AgentTool.stopped : "Your variant could not be started, so nothing was changed. Try it again.") }
            isStarted = true
        }
        work.isOnlyReading = !isStarted
        var result = await app.run(call, work: &work, in: session)
        if let name { result.text = "(From the app: You work in your own variant now, the idea “\(name)”. The main model stays as it is.)\n\(result.text)" }
        return result
    }

    /// Whether the idea that is this thread's own is still open.
    private func hasVariant(_ member: TeamMember) async -> Bool {
        guard let view = member.variant?.view, let document = session.document, document.id == project else { return false }
        return await document.page(in: view)?.view == view
    }

    /// Start the idea from the version that the thread has read. The result is its name.
    private func beginVariant(for member: TeamMember, work: inout TurnWork) async -> String? {
        guard let document = session.document, document.id == project, let request = work.author?.request, !work.isStopped else { return nil }
        let name = freeName(name: member.title, taken: await document.past().views.compactMap(\.name))
        // After the app was closed it knows no version, but what it had read by itself.
        var known: Known?
        if work.version.isEmpty, let before = await document.page(in: work.view)?.read() {
            work.recalls(before)
            known = work.known(in: before)
        }
        // The assistant is the one that may start ideas. The thread may change this one alone.
        let assistant = SceneAuthor(name: SceneAuthor.assistant, request: request)
        guard let view = await document.fork(work.view, named: name, from: work.version.isEmpty ? nil : work.version, by: assistant) else { return nil }
        member.variant?.view = view
        // From now on it is at work there, and not first when its change has been built.
        set(view, of: member)
        change()
        guard let page = await document.page(in: view) else { return nil }
        let now = await page.read()
        work.goesOn(in: now)
        if let known {
            work.wakes(knowing: known.moved(to: view))
            work.recalls(now)
        }
        return name
    }

    /// Take a thread's variant into the model that the one which started it works on. The core says who may.
    private func choose(_ input: JSONValue, by member: TeamMember, _ seat: UInt8, _ ticket: UInt32) async -> ToolResult {
        guard TeamTool.offered(to: member.role, in: topology, others: hasThreads).contains(.chooseVariant),
              treeAllows(topology: topology, tree: tree, agent: seat, ticket: ticket, needs: toolNeeds(tool: .chooseVariant)), member.id == 0
        else { return .failure(Denial.notPermitted.words) }
        guard let named = addressed(by: input["agent"]) else { return .failure(Denial.noSuchAgent.words) }
        guard let variant = named.variant else { return .failure("“\(named.title)” has no variant of its own: it changes the same model as you.") }
        guard !isAtWork(named.id) else { return .failure("“\(named.title)” is still at work on it. Wait for its report.") }
        guard let document = session.document, document.id == project, let idea = await document.past().views.first(where: { $0.view == variant.view }) else {
            return .failure("“\(named.title)” has changed nothing yet.")
        }
        guard idea.end == nil else { return .failure(idea.end == .givenUp ? "The person has put that variant away." : "That variant was taken already.") }
        guard treeAllows(topology: topology, tree: tree, agent: seat, ticket: ticket, needs: toolNeeds(tool: .chooseVariant)) else { return .failure(AgentTool.stopped) }
        // Only one that has its seat can be chosen from.
        let before = (aside: named.aside, reopened: named.reopenedSince, replacement: named.replacedBy)
        guard takesSeat(named) else { return .failure(Denial.noRoom.words) }
        defer {
            // It only came to hand it over, and stays resolved.
            if let aside = before.aside, aside.isResolved, step(.release(agent: named.id)) == .released {
                (named.aside, named.reopenedSince, named.replacedBy) = (aside, before.reopened, before.replacement)
            }
        }
        guard treeAdoptionTarget(topology: topology, tree: tree, agent: seat, ticket: ticket, from: named.id) != nil else { return .failure(Denial.notAllowed.words) }
        var work = member.work
        if work.view.isEmpty { work.view = view(of: member) }
        work.author = author(for: member)
        work.isPutDown = { [weak self] in self?.isCurrent(seat, ticket) != true }
        let result = await app.use(idea, in: document, work: &work)
        if isCurrent(seat, ticket) {
            member.work = work
            set(work.view, of: member)
        }
        return result
    }

    @discardableResult
    private func keep(_ result: ToolResult, of call: ToolCall, for member: TeamMember) -> ToolResult {
        // Not when it comes after the agent has gone on without it.
        if member.answer?.calls.contains(where: { $0.id == call.id }) == true, member.results[call.id] == nil { member.results[call.id] = result }
        return result
    }

    private func run(_ tool: TeamTool, _ input: JSONValue, by member: TeamMember, _ seat: UInt8, _ ticket: UInt32) -> ToolResult {
        func said(_ answer: Answer, _ words: String) -> ToolResult {
            switch answer {
            case .refused(let why): .failure(why.words)
            case .ignored: .failure("It is not at work.")
            default: ToolResult(text: words)
            }
        }
        if let several = several(called: input["agent"]) { return .failure(several) }
        let named = addressed(by: input["agent"])
        let other = named?.id ?? Self.number(in: input["agent"]) ?? .max
        /// So that words for somebody who is not found can be sent again to the right one.
        var nobody: ToolResult {
            let known = reach(of: member).map { "\($0.number) “\($0.title)”" }.joined(separator: ", ")
            return .failure("\(Denial.noSuchAgent.words) Nothing was delivered.\n" + (known.isEmpty ? "You have started nobody yet." : "You can write to: \(known). Send it again to the right one, also when that one has finished: it goes on with it."))
        }
        guard TeamTool.offered(to: member.role, in: topology, others: hasThreads).contains(tool),
              treeAllows(topology: topology, tree: tree, agent: seat, ticket: ticket, needs: toolNeeds(tool: tool.kind))
        else { return .failure(Denial.notPermitted.words) }
        switch tool {
        case .wait:
            // One that waits for nobody would ask its model again at once, for as long as there is credit.
            guard treeWaitEnds(tree: tree, seat: seat) else { return .failure("Nobody at work reports to you, so nothing will arrive.\nGo on by yourself, or finish. To hear from a thread that works for the person, write to it.") }
            return ToolResult(text: "Whatever arrived follows.")
        case .startAgent:
            guard let role = input["role"]?.string.flatMap(AgentRole.init(name:)), let task = input["task"]?.string, !task.isEmpty else {
                return .failure("Give a role and a task.")
            }
            var asked = TeamRecord.Asked(model: input["model"]?.string, effort: input["effort"]?.string)
            let offers = app.models.offers(app.content.pack, in: app.about(project))
            if let model = asked.model, !offers.isEmpty, !offers.contains(where: { $0.model == model }) {
                return .failure("You cannot name the model \(model). Leave it out, or take one of: \(offers.map(\.model).joined(separator: ", ")).")
            }
            let title = input["title"]?.string ?? ""
            // Two may have one title. What the person interrupted is not given to somebody else.
            let same = namesake(of: title, role, startedBy: member)
            if let same, same.halt == .fresh { return .failure(Self.halted(same)) }
            var (own, unheard) = (threadChoiceInitial(), "")
            let isKept = keepsOwn(role, startedBy: member.id)
            if isKept {
                let found = quoted(input)
                own = choiceAtStart(project: choices, named: asked.model ?? "", asked: found ?? 0, isOffered: offers.contains { $0.model == asked.model })
                if found == nil, input["quote"]?.string?.isEmpty == false { unheard = " \(Self.notFound)" }
            }
            let forwards = input["forward"]?.number.flatMap { Int(exactly: $0) } ?? 0
            let passedOn = forwards > 0 ? forwarding(forwards, from: member, to: nil) : []
            guard let passedOn else { return .failure(Self.nothingToForward) }
            let isOwn = input["own_variant"]?.bool == true
            guard !isOwn || role == .thread else { return .failure("Only a thread can have a variant of its own.") }
            guard !isOwn || app.makesVariants(in: session.document) else { return .failure(variantsAreOff) }
            let answer = start(role, own: isOwn, by: seat, ticket)
            guard case .started(_, let id) = answer else { return said(answer, "") }
            let new = TeamMember(id: id, role: role, starter: member.id, title: title.isEmpty ? role.title : title, pick: member.pick)
            let wish = asked.model
            if isKept { asked.model = own.chosen.map { $0.isEmpty ? ModelCatalog.auto : $0 } }
            (new.asked, new.askedSince) = (asked, own.since)
            new.view = view(of: member)
            if isOwn { new.variant = .init() }
            new.receive(.task, passedOn.flatMap(\.blocks) + [["type": "text", "text": .string("Your task, from the agent that started you:\n\(task)\(isOwn ? Self.ownVariant : "")")]])
            new.chat = passedOn.map(\.entry) + [ChatEntry(role: .person, text: task, author: String(member.number))]
            new.log = WorkLog()
            new.request = (member.id == 0 ? session.document?.project.chat ?? [] : member.chat).last { $0.role == .person }?.id
            members.append(new)
            new.pick = pick(for: new)
            note(for: member) { $0.pass(Passed(kind: .task, isSent: true, other: id, title: new.title, text: task)) }
            let isOther = wish != nil && wish != new.pick.model || asked.effort != nil && asked.effort != new.pick.effort.rawValue
            // So does how hard it thinks: what the project says later is for others.
            if isKept, new.asked.effort == nil { new.asked.effort = app.models.effortKept(in: app.about(project)) }
            return ToolResult(text: "Agent \(id) has started\(isOwn ? " and makes its own variant" : "")." + (isOther ? " It uses \(new.pick.model) with \(new.pick.effort.rawValue) effort instead." : "") + unheard
                + (same.map { " Number \($0.number) has the same title: if this is the same work, resolve this one and write to number \($0.number)." } ?? ""))
        case .messageAgent:
            let (words, forwards) = (input["text"]?.string ?? "", input["forward"]?.number.flatMap { Int(exactly: $0) } ?? 0)
            guard !words.isEmpty || forwards > 0 else { return .failure("There are no words.") }
            guard let reader = named else { return nobody }
            guard forwards < 1 || reader.id != 0 else { return .failure("The person's words go down to the agents you started or to one beside you. Tell the main conversation in words of your own.") }
            let passedOn = forwards > 0 ? forwarding(forwards, from: member, to: reader) : []
            guard let passedOn else { return .failure(Self.nothingToForward) }
            guard !words.isEmpty || !passedOn.isEmpty else { return .failure("It has that message already.") }
            guard reader.halt != .fresh else { return .failure(Self.halted(reader)) }
            // It answers what the coordinator told it aside.
            if reader.id == 0, member.isToldAside { isReportAside = true }
            // Its work is awaited already, whatever it is told beside it.
            let isAwaited = agent(reader.id)?.reports ?? reader.aside?.reports ?? false
            let question = openQuestion(of: reader).map { "\n(From the app: Nobody has answered your question “\($0.text)” yet. If you still need the answer when you have done this, ask again.)" } ?? ""
            let message = words.isEmpty ? "" : "<message from=\"\(member.number)\" title=\"\(member.title)\">\n\(words)\n</message>"
            let answer = hand(message + question, after: passedOn.flatMap(\.blocks), to: reader, from: member, seat, ticket)
            guard answer == .delivered || answer == .woke else { return said(answer, "") }
            if reader.starter == member.id { reader.cause = author(for: member)?.request }
            if member.id == 0, !isAwaited, origins?.contains(where: { $0 === reader }) == true { reader.isToldAside = true }
            reader.chat += passedOn.map(\.entry)
            let all = (passedOn.map(\.entry.text) + [words]).filter { !$0.isEmpty }.joined(separator: "\n\n")
            note(for: member) { $0.pass(Passed(kind: .words, isSent: true, other: reader.number, title: reader.title, text: all)) }
            if reader.id != 0 {
                if !words.isEmpty { reader.chat.append(ChatEntry(role: .person, text: words, author: String(member.number))) }
            } else {
                note(for: reader) { $0.pass(Passed(kind: .words, isSent: false, other: member.number, title: member.title, text: words)) }
            }
            let goesOn = answer == .woke ? " “\(reader.title)” goes on with it." : ""
            return ToolResult(text: "Delivered.\(goesOn)")
        case .listAgents, .readAgent:
            if tool == .listAgents {
                let wanted = input["state"]?.string.flatMap(standingNamed(name:))
                let lines = reach(of: member).filter { wanted == nil || standing(of: $0) == wanted }.map(line(naming:))
                return ToolResult(text: lines.isEmpty ? "There are none." : lines.joined(separator: "\n"))
            }
            guard let named, named !== member else { return .failure(Denial.noSuchAgent.words) }
            guard mayReadSession(
                isItself: named === member, isMain: member.id == 0, mayWrite: reach(of: member).contains { $0 === named }, isBelow: path(to: named).contains { $0 === member }
            ) else {
                return .failure(Denial.notAllowed.words)
            }
            return ToolResult(text: transcript(of: named, last: input["last"]?.number.flatMap { Int(exactly: $0) }))
        case .renameAgent:
            guard let named else { return .failure(Denial.noSuchAgent.words) }
            guard sessions(of: member.id).contains(where: { $0 === named }) else { return .failure(Denial.notAllowed.words) }
            let title = (input["title"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard isSessionTitle(letters: UInt32(clamping: title.count)) else { return .failure("Give a title of at most 60 characters.") }
            rename(named, to: title)
            return ToolResult(text: "Renamed.")
        case .stopAgent:
            guard named?.role != .thread else {
                return .failure("You cannot stop a \(word.one). Write to it with message_agent, change its model with switch_model when the person asks, or resolve it with resolve_thread if its work is no longer wanted.")
            }
            let answer = step(.stopAgent(by: seat, ticket: ticket, agent: other))
            if case .refused = answer {} else if answer != .ignored { pass(.stop, from: member, to: other) }
            return said(answer, "Stopped.")
        // These have their own place: see `choose` and `switchModel`.
        case .chooseVariant, .switchModel: return .failure(Denial.notRunning.words)
        case .resolveThread:
            guard let named, sessions(of: member.id).contains(where: { $0 === named }) else { return .failure(named == nil ? Denial.noSuchAgent.words : Denial.notAllowed.words) }
            let isAlready = standing(of: named) == .resolved
            let found = quoted(input)
            // What the person wrote in it, and in the threads that go with it, since they said so.
            let written = ([named] + inside(named)).flatMap(\.chat).filter { $0.role == .person }.compactMap(number(of:)).max() ?? 0
            let asked = resolveAsked(found: found, written: written, reopened: named.reopenedSince)
            if !isAlready, case .stays(let why) = meets(.agent(asked: asked), named) {
                let quote = input["quote"]?.string?.isEmpty == false
                let first = quote && found == nil ? "\(Self.notFound) " : quote && !asked ? "The person has written in “\(named.title)” since that message, or it was opened again, so that message no longer counts. " : ""
                return .failure(first + Self.unresolved(named, why))
            }
            let works = isLive(named)
            if !isAlready {
                let answer = resolve(named, by: .agent(asked: asked), with: .resolve(by: seat, ticket: ticket, agent: named.id, asked: asked))
                guard answer == .released else { return said(answer, "") }
                pass(.resolve, from: member, to: named.id)
            }
            let done = isAlready ? "“\(named.title)” is resolved already." : "Resolved “\(named.title)”.\(works ? " Its work was ended." : "")"
            guard let next = Self.number(in: input["replaced_by"]) else { return ToolResult(text: "\(done) It opens again when the person writes in it.") }
            guard let other = session(numbered: next), link(.replace(number: named.number, by: other.number), in: shelf) else {
                return ToolResult(text: "\(done.dropLast()), without a link: there is no open \(word.one) with the number \(next).")
            }
            return ToolResult(text: "\(done) The person is led to “\(other.title)”, number \(other.number).")
        case .askPerson:
            do { member.asking = try Asking(input) } catch { return .failure(error.words) }
            // The coordinator speaks with the person, so its turn ends as with an answer: see `ask`.
            guard member.id != 0 else {
                session.ask(member.asking)
                return ToolResult(text: "Asked.")
            }
            let answer = step(.ask(by: seat, ticket: ticket))
            if case .refused = answer { member.asking = nil }
            return said(answer, "Asked.")
        case .answerQuestion:
            guard let named, let entry = openQuestion(of: named), let question = entry.question else { return .failure("It has no open question.") }
            guard let words = input["answer"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty else { return .failure("There is no answer.") }
            guard named.halt != .fresh else { return .failure(Self.halted(named)) }
            let event = QuestionEvent.agentAnswered(id: member.id, quotes: question.quotes(input["quote"]?.string, to: member.id))
            guard questionStep(state: question.state, event: event).effect == .deliver else {
                return .failure("The person has this question, and it is theirs to answer. When they have told you the answer, give their exact words as quote.")
            }
            let answer = hand("<answer from=\"\(member.number)\" title=\"\(member.title)\" question=\"\(entry.text)\">\n\(words)\n</answer>", to: named, from: member, seat, ticket)
            guard answer == .delivered || answer == .woke else { return said(answer, "") }
            // Where the person wrote it, when these are their words.
            let place = (member.id == 0 ? conversation : member.chat).last { $0.role == .person && $0.author == nil && $0.asks == nil && Question.holds($0.text, input["quote"]?.string) }
            let origin = place.map { $0.forwarded ?? Forwarded(conversation: member.number, title: member.id == 0 ? "" : member.title, entry: $0.id) }
            settle(named, entry.id, event, answer: words, origin: origin)
            named.chat.append(ChatEntry(role: .person, text: words, author: String(member.number)))
            note(for: member) { $0.pass(Passed(kind: .words, isSent: true, other: named.number, title: named.title, text: words)) }
            return ToolResult(text: "Answered. “\(named.title)” goes on with it.")
        case .passQuestion:
            guard let named, let entry = openQuestion(of: named), let question = entry.question else { return .failure("It has no open question.") }
            let to = input["to"]
            let decider = addressed(by: to)
            if to?.number != nil || to?.string != nil, decider == nil { return .failure(Denial.noSuchAgent.words) }
            func event() -> QuestionEvent { .passed(by: .agent(id: member.id), to: decider.map { .agent(id: $0.id) } ?? .person) }
            guard questionStep(state: question.state, event: event()).effect == .show else {
                return .failure("You cannot pass that question there. Answer it, or leave out to, which gives it to the person.")
            }
            if let decider {
                guard agentMayPassTo(isAsking: decider === named, isThread: decider.role == .thread, isMain: decider.id == 0) else { return .failure(Denial.notAllowed.words) }
                guard decider.halt != .fresh else { return .failure(Self.halted(decider)) }
                if decider.id == 0 { isReportAside = true }
                let words = Self.request(entry, of: named, because: "“\(member.title)” thinks that you know the answer.")
                let answer = hand(words, to: decider, from: member, seat, ticket)
                guard answer == .delivered || answer == .woke else { return said(answer, "") }
                note(for: member) { $0.pass(Passed(kind: .question, isSent: true, other: decider.number, title: decider.title, text: entry.text)) }
                if decider.id != 0 { decider.chat.append(ChatEntry(role: .person, text: entry.text, author: String(member.number))) }
            }
            settle(named, entry.id, event())
            return ToolResult(text: decider == nil ? "The person has it now." : "Passed on.")
        case .setTasks:
            let tasks: [SessionTask] = (input["tasks"]?.array ?? []).compactMap { task in
                guard let title = task["title"]?.string, !title.isEmpty else { return nil }
                return SessionTask(title: String(title.prefix(80)), state: task["state"]?.string.flatMap(SessionTask.State.init(rawValue:)) ?? .open)
            }
            guard isTaskList(count: UInt32(clamping: tasks.count)) else { return .failure("Give between 1 and \(SessionTask.limit) tasks, each with a title.") }
            (member.tasks, member.tasksPlace) = (tasks, nil)
            return ToolResult(text: "Kept.")
        case .writeMemory, .readMemory:
            // The tree is saved with the memory when the tool's answer goes in.
            return tool == .readMemory ? ToolResult(text: remembered(about: input["title"]?.string)) : write(input, by: member)
        }
    }

    /// The message in which the person asks for something, if it holds the words that an agent quotes.
    private func quoted(_ input: JSONValue) -> UInt64? {
        guard let quote = input["quote"]?.string, !quote.isEmpty else { return nil }
        return session.said(quote, in: input["said"]?.number.flatMap { UInt64(exactly: $0) })
    }

    private static let notFound = "No message of the person's with that number holds the words you quoted."

    private static func unresolved(_ member: TeamMember, _ why: Unresolved) -> String {
        switch why {
        case .unseen: "The person has not seen how “\(member.title)” last ended. Tell them about it. If they tell you to resolve it, call again with said and quote. Nothing was changed."
        case .asks: "“\(member.title)” has a question open, which is its holder's to answer or the person's to put away. Nothing was changed."
        case .halted: "The person interrupted “\(member.title)”. What becomes of it is theirs to say. Nothing was changed."
        case .answering: "“\(member.title)” is at work on something the person wrote. Only they end that. Nothing was changed."
        case .notAThread: "“\(member.title)” is no thread. Its session goes by itself when its work is done."
        case .notYet: "“\(member.title)” stays open. Nothing was changed."
        }
    }

    /// The person asked for another model, and an agent passes that on.
    private func switchModel(_ input: JSONValue, by member: TeamMember, _ seat: UInt8, _ ticket: UInt32) -> ToolResult {
        guard TeamTool.offered(to: member.role, in: topology, others: hasThreads).contains(.switchModel),
              treeAllows(topology: topology, tree: tree, agent: seat, ticket: ticket, needs: toolNeeds(tool: .switchModel))
        else { return .failure(Denial.notPermitted.words) }
        if let several = several(called: input["agent"]) { return .failure(several) }
        var thread = member.id == 0 ? nil : member
        if let wanted = input["agent"], wanted.number != nil || wanted.string?.isEmpty == false {
            guard let named = addressed(by: wanted) else { return .failure(Denial.noSuchAgent.words) }
            if named.id != 0 {
                guard choosesModel(named) else { return .failure("“\(named.title)” asks the model of the one that started it.") }
                thread = named
            }
        }
        return app.switchModel(input, by: member, for: thread, in: session)
    }

    /// The one a model means. Most write the number, some a text with it or the title. A thread that is opened again gets a
    /// new number, and its old ones still lead to it.
    private func addressed(by value: JSONValue?) -> TeamMember? {
        if let number = Self.number(in: value) { return number == 0 ? member(0) : session(numbered: number) }
        guard let title = value?.string?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !title.isEmpty else { return nil }
        let found = members.filter { $0.title.lowercased() == title }
        // Of two with one title nobody can say which is meant: see `several`.
        return found.count == 1 ? found[0] : nil
    }

    /// What to answer where a title was given that more than one has.
    private func several(called value: JSONValue?) -> String? {
        guard let title = value?.string, Self.number(in: value) == nil else { return nil }
        let wanted = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard titleNamed(title: title, titles: members.map(\.title)) == .several else { return nil }
        let numbers = members.filter { $0.title.lowercased() == wanted }.map { String($0.number) }
        return "Several \(word.many) are called “\(title)”: numbers \(numbers.formatted(.list(type: .and))). Say which by its number."
    }

    private static func number(in value: JSONValue?) -> UInt32? {
        value?.number.flatMap { UInt32(exactly: $0) } ?? value?.string.flatMap { UInt32($0.trimmingCharacters(in: .whitespacesAndNewlines).drop { $0 == "#" }) }
    }

    // MARK: - The project's memory

    /// The assistant alone reads or writes it.
    func useMemory(_ tool: TeamTool, _ input: JSONValue) async -> ToolResult {
        guard tool == .writeMemory else { return ToolResult(text: remembered(about: input["title"]?.string)) }
        let result = write(input, by: nil)
        guard !result.failed else { return result }
        change()
        // It hears that something is kept when it is on the disk, or that it is not yet.
        await pumping?.value
        guard await app.store.isUnwritten(.agents(project)) else { return result }
        return ToolResult(text: result.text + "\nThe disk did not take it yet. The app holds it and tries again by itself, so do not save it again.")
    }

    /// Those that every request names come first, and among them the newest.
    private var memoryInOrder: (told: [MemoryEntry], rest: [MemoryEntry]) {
        let pinned = memory.count { $0.isKept == true }
        var newer = (pinned: 0, other: 0), told: (pinned: [MemoryEntry], other: [MemoryEntry]) = ([], []), rest: [MemoryEntry] = []
        for entry in memory.reversed() {
            let isPinned = entry.isKept == true
            let isNamed = isTold(isPinned: isPinned, newer: UInt32(isPinned ? newer.pinned : newer.other), pinned: UInt32(pinned))
            if !isNamed { rest.append(entry) } else if isPinned { told.pinned.append(entry) } else { told.other.append(entry) }
            if isPinned { newer.pinned += 1 } else { newer.other += 1 }
        }
        return (told.pinned + told.other, rest)
    }

    /// What the memory says, or what it says about `title`. An entry that does not fit in is named, and comes in full when it is asked for.
    private func remembered(about title: String?) -> String {
        guard !memory.isEmpty else { return "The project memory is empty." }
        let wanted = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let (told, rest) = memoryInOrder
        var entries = told + rest
        let exact = entries.first { $0.title.lowercased() == wanted.lowercased() }
        if !wanted.isEmpty {
            entries = entries.filter { $0.id != exact?.id && ($0.title.localizedStandardContains(wanted) || $0.text.localizedStandardContains(wanted)) }
            if let exact { entries.insert(exact, at: 0) }
            if entries.isEmpty { return "The project memory has nothing about “\(wanted)”. It has: \(memory.map(\.title).joined(separator: "; "))." }
        }
        var used: UInt32 = 0, lines: [String] = [], named: [String] = []
        for entry in entries {
            let line = "\(entry.title) (from \(entry.author)\(entry.isKept == true ? ", pinned" : "")): \(entry.text)"
            let length = UInt32(clamping: line.count)
            guard readsInFull(isAsked: entry.id == exact?.id, used: used, length: length) else {
                named.append(entry.title)
                continue
            }
            used = UInt32(clamping: UInt64(used) + UInt64(length))
            lines.append(line)
        }
        if !named.isEmpty { lines.append("There is more about: \(named.joined(separator: "; ")). Read one with its title.") }
        return lines.joined(separator: "\n")
    }

    /// Only what it is about. Who needs an entry reads it.
    var memoryTitles: JSONValue? {
        guard !memory.isEmpty else { return nil }
        let (told, rest) = memoryInOrder
        let more = rest.isEmpty ? "" : ", and \(rest.count) older entries"
        return ["type": "text", "text": .string("<project_memory>\nThe project memory has something about: \(told.map { String($0.title.prefix(80)) }.joined(separator: "; "))\(more). Use read_memory to read it.\n</project_memory>")]
    }

    /// The newest of it in full, for a model on this device, which has no room for two more tools.
    var memoryInShort: JSONValue? {
        var room: UInt32?
        let kept = memory.reversed().filter { entry in
            guard let left = roomAfterEntry(room: room, letters: UInt32(clamping: entry.title.count + entry.text.count)) else { return false }
            room = left
            return true
        }
        guard !kept.isEmpty else { return nil }
        return ["type": "text", "text": .string("Known about this project:\n" + kept.map { "- \($0.title): \($0.text)" }.joined(separator: "\n"))]
    }

    /// Words of one agent reach another, which goes on when it was at rest.
    private func hand(_ words: String, after blocks: [JSONValue] = [], to reader: TeamMember, from member: TeamMember, _ seat: UInt8, _ ticket: UInt32) -> Answer {
        let answer: Answer
        if agent(reader.id) != nil { answer = step(.message(from: seat, ticket: ticket, to: reader.id)) } else {
            guard reach(of: member).contains(where: { $0 === reader }) else { return .refused(why: .notAllowed) }
            answer = goOn(reader, for: member, seat, ticket)
        }
        guard answer == .delivered || answer == .woke else { return answer }
        (reader.halt, reader.changedAt) = (nil, .now)
        reader.receive(.message, blocks + (words.isEmpty ? [] : [["type": "text", "text": .string(words)]]))
        return answer
    }

    /// What a thread is told that makes its own version of the model.
    private static let ownVariant = "\n\n(From the app: You have a variant of your own. With your first change it is started as an idea beside the main model, which stays as it is, and only you change it. Others may try the same in theirs. Say in your report what sets yours apart.)"

    private static func halted(_ member: TeamMember) -> String {
        "The person interrupted “\(member.title)”. Leave that work, and do not give it to another agent, until they ask for it."
    }

    /// `member` is the agent that writes, and `nil` for the assistant alone. Whatever has words in it is saved (`remember`, D577).
    private func write(_ input: JSONValue, by member: TeamMember?) -> ToolResult {
        let text = input["text"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
        let given = (input["title"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let title = given.isEmpty ? freeTitle(for: text ?? "") : given
        let same = memory.firstIndex { $0.title.lowercased() == title.lowercased() }
        let author = member.map(\.title).flatMap { $0.isEmpty ? nil : $0 } ?? "the assistant"
        let said: SaidText = if let text { text.isEmpty ? .empty : .words } else { .missing }
        // Only the person takes a pin away.
        func new(_ before: MemoryEntry?) -> MemoryEntry {
            MemoryEntry(title: title, text: text ?? "", author: author, isKept: input["keep"]?.bool == true || before?.isKept == true ? true : nil)
        }
        switch remember(count: UInt32(memory.count), same: same.map(UInt32.init), text: said) {
        case .adds:
            memory.append(new(nil))
            return ToolResult(text: given.isEmpty ? "Kept as “\(title)”." : "Kept.")
        case .replaces(let place):
            let old = memory.remove(at: Int(place))
            memory.append(new(old))
            guard old.author != author, old.text != text else { return ToolResult(text: "Kept.") }
            // Two agents can write about one thing without having read each other's.
            return ToolResult(text: "Kept. It took the place of what \(old.author) had saved under this title: \(old.text)\nIf some of that still holds, save both together.")
        case .takesAway(let place):
            memory.remove(at: Int(place))
            return ToolResult(text: "Taken away.")
        case .nothing:
            return said == .empty ? ToolResult(text: "There was no entry with this title.") : .failure("There was no text to save, and nothing was changed. Give the text.")
        }
    }

    /// The first words of a text that came without a title. It takes the place of no other entry.
    private func freeTitle(for text: String) -> String {
        let words = text.prefix { !$0.isNewline }.split(separator: " ").prefix(6).joined(separator: " ").prefix(60)
        return freeName(name: words.isEmpty ? "Note" : String(words), taken: memory.map(\.title))
    }

    /// Write down what an agent did. The coordinator's work belongs to the project's own conversation.
    private func note(for member: TeamMember, _ change: (inout WorkLog) -> Void) {
        if member.id == 0 { return session.note(change) }
        var log = member.log ?? WorkLog()
        change(&log)
        member.log = log
    }

    private func log(of member: TeamMember) -> WorkLog? { member.id == 0 ? session.log : member.log }

    private func see(_ taken: TakenPicture, in call: String, by member: TeamMember) async {
        guard log(of: member)?.isAt(call) == true, let name = await app.store.keep(picture: taken.data, of: project) else { return }
        // It may have been stopped meanwhile.
        guard log(of: member)?.isAt(call) == true else { return }
        note(for: member) { $0.see(WorkPicture(name: name, title: taken.title, words: taken.words), in: call) }
    }

    private func pass(_ kind: Passed.Kind, from member: TeamMember, to id: UInt32) {
        guard let other = self.member(id) else { return }
        note(for: member) { $0.pass(Passed(kind: kind, isSent: true, other: other.number, title: other.title)) }
    }

    func title(of id: UInt32) -> String { session(numbered: id)?.title ?? "" }

    /// The person gives a session another name. Its agent keeps the one it knows.
    func rename(_ member: TeamMember, to title: String) {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        member.title = title
        change()
    }

    /// The person picks how hard one session thinks. It counts from its next request.
    func choose(_ effort: String, for member: TeamMember) {
        member.asked.effort = effort
        change()
    }

    /// The one place where a thread's own of a model is written (`AppModel.switchModel`).
    func keep(_ choice: ThreadChoice, of member: TeamMember) {
        guard member.ownChoice != choice else { return }
        member.ownChoice = choice
        change()
    }

    /// The one quiet line that says which model answers from here on.
    func sayModel(_ model: String, in member: TeamMember) {
        member.chat.sayModel(model)
        change()
    }

    /// A conversation from before the person's messages had numbers, or that an older app wrote in, gets them, and the
    /// choices that stand on them are put right (`choices_mended`).
    func mendChoices() {
        guard let document = session.document, document.id == project else { return }
        let threads = threads
        var written: [(at: Date, thread: TeamMember?, place: Int, number: UInt64)] = []
        func look(at chat: [ChatEntry], of thread: TeamMember?) {
            for (place, entry) in chat.enumerated() where entry.isPersons { written.append((entry.at ?? .distantPast, thread, place, entry.number ?? 0)) }
        }
        look(at: document.project.chat, of: nil)
        for thread in threads { look(at: thread.chat, of: thread) }
        let order = written.indices.sorted { (written[$0].at, $0) < (written[$1].at, $1) }
        let mended = choicesMended(project: choices, threads: choosers.map(\.ownChoice), kept: order.map { written[$0].number })
        var ofProject: [Int: UInt64] = [:]
        for (index, number) in zip(order, mended.numbers) where written[index].number != number {
            if let thread = written[index].thread { thread.chat[written[index].place].number = number } else { ofProject[written[index].place] = number }
        }
        for (member, choice) in zip(choosers, mended.threads) {
            keep(choice, of: member)
            // One from an older app went by the project's.
            if member.asked.effort == nil { choose(app.models.effortKept(in: document.about), for: member) }
        }
        document.mend(mended.project, numbers: ofProject)
    }

    // MARK: - Seats

    /// Workers that have finished stay to be looked at, but not for ever.
    private func forgetOldWorkers() {
        let finished = members.filter { $0.role != .thread && $0.aside != nil }.sorted { $0.changedAt < $1.changedAt }
        let old = Set(finished.prefix(Int(oldestThatGo(list: .finished, count: UInt32(finished.count)))).map(\.id))
        if !old.isEmpty { members.removeAll { old.contains($0.id) } }
    }

    private static let nothingToForward = "The person has written nothing here that can be passed on. Say it in your own words."

    /// One that leads cannot do the work by itself. When every place is taken and nobody will report to it, it waits here for
    /// a place, because its model could only ask again. The core says whether one can still become free. If not, the model
    /// hears that there is no room, so this wait always ends. Everybody else can go on without, and hears that at once.
    private func placeIsFree(for tool: TeamTool, _ input: JSONValue, by member: TeamMember, _ seat: UInt8, _ ticket: UInt32) async {
        guard roleLeads(topology: topology, role: member.role.rawValue) else { return }
        let role: AgentRole? = switch tool {
        case .startAgent: input["role"]?.string.flatMap(AgentRole.init(name:))
        case .messageAgent: input["agent"]?.number.flatMap { UInt32(exactly: $0) }.flatMap(session(numbered:)).flatMap { $0.aside != nil && $0.role != .thread ? $0.role : nil }
        default: nil
        }
        guard let role else { return }
        defer { queue.remove(seat) }
        while isCurrent(seat, ticket) {
            queue.insert(seat)
            let event = TreeEvent.start(by: seat, ticket: ticket, role: role.rawValue, own: false, local: false)
            guard case .refused(let why) = treeStep(topology: topology, tree: tree, event: event).answer, why == .tooManyAtOnce || why == .noRoom && idlest == nil,
                  !treeWaitEnds(tree: tree, seat: seat), treePlaceComes(tree: tree, queue: Data(queue))
            else { return }
            say("Waiting for its turn", for: member)
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
        }
    }

    /// Start an agent. A thread at rest makes room for it, and is opened again when somebody writes to it.
    private func start(_ role: AgentRole, own: Bool = false, by seat: UInt8, _ ticket: UInt32) -> Answer {
        let start = TreeEvent.start(by: seat, ticket: ticket, role: role.rawValue, own: own, local: false)
        let answer = step(start)
        guard answer == .refused(why: .noRoom), let idle = idlest else { return answer }
        release(idle)
        return step(start)
    }

    /// One that has left its seat goes on for another agent that writes to it: a thread as when the person writes, and a
    /// worker as if it was started again, in the same session. So nobody has to start a second one for the same work.
    private func goOn(_ other: TeamMember, for member: TeamMember, _ seat: UInt8, _ ticket: UInt32) -> Answer {
        if other.role == .thread {
            guard takesSeat(other) else { return .refused(why: .noRoom) }
            return step(.message(from: seat, ticket: ticket, to: other.id))
        }
        let answer = start(other.role, by: seat, ticket)
        guard case .started(_, let id) = answer else { return answer }
        other.former.append(other.id)
        (other.id, other.starter, other.aside, other.log) = (id, member.id, nil, WorkLog())
        return .woke
    }

    /// The thread that rests longest and may make room.
    private var idlest: UInt32? {
        members.sorted { $0.changedAt < $1.changedAt }.first { member in
            guard member.aside == nil, let agent = agent(member.id) else { return false }
            return mayMakeRoom(
                isThread: member.role == .thread, phase: agent.phase, outcome: agent.outcome,
                hasOthersAtWork: members.contains { $0.starter == member.id && isAtWork($0.id) }
            )
        }?.id
    }

    private func release(_ id: UInt32) { step(.release(agent: id)) }

    /// Give a thread its seat again if it has none, after those above it. It comes back as it left, under another number in
    /// the tree, which nobody sees. Returns false when it has to wait for one.
    private func takesSeat(_ member: TeamMember) -> Bool {
        guard agent(member.id) == nil else { return true }
        if member.starter != 0 {
            // A thread whose starter is gone for good is the coordinator's.
            if let starter = self.member(member.starter) { guard takesSeat(starter) else { return false } } else { member.starter = 0 }
        }
        _ = coordinator(pick(for: .coordinator))
        switch treeSeating(tree: tree) {
        case .free: break
        case .wait: return false
        case .makeRoom:
            // Not one of those it stands under.
            let above = Set(path(to: member).map(\.id))
            let idle = members.filter { !above.contains($0.id) && treeMakesRoom(tree: tree, id: $0.id) }.min { $0.changedAt < $1.changedAt }
            guard let idle, step(.release(agent: idle.id)) == .released else { return false }
        }
        let before = tree
        let kept = member.aside?.kept ?? Self.brokenOff.kept
        guard case .started(_, let id) = step(.reopen(parent: member.starter, role: member.role.rawValue, own: member.variant != nil, local: false, kept: kept)) else { return false }
        enter(.seated(id: id), member, in: before)
        change()
        return true
    }

    /// The thread whose words wait longest gets a seat as soon as there is one. The app asks after every step of the tree.
    private func seatWaiting() {
        guard !isSeating, !isClosed else { return }
        isSeating = true
        defer { isSeating = false }
        while let next = members.filter(\.isQueued).min(by: { $0.changedAt < $1.changedAt }), takesSeat(next) {
            takeQuestions(next)
            step(.said(to: next.id))
        }
    }

    private func coordinator(_ pick: ModelPick) -> TeamMember {
        if let known = member(0) { return known }
        let new = TeamMember(id: 0, role: .coordinator, starter: 0, title: "", pick: pick)
        members.insert(new, at: 0)
        return new
    }

    /// What an agent asks with: the model in force, or under Auto what the app picks for its part. What the one that started
    /// a worker wished for counts then.
    func pick(for member: TeamMember) -> ModelPick {
        app.models.pick(
            for: member.role, startedBy: self.member(member.starter)?.role ?? .coordinator, in: topology, model: modelNow(of: member).model,
            wished: choosesModel(member) ? nil : member.asked.model, effort: member.asked.effort, app.content.pack, in: app.about(project)
        )
    }

    /// The same for one of this role that there is not yet.
    func pick(for role: AgentRole) -> ModelPick {
        app.models.pick(for: role, startedBy: .coordinator, in: topology, model: keepsOwn(role, startedBy: 0) ? choiceForNew(project: choices) : modelNow(of: nil).model, app.content.pack, in: app.about(project))
    }

    // MARK: - The coordinator's end

    /// Returns when the coordinator has ended and is content with it, or has nothing left but to wait for threads.
    func coordinatorEnds() async throws {
        (isAttended, origins, reading) = (true, nil, [])
        defer {
            isAttended = false
            if let coordinator = member(0) { session.lastWords = coordinator.lastWords }
        }
        while isAtWork(0) || pumping != nil {
            if tree.phase == .paused, !isAway, pumping == nil {
                throw TeamPaused(cause: cause, isClosed: treePauses(tree: tree).contains(.closed), isHeld: treePauses(tree: tree).contains(.held))
            }
            if isFree, pumping == nil { return }
            await withTaskCancellationHandler {
                await withCheckedContinuation { watchers.append($0) }
            } onCancel: {
                Task { @MainActor in if tree.why & (pauseBit(why: .closed) | pauseBit(why: .held)) == 0 { stopMain() } }
            }
        }
        if let moved {
            self.moved = nil
            throw TeamMoved(messages: moved, pick: member(0)?.pick ?? pick(for: .coordinator))
        }
        let outcome = tree.agents[0].outcome
        let member = member(0)
        switch outcome {
        case .asked: return
        case .stopped: throw CancellationError()
        // It may stand by a test that asks less, but not without a word.
        case .done: if let trouble = member?.trouble { throw TeamError.ended(trouble, nil) }
        case .flawed, .gaveUp, .declined, .failed:
            throw TeamError.ended(member?.trouble ?? AnswerFailure("The assistant did not answer. Try again."), member?.failure)
        }
    }

    /// Why nothing moves.
    private var cause: any Error {
        obstacle ?? AwayError.stopped
    }

    /// What one agent is doing. The coordinator shows what its workers do while it waits for them.
    private func say(_ words: String, for member: TeamMember) {
        member.progress = words
        if member.id == 0 { onProgress?(words) } else if member.starter == 0, agent(0)?.phase == .waiting {
            onProgress?(member.role == .thread ? "Waiting for “\(member.title)”" : words)
        }
    }
}

/// Everything stands still until the person does something about the cause.
struct TeamPaused: Error {
    var cause: any Error
    var isClosed: Bool
    /// The person paused the project, so there is nothing to tell them.
    var isHeld: Bool
}

/// The coordinator went on to another project in the middle of its turn.
struct TeamMoved: Error {
    var messages: [JSONValue]
    var pick: ModelPick
}

nonisolated enum TeamError: LocalizedError {
    /// The work is over. The error is what the model's service said, where that was the reason.
    case keptHere, ended(AnswerFailure, (any Error)?)

    var errorDescription: String? {
        switch self {
        case .keptHere: "You chose a model on this device, so nothing more was sent. Pick another model to go on."
        case .ended(let failure, _): failure.words
        }
    }
}

extension Team {
    /// What this project calls its agents, one word everywhere.
    var word: TeamWords { TeamWords(for: choice, hasThreads: members.contains { $0.role == .thread }) }
}

nonisolated extension TeamWords {
    /// Where there is no team.
    static let sessions = teamWords(chosenThreads: false, hasThreads: false)

    init(for choice: TeamChoice, hasThreads: Bool = false) {
        self = teamWords(chosenThreads: choice == .auto ? nil : choice == .threaded, hasThreads: hasThreads)
    }

    func count(_ number: Int) -> String { teamCount(words: self, number: UInt32(clamping: number)) }
}
