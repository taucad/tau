import Foundation

/// What the assistant is doing now. There is one for each project, and every place that shows it reads the same: the conversation, the
/// project's row in the list, the bar, and the Lock Screen through `AwayWork`.
struct Activity: Equatable {
    /// In the person's words, such as “Building the model”.
    let words: String
    /// When it began to do this. How long the whole request took is said when it is over.
    let start: Date
}

extension AgentSession {
    /// Nothing while nobody has asked for anything.
    var activity: Activity? {
        guard isAtWork, let began else { return nil }
        guard isWorking else {
            // Beside an open project its threads are in sight.
            return app.agent === self ? nil : Activity(words: "Its \((team?.word ?? .session).many) are at work", start: began)
        }
        let words = app.language.isLoading ? "Getting the model ready" : progress
        return words.isEmpty ? nil : Activity(words: words, start: log?.since ?? began)
    }
}
