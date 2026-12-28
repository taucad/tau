import Foundation

/// What was said aloud, by whom, in the order it was said.
///
/// The words come in pieces while both sides may talk. The last piece of what the person said is often written down when
/// the answer to it has begun, and some pieces are empty.
nonisolated struct Spoken: Sendable {
    struct Line: Sendable {
        var role: ChatEntry.Role
        var text: String
        /// Milliseconds into the conversation, where it begins.
        var start = 0.0
        /// The voice's “mm-hm” does not end what the person says, but its “how tall?” does.
        var isWhole: Bool { role == .person || text.count > 12 || text.contains("?") }
    }

    var lines: [Line] = []

    /// Whether this piece opens or goes on with what is being said now. One that is empty, or belongs to what the person
    /// said before the answer began, goes where it belongs and must not cut the answer in two.
    mutating func isNow(_ words: String, from role: ChatEntry.Role, at start: Double) -> Bool {
        let isEmpty = words.allSatisfy(\.isWhitespace)
        guard let last = lines.last, last.role != role else {
            if isEmpty, !lines.isEmpty { lines[lines.count - 1].text += words }
            return !isEmpty
        }
        if isEmpty { return false }
        guard role == .person, start < last.start, let place = lines.lastIndex(where: { $0.role == .person }) else { return true }
        lines[place].text += words
        return false
    }

    mutating func add(_ words: String, from role: ChatEntry.Role, at start: Double, isNew: Bool) {
        if lines.last?.role == role { lines[lines.count - 1].text += (isNew ? " " : "") + words } else { lines.append(Line(role: role, text: words, start: start)) }
    }
}
