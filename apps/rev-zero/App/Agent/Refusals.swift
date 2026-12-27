import Foundation
import RevZeroCore

/// What Rev0 does not make (D178). The words are read on the device, in `core/src/refusal.rs`, before a request goes
/// anywhere, and again in what a model writes. App Review asks for such a filter (1.2).
nonisolated enum Refusals {
    static func reason(for request: String) -> Refusal? { refusalOfRequest(words: request) }

    /// A model can be long, so away from the main actor.
    @concurrent static func reason(forInput input: JSONValue) async -> Refusal? {
        refusalOfModel(text: input.words.joined(separator: "\n"))
    }
}

nonisolated extension Refusal {
    /// For the person.
    var plain: String {
        switch self {
        case .child, .sexual: "Rev0 does not make sexual content."
        case .hatred: "Rev0 does not make signs or words of hatred."
        case .weapon: "Rev0 does not make weapons that work, or parts for them."
        }
    }

    /// For the assistant, when it was about to make it.
    var brief: String { "Nothing was changed. \(plain) Do not try it in another way. Say so to the person in one sentence." }
}

private nonisolated extension JSONValue {
    /// Every text in it, but not what an edit takes away.
    var words: [String] {
        switch self {
        case .string(let text): [text]
        case .array(let items): items.flatMap(\.words)
        case .object(let members): members.filter { $0.key != "find" }.values.flatMap(\.words)
        case .null, .bool, .number: []
        }
    }
}
