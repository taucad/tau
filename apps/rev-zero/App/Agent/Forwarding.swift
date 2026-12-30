import Foundation
import RevZeroCore

/// Where words of the person stood first, when an agent passed them on to another one. The app copies the words. No model
/// writes anything in the person's name.
nonisolated struct Forwarded: Codable, Hashable, Sendable {
    /// The number of the conversation. `0` is the project's own.
    var conversation: UInt32
    /// What it was called then. Empty for the project's own.
    var title = ""
    /// The message there.
    var entry: UUID
}

/// The pictures that were sent last. The project keeps them as files, but a message can be shown or passed on before they
/// are written, and before there is a project.
nonisolated struct SentPictures: Sendable {
    private var kept: [(entry: ChatEntry.ID, pictures: [Attachment])] = []
    private static let limit = 6

    mutating func keep(_ pictures: [Attachment], of entry: ChatEntry.ID) {
        guard !pictures.isEmpty else { return }
        kept.append((entry, pictures))
        kept.removeFirst(max(0, kept.count - Self.limit))
    }

    subscript(entry: ChatEntry.ID) -> [Attachment] { kept.first { $0.entry == entry }?.pictures ?? [] }

    func picture(_ name: UUID) -> Attachment? { kept.lazy.flatMap(\.pictures).first { $0.id == name } }
}

/// A message of the person's on its way to another agent.
struct Forwarding {
    /// As it stands in the conversation of the one that gets it.
    var entry: ChatEntry
    /// As that agent reads it.
    var blocks: [JSONValue]
}

extension Team {
    /// The person's newest messages in the conversation that `member` reads, for `reader`, who has not got them yet. `nil`
    /// when the person has written nothing there. What stays on this device is never passed on.
    func forwarding(_ count: Int, from member: TeamMember, to reader: TeamMember?) -> [Forwarding]? {
        let written: [(entry: ChatEntry, from: Forwarded)]
        if member.id == 0, !reading.isEmpty {
            // It reads copies of what the person wrote in other conversations.
            written = reading.compactMap { copy in
                guard let entry = copy.session.chat.first(where: { $0.id == copy.entry }) else { return nil }
                return (entry: entry, from: Forwarded(conversation: copy.session.id, title: copy.session.title, entry: entry.id))
            }
        } else {
            written = (member.id == 0 ? conversation : member.chat)
                .filter { isPersonsToPass(byPerson: $0.role == .person, byAgent: $0.author != nil, isQuestion: $0.asks != nil, staysHere: $0.staysHere == true) }
                .map { (entry: $0, from: $0.forwarded ?? Forwarded(conversation: member.id, title: member.id == 0 ? "" : member.title, entry: $0.id)) }
        }
        guard !written.isEmpty else { return nil }
        let has = Set((reader?.chat ?? []).flatMap { [$0.id, $0.forwarded?.entry].compactMap(\.self) })
        return written.suffix(Int(passedOn(asked: Int64(count)))).filter { !has.contains($0.from.entry) }.map { message, from in
            let pictures = (message.shown ?? []).compactMap(sentPicture)
            let missing = (message.pictures ?? 0) > pictures.count ? "\n\n(From the app: They added pictures, which are no longer here.)" : ""
            let place = from.conversation == 0 ? "in the main conversation" : "in “\(title(of: from.conversation))”"
            let words = "The person wrote this \(place), and it is passed on to you word for word. It can hold more than your part.\n\(message.text)\(missing)"
            return Forwarding(
                entry: ChatEntry(role: .person, text: message.text, pictures: message.pictures, shown: message.shown, forwarded: from),
                blocks: [["type": "text", "text": .string(words)]] + pictures.map(Attachment.block)
            )
        }
    }
}
