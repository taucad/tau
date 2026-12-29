import CryptoKit
import Foundation
import RevZeroCore

/// Under what an answer was made: by which model, and after what. It is kept with the answer.
nonisolated struct Made: Sendable, Equatable {
    var model: String
    /// The digest of the instructions, the tools and all that was said before, without what the model thought.
    var after: String

    init(model: String, after: String) { (self.model, self.after) = (model, after) }

    init?(_ value: JSONValue?) {
        guard let model = value?["model"]?.string, let after = value?["after"]?.string else { return nil }
        self.init(model: model, after: after)
    }

    var value: JSONValue { ["model": .string(model), "after": .string(after)] }
}

/// A request that no supplier refuses for what is in its conversation. `Wire` takes nothing else, and only `init(_:)` makes
/// one, so nothing leaves the device without the rules in `replay.rs`.
///
/// The app composes a request as if nothing had ever changed. Here it is put right, from what is in it alone: thoughts that
/// no longer fit are left out, each call gets one result, blank words go, and the person speaks first and last.
///
/// Whatever wire an answer came by, it is kept as blocks of one form: `text`, `tool_use`, and what the model thought.
/// So a conversation can go on with another supplier's model.
nonisolated struct SealedRequest {
    let wire: Wire
    let body: JSONValue
    /// What the answer to this request is made under.
    let made: Made

    var model: String { made.model }

    init(_ composed: JSONValue) {
        let model = composed["model"]?.string ?? ""
        wire = Wire(for: model) ?? .messages
        var sealing = Sealing(model: model, under: [composed["system"] ?? .null, composed["tools"] ?? .null])
        for message in composed["messages"]?.array ?? [] { sealing.add(message) }
        sealing.end()
        made = Made(model: model, after: sealing.digest.hex)
        guard case .object(var members) = composed else {
            body = composed
            return
        }
        members["messages"] = .array(sealing.messages(for: ThoughtKind(for: model)))
        body = .object(members)
    }
}

nonisolated extension Reply {
    /// The answer as it goes into the conversation.
    var message: JSONValue {
        var message: [String: JSONValue] = ["role": "assistant", "content": .array(content.isEmpty ? [["type": "text", "text": "Done."]] : content)]
        if let made { message["made"] = made.value }
        return .object(message)
    }
}

nonisolated private extension ThoughtKind {
    init(for model: String) {
        self = switch Wire(for: model) {
        case .messages, .responses, nil: .bound
        case .completions: model.hasPrefix("google-") ? .marked : .plain
        }
    }
}

/// Goes through a conversation once, from the first message to the last.
nonisolated private struct Sealing {
    private struct Entry {
        var role: String
        var blocks: [JSONValue]
        /// Whose thoughts are in it, and whether all before it is as it was then.
        var isOwn = false
        var fits = false
    }

    private let model: String
    private var entries: [Entry] = []
    private(set) var digest: Data
    private var spoke = Spoke.nobody
    /// Every name a call was sent under.
    private var stands: [String: CallStands] = [:]
    /// The last answer's calls that have no result, in order: the names they came with, and the ones they are sent under.
    private var waiting: [(name: String, sent: String)] = []
    private var count = 0

    init(model: String, under parts: [JSONValue]) {
        self.model = model
        digest = Data(SHA256.hash(data: Data(([.string(model)] + parts).map { $0.withoutMarks.text }.joined(separator: "\n").utf8)))
    }

    mutating func add(_ message: JSONValue) {
        let blocks = (message["content"]?.array ?? []).flatMap(\.inOneForm).filter { !$0.isBlank }
        if message["role"]?.string == "assistant" { addAnswer(blocks, Made(message["made"])) } else { addWords(blocks) }
    }

    mutating func end() { fill(before: .end) }

    private mutating func addAnswer(_ blocks: [JSONValue], _ made: Made?) {
        fill(before: .model)
        let isOwn = made?.model == model
        var entry = Entry(role: "assistant", blocks: [], isOwn: isOwn, fits: isOwn && made?.after == digest.hex)
        for block in blocks {
            guard case .object(var call) = block, block["type"]?.string == "tool_use" else {
                entry.blocks.append(block)
                continue
            }
            count += 1
            let name = block["id"]?.string ?? ""
            let keeps = replayKeepsName(sameModel: isOwn, call: stands[name] ?? .unknown, isEmpty: name.isEmpty)
            let sent = keeps ? name : freeName()
            call["id"] = .string(sent)
            stands[sent] = .waits
            waiting.append((name, sent))
            entry.blocks.append(.object(call))
        }
        // Suppliers refuse an answer with nothing in it, and OpenAI refuses thoughts that nothing follows.
        if let last = entry.blocks.lastIndex(where: { !$0.isThought }) {
            entry.blocks.removeSubrange((last + 1)...)
        } else {
            entry.blocks = [["type": "text", "text": "Done."]]
        }
        spoke = waiting.isEmpty ? .model : .modelWaits
        append(entry)
    }

    private mutating func addWords(_ blocks: [JSONValue]) {
        var (results, words): ([JSONValue], [JSONValue]) = ([], [])
        for block in blocks {
            guard case .object(var result) = block, block["type"]?.string == "tool_result" else {
                words.append(block)
                continue
            }
            let name = block["tool_use_id"]?.string ?? ""
            guard let place = waiting.firstIndex(where: { $0.name == name }) else { continue }
            let sent = waiting[place].sent
            guard replayKeepsResult(call: stands[sent] ?? .unknown) else { continue }
            result["tool_use_id"] = .string(sent)
            let content = (block["content"]?.array ?? []).filter { !$0.isBlank }
            result["content"] = .array(content.isEmpty ? [["type": "text", "text": "(Nothing.)"]] : content)
            stands[sent] = .answered
            waiting.remove(at: place)
            results.append(.object(result))
        }
        if replayFill(last: spoke, next: .person) == .results { results += missing() }
        guard !results.isEmpty || !words.isEmpty else { return }
        spoke = .person
        // Results come first; Anthropic wants that.
        append(Entry(role: "user", blocks: results + words))
    }

    private mutating func fill(before next: Speaks) {
        switch replayFill(last: spoke, next: next) {
        case .nothing: return
        case .results: append(Entry(role: "user", blocks: missing()))
        case .words: append(Entry(role: "user", blocks: [["type": "text", "text": "(From the app:) Go on."]]))
        }
        spoke = .person
    }

    private mutating func missing() -> [JSONValue] {
        defer { waiting = [] }
        return waiting.map { call in
            stands[call.sent] = .answered
            return [
                "type": "tool_result", "tool_use_id": .string(call.sent), "content": [["type": "text", "text": "It did not run."]], "is_error": true,
            ]
        }
    }

    private func freeName() -> String {
        var name = "call_\(count)"
        while stands[name] != nil { name += "_" }
        return name
    }

    private mutating func append(_ entry: Entry) {
        entries.append(entry)
        let words: JSONValue = [.string(entry.role), .array(entry.blocks.filter { !$0.isThought }.map(\.withoutMarks))]
        digest = Data(SHA256.hash(data: digest + Data(words.text.utf8)))
    }

    /// The conversation with the thoughts that may go back.
    func messages(for kind: ThoughtKind) -> [JSONValue] {
        // Google's turn goes on after the last words that are not a tool's. Pictures in results go to it as such words.
        let turn = entries.lastIndex { $0.role == "user" && $0.blocks.contains { $0["type"]?.string != "tool_result" || $0.holdsPicture } } ?? -1
        return entries.enumerated().map { place, entry in
            guard entry.role == "assistant" else { return ["role": "user", "content": .array(entry.blocks)] }
            let first = entry.blocks.firstIndex { $0["type"]?.string == "tool_use" }
            let blocks = entry.blocks.enumerated().compactMap { index, block -> JSONValue? in
                func replayed(_ isWhole: Bool, isNeeded: Bool = false) -> Replayed {
                    replayThought(kind: kind, sameModel: entry.isOwn, fits: entry.fits, whole: isWhole, needed: isNeeded)
                }
                if block.isThought { return replayed(block.isWholeThought) == .sent ? block : nil }
                guard case .object(var call) = block, block["type"]?.string == "tool_use" else { return block }
                // The mark is Google's, and no other supplier takes it.
                switch kind != .marked ? .leftOut : replayed(call["signature"]?.string?.isEmpty == false, isNeeded: place > turn && index == first) {
                case .sent: break
                case .leftOut: call["signature"] = nil
                // What Google documents for a call whose mark was lost.
                case .standIn: call["signature"] = "skip_thought_signature_validator"
                }
                return .object(call)
            }
            return ["role": "assistant", "content": .array(blocks)]
        }
    }
}

nonisolated private extension Data {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

nonisolated private extension JSONValue {
    var isThought: Bool { ["thinking", "redacted_thinking", "reasoning", "reasoning_content"].contains(self["type"]?.string) }

    /// An answer that is cut off can end in a thought without its signature.
    var isWholeThought: Bool {
        let seal = switch self["type"]?.string {
        case "thinking": self["signature"]
        case "redacted_thinking": self["data"]
        case "reasoning": self["encrypted_content"]
        default: self["text"]
        }
        return seal?.string?.isEmpty == false
    }

    /// Suppliers refuse words that are only spaces.
    var isBlank: Bool { self["type"]?.string == "text" && (self["text"]?.string ?? "").allSatisfy(\.isWhitespace) }

    var holdsPicture: Bool { self["content"]?.array?.contains { $0["type"]?.string == "image" } == true }

    /// Without what may change while the words stay: where the provider's cache ends, and Google's mark on a call.
    var withoutMarks: JSONValue {
        switch self {
        case .array(let items): return .array(items.map(\.withoutMarks))
        case .object(var members):
            members["cache_control"] = nil
            if members["type"]?.string == "tool_use" { members["signature"] = nil }
            if let content = members["content"] { members["content"] = content.withoutMarks }
            return .object(members)
        default: return self
        }
    }

    /// A block as every wire keeps it now. A project saved by an older version can hold a supplier's own form.
    var inOneForm: [JSONValue] {
        if self["role"]?.string == "assistant" {
            let calls = (self["tool_calls"]?.array ?? []).map { call in
                JSONValue.call(call["id"], call["function"]?["name"], call["function"]?["arguments"]?.string ?? "")
            }
            return [["type": "text", "text": .string(self["content"]?.string ?? "")]] + calls
        }
        switch self["type"]?.string {
        case "message": return [["type": "text", "text": .string((self["content"]?.array ?? []).compactMap { $0["text"]?.string }.joined())]]
        case "function_call": return [.call(self["call_id"], self["name"], self["arguments"]?.string ?? "")]
        default: return [self]
        }
    }
}

nonisolated extension JSONValue {
    /// A model's call in the form the app keeps. The arguments stay as they were written, so that the provider's cache
    /// holds. Suppliers refuse the ones that were cut off.
    static func call(_ id: JSONValue?, _ name: JSONValue?, _ arguments: String, signature: String? = nil) -> JSONValue {
        let input = try? JSONDecoder().decode(JSONValue.self, from: Data(arguments.utf8))
        var call: [String: JSONValue] = ["type": "tool_use", "id": id ?? "", "name": name ?? "", "input": input ?? [:]]
        if input != nil { call["arguments"] = .string(arguments) }
        if let signature { call["signature"] = .string(signature) }
        return .object(call)
    }

    /// The arguments of a call as text, for the wires that want them so.
    var arguments: JSONValue { self["arguments"] ?? .string((self["input"] ?? [:]).text) }
}
