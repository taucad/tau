import Foundation
import RevZeroCore

/// What one agent can know of the others: who there is to write to, how far each is and what was said in it. So work goes to
/// the session that had it, and no second one is started for it.
extension Team {
    nonisolated static let usuallyRead = 4
    nonisolated static let mostRead = 20
    /// How many a request names. The rest are one tool away.
    private static let mostNamed = 20
    /// The longest part of one message that another agent reads.
    private static let longest = 3_000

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

    /// One that was started for the same work before, going by its title.
    func namesake(of title: String, _ role: AgentRole, startedBy member: TeamMember) -> TeamMember? {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return sessions(of: member.id).last { $0.role == role && $0.title.lowercased() == title }
    }

    /// The others, for the start of a turn. `nil` when there are none, or when the agent writes to nobody.
    func roster(for member: TeamMember) -> String? {
        guard member.role == .coordinator || member.role == .thread else { return nil }
        let all = reach(of: member)
        let latest = Set(all.sorted { $0.changedAt > $1.changedAt }.prefix(Self.mostNamed).map(\.id))
        guard !latest.isEmpty else { return nil }
        let more = all.count > latest.count ? "\n\(all.count - latest.count) older ones are left out. list_agents shows them." : ""
        return "<sessions>\n\(all.filter { latest.contains($0.id) }.map(line(naming:)).joined(separator: "\n"))\(more)\n</sessions>"
    }

    /// Such as: 3 “Suspension” (thread, idle): 3 of 3 tasks · The springs are in.
    func line(naming member: TeamMember) -> String {
        "\(member.id) “\(member.title)” (\(member.role.name), \(state(of: member).name)\(member.halt == nil ? "" : ", stopped by the person")): \(line(about: member).prefix(200))"
    }

    /// The newest messages of a session, as another agent reads them.
    func transcript(of member: TeamMember, last count: Int) -> String {
        // What was said to a model on this device is not for the others.
        let chat = (member.id == 0 ? conversation : member.chat).filter { $0.staysHere != true }
        let said = chat.suffix(min(max(count, 1), Self.mostRead))
        var lines = [member.id == 0 ? "The main conversation" : line(naming: member)]
        lines += member.tasks.map { "Task, \($0.state.rawValue): \($0.title)" }
        if said.count < chat.count { lines.append("(\(chat.count - said.count) earlier messages are left out.)") }
        lines += said.map { entry in
            let words = words(of: entry)
            let text = words.count > Self.longest ? words.prefix(Self.longest) + " …" : words
            return "\(speaker(of: entry)): \(text)"
        }
        let below = member.id == 0 ? [] : sessions(of: member.id)
        if !below.isEmpty { lines.append("It started:\n" + below.map(line(naming:)).joined(separator: "\n")) }
        return lines.joined(separator: "\n")
    }

    /// A question is read with what became of it, also where it stands for one of another session.
    func words(of entry: ChatEntry) -> String {
        guard let link = entry.asks else { return entry.questionInWords }
        return "(From the app: “\(question(at: link)?.session.title ?? link.title)” asked: \(question(at: link)?.entry.questionInWords ?? entry.text))"
    }

    private func speaker(of entry: ChatEntry) -> String {
        switch entry.role {
        case .assistant: "It"
        case .problem: "The app"
        case .person:
            switch entry.author.flatMap({ UInt32($0) }) {
            case nil: "The person"
            case 0: "The main conversation"
            case let id?: "“\(title(of: id))”"
            }
        }
    }
}
