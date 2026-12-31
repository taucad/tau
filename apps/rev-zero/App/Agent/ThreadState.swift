import Foundation
import RevZeroCore

extension ThreadState {
    /// For the models.
    nonisolated var name: String { threadStateName(state: self) }
}

extension SessionMark {
    /// What it means, for VoiceOver, and the heading over those that have it on the page of all sessions.
    var title: String { markTitle(mark: self) }
}

extension Team {
    /// Every thread there ever was, the newest first.
    var threads: [TeamMember] { members.filter { $0.role == .thread }.sorted { $0.changedAt > $1.changedAt } }

    /// The core decides (`thread_state`).
    func state(of member: TeamMember) -> ThreadState {
        threadState(isThread: member.role == .thread, seat: seat(of: member), hasOther: isWithOther(member))
    }

    private func seat(of member: TeamMember) -> SessionSeat {
        if let aside = member.aside { return .left(outcome: aside.outcome, isResolved: aside.isResolved) }
        return agent(member.id).map { .taken(phase: $0.phase, outcome: $0.outcome) } ?? .unknown
    }

    /// Whether another agent has its question.
    private func isWithOther(_ member: TeamMember) -> Bool { openQuestion(of: member)?.question?.isWithPerson == false }

    /// The one mark that stands beside its name everywhere: the most unresolved of itself and its tasks. The core decides.
    func mark(of member: TeamMember) -> SessionMark {
        sessionMark(
            stands: stands(of: member), isMoving: isMoving,
            open: UInt32(member.tasks.count { $0.state == .open }), doing: UInt32(member.tasks.count { $0.state == .doing })
        )
    }

    /// How it stands by itself, whatever its tasks say.
    func stands(of member: TeamMember) -> SessionStands {
        sessionStands(isThread: member.role == .thread, seat: seat(of: member), hasOther: isWithOther(member))
    }

    /// Under which heading each session stands, with everything it started, by its number.
    var headings: [UInt32: SessionMark] {
        Dictionary(zip(members.map(\.id), sessionHeadings(family: family, marks: members.map(mark))), uniquingKeysWith: { first, _ in first })
    }

    private var family: [Kin] { members.map { Kin(number: $0.id, starter: $0.starter) } }

    /// Whether it said something that the person has not seen.
    func hasNews(_ member: TeamMember) -> Bool {
        guard let last = member.chat.last(where: { $0.role != .person })?.at else { return false }
        return last > member.seenAt
    }

    /// Whether it gets on at this moment, and does not stand still with everything else.
    func isMoving(_ member: TeamMember) -> Bool { isMoving && isAtWork(member.id) }

    /// The sessions that one of them started, the oldest first. `0` is the project's own conversation, which also has those
    /// whose starter is gone for good.
    func sessions(of id: UInt32) -> [TeamMember] {
        let here = Set(members.map(\.id))
        return members.filter { sessionUnder(id: $0.id, starter: $0.starter, isStarterHere: here.contains($0.starter), of: id) }.sorted { $0.id < $1.id }
    }

    /// From the project's own conversation down to this one.
    func path(to member: TeamMember) -> [TeamMember] {
        let path = sessionPath(family: family, to: member.id).map { members[Int($0)] }
        return path.isEmpty ? [member] : path
    }

    /// Whether it, or one it started, is at work or waits for the person.
    func isLive(_ member: TeamMember) -> Bool {
        ([member] + sessionsInside(family: family, of: member.id).map { members[Int($0)] }).contains { [.working, .waitingOnYou].contains(state(of: $0)) }
    }

    /// A session by any number it ever had.
    func session(numbered id: UInt32) -> TeamMember? {
        guard id != 0 else { return nil }
        return member(id) ?? members.first { $0.former.contains(id) }
    }

    /// One line about a session: how far its tasks are, and what it does or did.
    func line(about member: TeamMember) -> String {
        standingLine(done: UInt32(member.tasks.count { $0.state == .done }), tasks: UInt32(member.tasks.count), state: state(of: member), status: status(of: member))
    }

    /// What it does or did. The core decides what the line says, and has the words.
    func status(of member: TeamMember) -> String {
        let (open, answer) = (openQuestion(of: member), member.chat.last { $0.role == .assistant }?.text)
        let says = sessionSays(
            isThread: member.role == .thread, seat: seat(of: member), question: open?.question?.isWithPerson, isMoving: isMoving, hasAnswer: answer != nil
        )
        let others = says == .waitsForOthers ? sessions(of: member.id).filter { isAtWork($0.id) }.map(\.title) : []
        let fact = StandingFact(question: open?.text, asked: open?.question?.agent, answer: answer, progress: member.progress, others: others)
        return standingWords(says: says, fact: fact, words: word)
    }
}
