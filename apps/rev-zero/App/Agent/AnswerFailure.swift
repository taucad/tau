import Foundation
import RevZeroCore

/// Why work ended without the result it was asked for, as the card says it. It is kept with the work and never stands in the
/// conversation, and it goes as soon as the work goes on.
nonisolated struct AnswerFailure: Codable, Hashable, Sendable {
    var words: String
    /// The model that did not answer.
    var model: String?
    /// When Tau says that it answers again.
    var backAt: Date?
    /// It can go on with “Resume”.
    var waits: Bool?
    /// Another model may do better.
    var hasOther: Bool?
    /// As a word, so that a newer app may know more of them.
    private var cause: String?

    var reason: TroubleCause {
        switch cause {
        case "signedOut": .signedOut
        case "noCredit": .noCredit
        case "told": .told
        default: waits == true ? .noAnswer : .told
        }
    }

    /// It is the work's alone, and the work is done: a test asks less, or one thing is not right.
    init(told words: String) { (self.words, cause) = (words, "told") }

    /// The model gave up or declined, or a request was no use.
    init(_ words: String, hasOther: Bool = false) { (self.words, waits, self.hasOther) = (words, true, hasOther) }

    /// No answer came. `model` is the one that was asked, and `name` what the person calls it.
    init(_ error: any Error, of model: String?, called name: String) {
        let fault = error.answerFault
        (self.model, waits) = (model, true)
        backAt = error.backIn.map { .now + TimeInterval($0) }
        switch fault {
        case .modelOut:
            words = outWords(model: name, back: outSays(backIn: error.backIn) == .outUntil ? backAt.map(Self.day) : nil)
            hasOther = true
        case .signedOut: (words, cause) = (message(for: error), "signedOut")
        case .noCredit: (words, cause) = (message(for: error), "noCredit")
        case .notAllowed:
            let company = if case PermissionError.missing(let company) = error { company } else { name }
            words = "\(company) is not allowed to get this project’s words yet. Allow it in the main conversation, or choose another model."
            hasOther = true
        case .refused: words = message(for: error)
        default:
            words = modelFailed(fault: fault) ? "\(name) did not answer. \(message(for: error))" : message(for: error)
            hasOther = modelFailed(fault: fault)
        }
    }

    /// Such as “Sunday at 01:00”.
    private static func day(_ date: Date) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        return Calendar.current.isDateInToday(date) ? "at \(time)" : "\(date.formatted(.dateTime.weekday(.wide))) at \(time)"
    }

    /// What can be done about it.
    func trouble(isCleared: Bool = false, isComing: Bool = false, isShared: Bool = false) -> Trouble {
        Trouble(cause: reason, waits: waits == true, isShared: isShared, isCleared: isCleared, isComing: isComing, hasOther: hasOther == true)
    }
}
