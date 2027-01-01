import Foundation
import RevZeroCore

extension ThreadStands {
    /// For the models.
    nonisolated var name: String { standingName(standing: self) }
    /// What its sign means, for VoiceOver, and the heading over those that stand so on the page of all sessions.
    nonisolated var title: String { standingTitle(standing: self) }
    /// `nil` once it is resolved.
    nonisolated var status: Status? { if case .open(let status) = self { status } else { nil } }
}

extension TeamRecord.Aside {
    /// What goes with a thread from seat to seat.
    nonisolated var kept: Kept { Kept(outcome: outcome, reports: reports, heard: heard ?? false, unread: unread ?? 0) }
}

extension TeamMember {
    /// As the core reads it. It looks at the tree first, and at this where the tree has no seat for it.
    func record(in tree: Tree) -> SessionRecord {
        SessionRecord(id: treeSeat(tree: tree, id: id) == nil ? nil : id, isThread: role == .thread, aside: aside?.kept, isResolved: aside?.isResolved == true, isQueued: isQueued)
    }

    /// The one place where the facts about its place change (`session_record_after`). `tree` is as it was before the step
    /// that goes with the event.
    func take(_ event: RecordEvent, in tree: Tree) {
        let next = sessionRecordAfter(tree: tree, record: record(in: tree), event: event)
        isQueued = next.isQueued
        aside = next.aside.map { kept in
            TeamRecord.Aside(
                outcome: kept.outcome, reports: kept.reports, isResolved: next.isResolved, isByPerson: next.isResolved ? aside?.isByPerson : nil,
                isByTime: next.isResolved ? aside?.isByTime : nil, heard: kept.heard ? true : nil, unread: kept.unread == 0 ? nil : kept.unread
            )
        }
        guard let seat = next.id, seat != id else { return }
        former.append(id)
        id = seat
        for place in chat.indices { chat[place].question?.renumber(to: seat) }
    }
}

extension Team {
    /// Every thread there ever was, the newest first.
    var threads: [TeamMember] { members.filter { $0.role == .thread }.sorted { $0.changedAt > $1.changedAt } }

    /// How a session stands, in one of four ways or resolved. Nothing keeps it: the core works it out (`session_standing`).
    func standing(of member: TeamMember) -> ThreadStands { standing(of: member, in: tree) }

    func standing(of member: TeamMember, in tree: Tree) -> ThreadStands {
        sessionStanding(tree: tree, record: member.record(in: tree), holder: holder(of: member))
    }

    /// Who has its question, if it has an open one.
    func holder(of member: TeamMember) -> QuestionHolder? { openQuestion(of: member)?.question?.state.holder }

    /// Under which heading each session stands, with everything it started, by its number in the tree.
    var headings: [UInt32: ThreadStands] {
        Dictionary(zip(members.map(\.id), sessionHeadings(family: family, stand: members.map(standing))), uniquingKeysWith: { first, _ in first })
    }

    private var family: [Kin] { members.map { Kin(number: $0.id, starter: $0.starter) } }

    /// Whether something ended, was asked or landed in it that the person has not seen.
    func hasNews(_ member: TeamMember) -> Bool {
        if let hasNews = member.hasNews { return hasNews }
        // An older app kept only when it was last open.
        guard let last = member.chat.last(where: { $0.role != .person })?.at else { return false }
        return last > member.seenAt
    }

    /// Whether the dot stands beside it.
    func showsDot(_ member: TeamMember) -> Bool { RevZeroCore.showsDot(standing: standing(of: member), hasNews: hasNews(member)) }

    /// How many threads need the person or failed, which is what the button to them counts.
    var counted: Int { members.count { isCounted(isThread: $0.role == .thread, standing: standing(of: $0)) } }

    /// Whether it gets on at this moment.
    func isMoving(_ member: TeamMember) -> Bool { standing(of: member) == .open(status: .working) }

    /// Whether its composer offers to stop it. What stands still has nothing to stop: words or “Go on” take it up again.
    func offersStop(_ member: TeamMember) -> Bool { isAtWork(member.id) && [.working, .needsYou].contains(standing(of: member).status) }

    /// The sessions that one of them started, the oldest first. `0` is the project's own conversation, which also has those
    /// whose starter is gone for good.
    func sessions(of id: UInt32) -> [TeamMember] {
        let here = Set(members.map(\.id))
        return members.filter { sessionUnder(id: $0.id, starter: $0.starter, isStarterHere: here.contains($0.starter), of: id) }.sorted { $0.number < $1.number }
    }

    /// Every session that one of them started, and theirs.
    func inside(_ member: TeamMember) -> [TeamMember] { sessionsInside(family: family, of: member.id).map { members[Int($0)] } }

    /// From the project's own conversation down to this one.
    func path(to member: TeamMember) -> [TeamMember] {
        let path = sessionPath(family: family, to: member.id).map { members[Int($0)] }
        return path.isEmpty ? [member] : path
    }

    /// Whether it, or one it started, is at work or waits for the person.
    func isLive(_ member: TeamMember) -> Bool {
        ([member] + inside(member)).contains { [.working, .needsYou].contains(standing(of: $0).status) }
    }

    /// A session by any number it ever had.
    func session(numbered id: UInt32) -> TeamMember? {
        guard id != 0 else { return nil }
        return member(id) ?? threadPlace(all: members.map(\.numbers), number: id).map { members[Int($0)] }
    }

    /// Whether its title alone does not say which it is, so that the number stands beside it.
    func showsNumber(_ member: TeamMember) -> Bool { numberShown(title: member.title, titles: threads.map(\.title)) }

    /// Its name where several are listed.
    func name(of member: TeamMember) -> String { showsNumber(member) ? "\(member.title) #\(member.number)" : member.title }

    /// The thread that goes on with its work.
    func replacement(of member: TeamMember) -> TeamMember? { member.replacedBy.flatMap(session(numbered:)) }

    /// How many of its tasks are left, when nothing goes on with them.
    func tasksLeft(of member: TeamMember) -> Int {
        Int(RevZeroCore.tasksLeft(
            standing: standing(of: member), open: UInt32(member.tasks.count { $0.state == .open }), doing: UInt32(member.tasks.count { $0.state == .doing })
        ))
    }

    /// One line about a session: how far its tasks are, and what it does or did.
    func line(about member: TeamMember) -> String {
        standingLine(
            done: UInt32(member.tasks.count { $0.state == .done }), tasks: UInt32(member.tasks.count), standing: standing(of: member), status: status(of: member)
        )
    }

    /// What it does or did. The core decides what the line says, and has the words.
    func status(of member: TeamMember) -> String {
        if standing(of: member) == .resolved, let next = replacement(of: member) { return "Work goes on in “\(name(of: next))”" }
        let (open, answer) = (openQuestion(of: member), member.chat.last { $0.role == .assistant && $0.modelLine == nil }?.text)
        let says = sessionSaying(tree: tree, record: member.record(in: tree), holder: holder(of: member), hasAnswer: answer != nil, hasTasksLeft: tasksLeft(of: member) > 0)
        let others = says == .waitsForOthers ? sessions(of: member.id).filter { isAtWork($0.id) }.map(\.title) : []
        let fact = StandingFact(
            question: open?.text, asked: open?.question?.agent, answer: answer, progress: member.progress, others: others, remedy: says == .remedy ? inTheWay : nil,
            way: says == .waitsForWay ? (treePauses(tree: tree).contains(.offline) ? "Waiting for the network" : "Waiting for Tau") : nil
        )
        return standingWords(says: says, fact: fact, words: word)
    }

    /// What the person has to do before anybody can go on.
    private var inTheWay: String? {
        let reasons = treePauses(tree: tree)
        if reasons.contains(.signedOut) { return "Sign in to go on" }
        if reasons.contains(.noCredit) { return "Add credit to go on" }
        return reasons.contains(.modelPaused) ? "Choose another model to go on" : nil
    }
}

/// Why work ended without the result it was asked for, as the card says it. It is kept with the work and never stands in the
/// conversation, and it goes as soon as the work goes on.
nonisolated struct AnswerFailure: Codable, Hashable, Sendable {
    var words: String
    /// The model that did not answer.
    var model: String?
    /// When Tau says that it answers again.
    var backAt: Date?
    /// It can go on with “Resume”.
    var waits: Bool?
    /// Another model may do better.
    var hasOther: Bool?
    /// As a word, so that a newer app may know more of them.
    private var cause: String?

    var reason: TroubleCause {
        switch cause {
        case "signedOut": .signedOut
        case "noCredit": .noCredit
        case "told": .told
        default: waits == true ? .noAnswer : .told
        }
    }

    /// It is the work's alone, and the work is done: a test asks less, or one thing is not right.
    init(told words: String) { (self.words, cause) = (words, "told") }

    /// The model gave up or declined, or a request was no use.
    init(_ words: String, hasOther: Bool = false) { (self.words, waits, self.hasOther) = (words, true, hasOther) }

    /// No answer came. `model` is the one that was asked, and `name` what the person calls it.
    init(_ error: any Error, of model: String?, called name: String) {
        let fault = error.answerFault
        (self.model, waits) = (model, true)
        backAt = error.backIn.map { .now + TimeInterval($0) }
        switch fault {
        case .modelOut:
            words = outWords(model: name, back: outSays(backIn: error.backIn) == .outUntil ? backAt.map(Self.day) : nil)
            hasOther = true
        case .signedOut: (words, cause) = (message(for: error), "signedOut")
        case .noCredit: (words, cause) = (message(for: error), "noCredit")
        case .notAllowed:
            let company = if case PermissionError.missing(let company) = error { company } else { name }
            words = "\(company) is not allowed to get this project’s words yet. Allow it in the main conversation, or choose another model."
            hasOther = true
        case .refused: words = message(for: error)
        default:
            words = modelFailed(fault: fault) ? "\(name) did not answer. \(message(for: error))" : message(for: error)
            hasOther = modelFailed(fault: fault)
        }
    }

    /// Such as “Sunday at 01:00”.
    private static func day(_ date: Date) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        return Calendar.current.isDateInToday(date) ? "at \(time)" : "\(date.formatted(.dateTime.weekday(.wide))) at \(time)"
    }

    /// What can be done about it.
    func trouble(isCleared: Bool = false, isComing: Bool = false, isShared: Bool = false) -> Trouble {
        Trouble(cause: reason, waits: waits == true, isShared: isShared, isCleared: isCleared, isComing: isComing, hasOther: hasOther == true)
    }
}
