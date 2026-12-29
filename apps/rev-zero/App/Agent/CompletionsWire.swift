import Foundation

/// The chat completions wire, for Gemini and for the open models that Together AI runs: Kimi, GLM, MiniMax and DeepSeek.
/// Like `OpenAIWire`, it changes only the envelope.
nonisolated enum CompletionsWire {
    static func request(_ sealed: SealedRequest) -> JSONValue {
        let (body, model) = (sealed.body, sealed.model)
        let isGoogle = model.hasPrefix("google-")
        let instructions = (body["system"]?.array ?? []).compactMap { $0["text"]?.string }.joined(separator: "\n\n")
        var request: [String: JSONValue] = [
            "model": .string(model),
            "stream": true,
            "stream_options": ["include_usage": true],
            "messages": .array([["role": "system", "content": .string(instructions)]] + (body["messages"]?.array ?? []).flatMap(messages)),
            "tools": .array((body["tools"]?.array ?? []).map { tool in
                ["type": "function", "function": [
                    "name": tool["name"] ?? .null, "description": tool["description"] ?? .null, "parameters": tool["input_schema"] ?? .null,
                ]]
            }),
        ]
        // Some suppliers refuse an empty list.
        if body["tools"]?.array?.isEmpty != false { request["tools"] = nil }
        // Tau takes the one name each supplier knows the limit by.
        let isPlain = model.hasPrefix("together-") || model.hasPrefix("moonshot-")
        request[isPlain ? "max_tokens" : "max_completion_tokens"] = body["max_tokens"] ?? .null
        if isGoogle {
            let effort = body["output_config"]?["effort"]?.string ?? "medium"
            request["extra_body"] = ["google": [
                "thinking_config": ["include_thoughts": true, "thinking_level": .string(effort.uppercased())],
                "thought_tag_marker": "think",
            ]]
        }
        return .object(request)
    }

    private static func messages(_ message: JSONValue) -> [JSONValue] {
        let blocks = message["content"]?.array ?? []
        if message["role"]?.string == "assistant" { return [answer(blocks)] }
        var results: [JSONValue] = []
        // A result can only hold words here, so its pictures follow in a message of their own.
        var pictures: [JSONValue] = []
        var words: [JSONValue] = []
        for block in blocks {
            guard block["type"]?.string == "tool_result" else {
                words.append(part(block))
                continue
            }
            let content = block["content"]?.array ?? []
            results.append([
                "role": "tool", "tool_call_id": block["tool_use_id"] ?? .null,
                "content": .string(content.compactMap { $0["text"]?.string }.joined(separator: "\n")),
            ])
            pictures += content.filter { $0["type"]?.string == "image" }.map(part)
        }
        if !pictures.isEmpty { words = [["type": "text", "text": "The pictures from these results, in order:"]] + pictures + words }
        return words.isEmpty ? results : results + [["role": "user", "content": .array(words)]]
    }

    private static func answer(_ blocks: [JSONValue]) -> JSONValue {
        func words(of type: String) -> String { blocks.filter { $0["type"]?.string == type }.compactMap { $0["text"]?.string }.joined(separator: "\n\n") }
        let (said, thought) = (words(of: "text"), words(of: "reasoning_content"))
        let calls = blocks.filter { $0["type"]?.string == "tool_use" }.map { block in
            var call: [String: JSONValue] = [
                "id": block["id"] ?? "", "type": "function", "function": ["name": block["name"] ?? "", "arguments": block.arguments],
            ]
            if let signature = block["signature"] { call["extra_content"] = ["google": ["thought_signature": signature]] }
            return JSONValue.object(call)
        }
        var message: [String: JSONValue] = ["role": "assistant", "content": said.isEmpty ? .null : .string(said)]
        if !calls.isEmpty { message["tool_calls"] = .array(calls) }
        if !thought.isEmpty { message["reasoning_content"] = .string(thought) }
        return .object(message)
    }

    private static func part(_ block: JSONValue) -> JSONValue {
        guard block["type"]?.string == "image", let source = block["source"] else { return ["type": "text", "text": block["text"] ?? ""] }
        return ["type": "image_url", "image_url": [
            "url": .string("data:\(source["media_type"]?.string ?? "");base64,\(source["data"]?.string ?? "")"),
        ]]
    }
}

/// The assembler for chat completions. Pure, like `ReplyAssembler`.
nonisolated struct CompletionsAssembler: Assembler {
    private struct Call {
        var index: Int
        var id: String
        var name = ""
        var arguments = ""
        /// Gemini refuses the next step of a turn without it.
        var signature: String?
    }

    private var said = ""
    private var stopReason: String?
    private var calls: [Call] = []
    private var thinking = Thinking()
    /// What an open model thought. It works on from there in the next step.
    private var reasoning = ""

    /// Only the end of the stream finishes it.
    var isFinished: Bool { false }

    /// Returns new text to show, if the event carries any.
    mutating func take(_ event: JSONValue) throws -> String? {
        if let error = event["error"], error != .null { throw GatewayError.stream(error["message"]?.string) }
        guard let choice = event["choices"]?.array?.first else { return nil }
        if let reason = choice["finish_reason"]?.string { stopReason = reason }
        guard let delta = choice["delta"] else { return nil }
        reasoning += delta["reasoning_content"]?.string ?? delta["reasoning"]?.string ?? ""
        for call in delta["tool_calls"]?.array ?? [] { take(call: call) }
        let text = thinking.words(in: delta["content"]?.string ?? "", isThought: delta["extra_content"]?["google"]?["thought"]?.bool == true, isFirst: said.isEmpty)
        said += text
        return text.isEmpty ? nil : text
    }

    /// The pieces of a call share its index, and only the first has to carry its id.
    private mutating func take(call piece: JSONValue) {
        let index = piece["index"]?.number.flatMap(Int.init(exactly:)) ?? 0
        let id = piece["id"]?.string ?? ""
        var place = calls.lastIndex { $0.index == index }
        if let known = place, !id.isEmpty, !calls[known].id.isEmpty, calls[known].id != id { place = nil }
        if place == nil { calls.append(Call(index: index, id: id)) }
        let at = place ?? calls.count - 1
        if calls[at].id.isEmpty { calls[at].id = id }
        if calls[at].name.isEmpty { calls[at].name = piece["function"]?["name"]?.string ?? "" }
        calls[at].arguments += piece["function"]?["arguments"]?.string ?? ""
        calls[at].signature = piece["extra_content"]?["google"]?["thought_signature"]?.string ?? calls[at].signature
    }

    var reply: Reply {
        var reply = Reply(text: said)
        switch stopReason {
        case nil: break
        case "length": reply.stopReason = "max_tokens"
        case "content_filter": reply.stopReason = "refusal"
        // Some say `stop` also when they call a tool.
        default: reply.stopReason = calls.isEmpty ? "end_turn" : "tool_use"
        }
        if !reasoning.isEmpty { reply.content.append(["type": "reasoning_content", "text": .string(reasoning)]) }
        if !said.isEmpty { reply.content.append(["type": "text", "text": .string(said)]) }
        for call in calls {
            let input = call.arguments.isEmpty ? .object([:]) : try? JSONDecoder().decode(JSONValue.self, from: Data(call.arguments.utf8))
            reply.calls.append(ToolCall(id: call.id, name: call.name, input: input))
            reply.content.append(.call(.string(call.id), .string(call.name), call.arguments, signature: call.signature))
        }
        return reply
    }
}

/// Keeps a model's thoughts out of what it says, where both come as one text with `<think>` around the thoughts.
nonisolated private struct Thinking {
    private enum Stage { case speaking, marked, tagged }
    private var stage = Stage.speaking
    private var thought = ""

    /// The words of `text` that are for the person. `isThought`: Gemini marks its thoughts, all but the piece that ends them.
    mutating func words(in text: String, isThought: Bool, isFirst: Bool) -> String {
        if stage == .speaking {
            let isTagged = isFirst && text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("<think>")
            guard isThought || isTagged else { return text }
            stage = isThought ? .marked : .tagged
            thought = ""
        }
        thought += text
        if let end = thought.range(of: "</think>") {
            stage = .speaking
            return String(thought[end.upperBound...].drop(while: \.isWhitespace))
        }
        // Only what is marked is a thought of Gemini's, also when it never closed the last one.
        guard stage == .marked, !isThought else { return "" }
        stage = .speaking
        return text
    }
}

nonisolated extension JSONValue {
    /// A message for a model that cannot see. It is told where a picture was, so that it does not claim to have looked.
    var withoutPictures: JSONValue {
        replacingPictures(with: "(A picture was here. You cannot see pictures. Say so if it matters to the person.)")
    }

    func replacingPictures(with words: String) -> JSONValue {
        switch self {
        case .object(let members) where members["type"]?.string == "image":
            ["type": "text", "text": .string(words)]
        case .object(let members):
            .object(members.merging(members["content"].map { ["content": $0.replacingPictures(with: words)] } ?? [:]) { _, new in new })
        case .array(let items): .array(items.map { $0.replacingPictures(with: words) })
        default: self
        }
    }
}
