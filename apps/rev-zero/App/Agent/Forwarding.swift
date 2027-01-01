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

    mutating func keep(_ pictures: [Attachment], of entry: ChatEntry.ID) {
        guard !pictures.isEmpty else { return }
        kept.append((entry, pictures))
        kept.removeFirst(Int(oldestThatGo(list: .sentPictures, count: UInt32(kept.count))))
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
        let written: [(entry: ChatEntry, from: Forwarded)] = if member.id == 0, !reading.isEmpty {
            // It reads copies of what the person wrote in other conversations.
            reading.compactMap { copy in
                copy.session.chat.first { $0.id == copy.entry }.map { ($0, Forwarded(conversation: copy.session.id, title: copy.session.title, entry: $0.id)) }
            }
        } else {
            (member.id == 0 ? conversation : member.chat).map { ($0, $0.forwarded ?? Forwarded(conversation: member.id, title: member.id == 0 ? "" : member.title, entry: $0.id)) }
        }
        let facts = written.map { entry, from in
            WrittenFact(entry: from.entry.uuidString, byPerson: entry.role == .person, byAgent: entry.author != nil, isQuestion: entry.asks != nil, staysHere: entry.staysHere == true)
        }
        let has = (reader?.chat ?? []).flatMap { [$0.id, $0.forwarded?.entry].compactMap { $0?.uuidString } }
        return forwardedPlaces(written: facts, has: has, asked: Int64(count))?.map { place in
            let (message, from) = written[Int(place)]
            let pictures = (message.shown ?? []).compactMap(sentPicture)
            let words = forwardedWords(text: message.text, session: from.conversation == 0 ? nil : title(of: from.conversation), lacksPictures: (message.pictures ?? 0) > pictures.count)
            return Forwarding(
                entry: ChatEntry(role: .person, text: message.text, pictures: message.pictures, shown: message.shown, forwarded: from),
                blocks: [["type": "text", "text": .string(words)]] + pictures.map(Attachment.block)
            )
        }
    }
}
