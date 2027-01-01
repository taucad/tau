import Foundation
import RevZeroCore

/// What one agent can know of the others: who there is to write to, how far each is and what was said in it. So work goes to
/// the session that had it, and no second one is started for it.
extension Team {
    /// Whether there are threads, which the assistant can write to also when it starts nobody.
    var hasThreads: Bool { members.contains { $0.role == .thread } }
    /// Whether the assistant is not the only one that works on the project.
    var hasOthers: Bool { hasThreads || members.contains { $0.id != 0 && isAtWork($0.id) } }

    /// Whom an agent may write to besides the one that started it: those it started and, for a thread, the threads beside it.
    /// A worker that has finished is started again for that, so it is not among them where its starter works alone.
    func reach(of member: TeamMember) -> [TeamMember] {
        let starts = member.role.starts(in: topology)
        func isReached(_ other: TeamMember, _ kinship: Kinship) -> Bool {
            sessionInReach(
                kinship: kinship, areThreads: member.role == .thread, isThread: other.role == .thread, isAside: other.aside != nil,
                startsAgain: starts.contains(other.role)
            )
        }
        return sessions(of: member.id).filter { isReached($0, .below) }
            + sessions(of: member.starter).filter { isReached($0, $0 === member ? .itself : .beside) }
    }

    /// One that was started for the same work before, going by its title. Two may have one.
    func namesake(of title: String, _ role: AgentRole, startedBy member: TeamMember) -> TeamMember? {
        let alike = sessions(of: member.id).filter { $0.role == role }
        return RevZeroCore.namesake(title: title, titles: alike.map(\.title)).map { alike[Int($0)] }
    }

    /// The others, for the start of a turn. `nil` when there are none, or when the agent writes to nobody.
    func roster(for member: TeamMember) -> String? {
        guard member.role == .coordinator || member.role == .thread else { return nil }
        return rosterWords(sessions: reach(of: member).map(namedFact))
    }

    /// Such as: 3 “Suspension” (thread, idle): 3 of 3 tasks · The springs are in.
    func line(naming member: TeamMember) -> String { namedLine(session: namedFact(member)) }

    private func namedFact(_ member: TeamMember) -> NamedFact {
        NamedFact(
            number: member.number, title: member.title, role: member.role.name, state: standing(of: member).name, isHalted: member.halt != nil,
            line: line(about: member), changed: UInt64(max(member.changedAt.timeIntervalSince1970 * 1_000, 0)),
            model: member.role == .thread ? modelTitle(of: member) : nil, replacedBy: replacement(of: member)?.number
        )
    }

    /// The newest messages of a session, as another agent reads them. The core leaves out what was said to a model on this
    /// device.
    func transcript(of member: TeamMember, last count: Int?) -> String {
        let chat = member.id == 0 ? conversation : member.chat
        return transcriptWords(
            head: member.id == 0 ? "The main conversation" : line(naming: member),
            tasks: member.tasks.map { "Task, \($0.state.rawValue): \($0.title)" },
            chat: chat.filter { $0.modelLine == nil }.map { ToldFact(speaker: speaker(of: $0), words: words(of: $0), staysHere: $0.staysHere == true) },
            asked: count.map(Int64.init), below: member.id == 0 ? [] : sessions(of: member.id).map(line(naming:))
        )
    }

    /// A question is read with what became of it, also where it stands for one of another session.
    func words(of entry: ChatEntry) -> String {
        guard let link = entry.asks else { return ChatEntry.told(entry.questionInWords, number: number(of: entry)) }
        let found = question(at: link)
        return askedElsewhere(title: found?.session.title ?? link.title, question: found?.entry.questionInWords ?? entry.text)
    }

    private func speaker(of entry: ChatEntry) -> ToldBy {
        switch entry.role {
        case .assistant: .itself
        case .problem: .app
        case .person:
            switch entry.author.flatMap({ UInt32($0) }) {
            case nil: .person
            case 0: .main
            case let id?: .session(title: title(of: id))
            }
        }
    }
}
