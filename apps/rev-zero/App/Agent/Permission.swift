import Foundation

/// Whether anything may go to an outside AI. The person says so once, before the first request, and can take it back in
/// Settings. Apple asks for this by name (App Review 5.1.2).
nonisolated enum PermissionError: LocalizedError {
    case missing

    static let question = "May Rev0 send your requests to an outside AI?"
    var errorDescription: String? { Self.question }
}

/// What goes out and to whom, in the same words wherever it is said.
nonisolated enum Sending {
    static let request = "Your words, your instructions, any pictures and files you add, your model and pictures of it go to Tau and to the AI service behind it, such as Anthropic or OpenAI."
    static let voice = "When you talk with the assistant, your voice goes to Tau and to OpenAI, until you end the conversation."
}
