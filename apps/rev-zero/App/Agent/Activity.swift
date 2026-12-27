import Foundation

/// What the assistant is doing now. There is one, and every place that shows it reads the same: the conversation, the
/// project's row in the list, the bar, and the Lock Screen through `AwayWork`.
struct Activity: Equatable {
    /// In the person's words, such as “Building the model”.
    let words: String
    /// When the request began.
    let start: Date
}

extension AgentSession {
    /// Nothing while nobody has asked for anything.
    var activity: Activity? {
        guard isWorking, let began else { return nil }
        let words = app.language.isLoading ? "Getting the model ready" : progress
        return words.isEmpty ? nil : Activity(words: words, start: began)
    }

    /// What it is doing in one project. It works in the open one only: leaving a project ends its work.
    func activity(in project: UUID) -> Activity? { app.document?.id == project ? activity : nil }
}
