import Foundation
import RevZeroCore

nonisolated extension ChatEntry {
    /// What the person sent.
    init(_ words: String, with pictures: [Attachment], staysHere: Bool? = nil, answers: ChatEntry.ID? = nil) {
        self.init(role: .person, text: words, pictures: pictures.isEmpty ? nil : pictures.count, shown: pictures.isEmpty ? nil : pictures.map(\.id), staysHere: staysHere, answers: answers)
    }
}

/// Something the person sent while the assistant works, until it goes in.
nonisolated struct FollowUp: Identifiable, Equatable {
    let id = UUID()
    let words: String
    let pictures: [Attachment]
    /// The question it answers with a tap.
    var answers: ChatEntry.ID?
    /// What the assistant has to know of the screen that it was written at.
    var aside: String?
    /// The project's agents have it, and read it when their coordinator is next asked. It cannot be taken back.
    var isHanded = false

    /// As the assistant gets it, in the middle of its work.
    var blocks: [JSONValue] {
        let words: JSONValue = ["type": "text", "text": .string("""
        The person writes while you work: \(words)

        (From the app: take this in and go on. What was asked before still counts, unless this changes it.\(aside.map { " \($0)" } ?? ""))
        """)]
        return [words] + pictures.map(\.block)
    }
}

/// What is written in the bar and not sent. There is one bar at a time, and one of these for all of them, so words
/// outlive the screen they were begun on while the assistant goes from one to the next.
nonisolated struct Draft: Equatable {
    var words = ""
    var pictures: [Attachment] = []

    /// Put something that was sent back before what is written now.
    mutating func take(back message: FollowUp) {
        words = [message.words, words].filter { !$0.isEmpty }.joined(separator: "\n")
        pictures = Array((message.pictures + pictures).prefix(Attachment.limit))
    }
}
