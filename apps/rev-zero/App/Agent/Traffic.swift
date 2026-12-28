import Foundation

/// What went between one conversation and the others for one answer, by the way it went.
///
/// Sessions stand below the one that started them. What goes down to them or comes up from them is a row with an arc: under
/// the answer when it was sent, over it when the answer rests on it. What passes between a session and the one above it, or
/// one beside it, is summed up in a line.
struct Traffic {
    /// Came from sessions below, each once.
    var from: [Passed] = []
    /// Went to sessions below, each once. Not to one that has answered since.
    var to: [Passed] = []
    /// Everything else, in its order.
    var beside: [Passed] = []

    var isEmpty: Bool { from.isEmpty && to.isEmpty && beside.isEmpty }
}

extension Team {
    /// `id` is the session whose conversation it is, `0` the project's own.
    func traffic(_ passed: [Passed]?, of id: UInt32) -> Traffic {
        var traffic = Traffic()
        for item in passed ?? [] {
            guard isBelow(item, id) else {
                traffic.beside.append(item)
                continue
            }
            let isSame: (Passed) -> Bool = { [self] in number($0.other) == number(item.other) }
            traffic.to.removeAll(where: isSame)
            if item.isSent { traffic.to.append(item) } else if !traffic.from.contains(where: isSame) { traffic.from.append(item) }
        }
        return traffic
    }

    /// Each session once, by the first thing that passed.
    func once(_ passed: [Passed]) -> [Passed] {
        var seen: Set<UInt32> = []
        return passed.filter { seen.insert(number($0.other)).inserted }
    }

    /// What is written down in a session as said to it by another one.
    func passed(_ entry: ChatEntry, isTask: Bool) -> Passed? {
        guard entry.role == .person, let other = entry.author.flatMap({ UInt32($0) }) else { return nil }
        return Passed(id: entry.id, kind: isTask ? .task : .words, isSent: false, other: other, title: session(numbered: other)?.title ?? "", text: entry.text, at: entry.at)
    }

    /// The sessions of a conversation from before the app wrote down what was passed, by the last thing that was said about
    /// the request each was started for.
    func unnamed(in chat: [ChatEntry], and log: WorkLog?, of id: UInt32) -> [ChatEntry.ID: [Passed]] {
        let named = Set((chat.compactMap(\.work) + [log].compactMap(\.self)).flatMap { $0.passed ?? [] }.map { number($0.other) })
        var (rows, waiting) = ([ChatEntry.ID: [Passed]](), sessions(of: id).filter { !named.contains($0.id) })
        guard !waiting.isEmpty else { return [:] }
        var request: ChatEntry.ID?
        for (place, entry) in chat.enumerated() {
            if entry.role == .person { request = entry.id }
            let isLast = place == chat.count - 1
            guard isLast || chat[place + 1].role == .person else { continue }
            let its = waiting.filter { $0.request == request || $0.request == nil || isLast }
            if !its.isEmpty { rows[entry.id] = its.map { Passed(kind: .task, isSent: true, other: $0.id, title: $0.title, at: nil) } }
            waiting.removeAll { member in its.contains { $0 === member } }
        }
        return rows
    }

    /// The number it has now.
    private func number(_ id: UInt32) -> UInt32 { session(numbered: id)?.id ?? id }

    private func isBelow(_ item: Passed, _ id: UInt32) -> Bool {
        guard item.other != 0 else { return false }
        // Everything is below the project's own conversation, also what is gone.
        return id == 0 || session(numbered: item.other)?.starter == id
    }
}

nonisolated extension String {
    /// The assistant names a session as a link to its number, `[Lid](#3)`. Where nothing can be tapped, its name is left.
    var withoutSessionLinks: String { replacing(/\[([^\]]+)\]\(#\d+\)/) { String($0.output.1) } }
}
