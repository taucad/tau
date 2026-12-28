import Foundation
import RevZeroCore

/// Something the person sent while the assistant works, until it goes in.
nonisolated struct FollowUp: Identifiable, Equatable {
    let id = UUID()
    let words: String
    let pictures: [Attachment]
    /// The question it answers with a tap.
    var answers: ChatEntry.ID?
    /// The project's agents have it, and read it when their coordinator is next asked. It cannot be taken back.
    var isHanded = false

    /// As the assistant gets it, in the middle of its work.
    var blocks: [JSONValue] {
        let words: JSONValue = ["type": "text", "text": .string("""
        The person writes while you work: \(words)

        (From the app: take this in and go on. What was asked before still counts, unless this changes it.)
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
