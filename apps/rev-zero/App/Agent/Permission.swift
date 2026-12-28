import Foundation

/// Whether anything may go to an outside AI. The person says so for each company by name, before the first request that
/// goes to it, and can take it back in Settings. Apple asks for the names (App Review 5.1.2).
nonisolated enum PermissionError: LocalizedError {
    /// The person has not allowed this company yet.
    case missing(String)
    /// Neither Tau's list nor the model's id says who runs it, so there is no name to ask with.
    case unnamed

    static let question = "May Rev0 send your requests to an outside AI?"
    var errorDescription: String? {
        switch self {
        case .missing: Self.question
        case .unnamed: "Rev0 does not know which company runs this model, so nothing was sent. Pick another model to go on."
        }
    }
}

/// What goes out and to whom, in the same words wherever it is said.
nonisolated enum Sending {
    /// Who hears a spoken conversation.
    static let voiceRecipient = "OpenAI"
    static let voice = "When you talk with the assistant, your voice goes to Tau and to \(voiceRecipient), until you end the conversation."

    static func request(to companies: [String]) -> String {
        "Your words, your instructions, any pictures and files you add, your model and pictures of it go to Tau and to the company that runs the model you use: \(companies.formatted(.list(type: .or)))."
    }
}
