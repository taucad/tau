import Foundation

public enum LanguageError: Error {
    /// The simulator has no graphics processor MLX can use.
    case unavailable
    case notLoaded
    case damaged(String)
}

/// The opening and closing marks around what each role says. The list of models has them.
public struct ChatFormat: Sendable, Codable {
    public var system, user, assistant: [String]
    /// What ends a reply.
    public var stop: [String]

    public init(system: [String], user: [String], assistant: [String], stop: [String]) {
        self.system = system
        self.user = user
        self.assistant = assistant
        self.stop = stop
    }

    /// The conversation as the model reads it, up to where its reply starts.
    func prompt(_ turns: [ChatTurn], with tokenizer: BPETokenizer) -> [Int] {
        turns.flatMap { turn in
            let marks = marks(of: turn.role)
            // What a turn says cannot end it: a mark inside it is plain text.
            return tokenizer.tokens(marks.first ?? "", marks: true)
                + tokenizer.tokens(turn.text.trimmingCharacters(in: .whitespacesAndNewlines), marks: false)
                + tokenizer.tokens(marks.dropFirst().first ?? "", marks: true)
        } + tokenizer.tokens(assistant.first ?? "", marks: true)
    }

    private func marks(of role: ChatTurn.Role) -> [String] {
        switch role {
        case .system: system
        case .user: user
        case .assistant: assistant
        }
    }
}

public struct ChatTurn: Sendable, Codable {
    public enum Role: String, Sendable, Codable { case system, user, assistant }

    public var role: Role
    public var text: String

    public init(_ role: Role, _ text: String) {
        self.role = role
        self.text = text
    }
}
