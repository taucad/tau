import Foundation

/// OpenAI's Responses wire, for the models that speak it. Only the envelope differs: the app composes every request
/// for Anthropic's wire, and this turns it into the other one and its answer back into a `Reply`.
nonisolated enum OpenAIWire {
    static func request(_ request: SealedRequest) -> JSONValue {
        let body = request.body
        return [
            "model": body["model"] ?? .null,
            "stream": true,
            "store": false,
            "max_output_tokens": body["max_tokens"] ?? .null,
            "reasoning": ["effort": body["output_config"]?["effort"] ?? "medium"],
            // Nothing is stored there, so its reasoning travels with the conversation.
            "include": ["reasoning.encrypted_content"],
            "prompt_cache_key": "rev0",
            "instructions": .string((body["system"]?.array ?? []).compactMap { $0["text"]?.string }.joined(separator: "\n\n")),
            "tools": .array((body["tools"]?.array ?? []).map { tool in
                [
                    "type": "function", "name": tool["name"] ?? .null, "description": tool["description"] ?? .null,
                    "parameters": tool["input_schema"] ?? .null,
                ]
            }),
            "input": .array((body["messages"]?.array ?? []).flatMap(items)),
        ]
    }

    private static func items(_ message: JSONValue) -> [JSONValue] {
        let blocks = message["content"]?.array ?? []
        if message["role"]?.string == "assistant" {
            return blocks.map { block in
                switch block["type"]?.string {
                case "text": said(block["text"] ?? "")
                case "tool_use": ["type": "function_call", "call_id": block["id"] ?? "", "name": block["name"] ?? "", "arguments": block.arguments]
                // What it thought is an item of this wire already, kept by `ResponsesAssembler`.
                default: block
                }
            }
        }
        var items: [JSONValue] = []
        var words: [JSONValue] = []
        for block in blocks {
            if block["type"]?.string == "tool_result" {
                items.append([
                    "type": "function_call_output", "call_id": block["tool_use_id"] ?? .null,
                    "output": .array((block["content"]?.array ?? []).map(part)),
                ])
            } else {
                words.append(part(block))
            }
        }
        return words.isEmpty ? items : items + [["role": "user", "content": .array(words)]]
    }

    private static func part(_ block: JSONValue) -> JSONValue {
        guard block["type"]?.string == "image", let source = block["source"] else {
            return ["type": "input_text", "text": block["text"] ?? ""]
        }
        return ["type": "input_image", "image_url": .string("data:\(source["media_type"]?.string ?? "");base64,\(source["data"]?.string ?? "")")]
    }

    private static func said(_ text: JSONValue) -> JSONValue {
        ["type": "message", "role": "assistant", "content": [["type": "output_text", "text": text, "annotations": []]]]
    }
}

/// The assembler for the Responses wire. Pure, like `ReplyAssembler`.
nonisolated struct ResponsesAssembler: Assembler {
    private(set) var reply = Reply()
    private(set) var isFinished = false
    private var declined = false

    /// Returns new text to show, if the event carries any.
    mutating func take(_ event: JSONValue) throws -> String? {
        switch event["type"]?.string {
        case "response.output_text.delta":
            reply.text += event["delta"]?.string ?? ""
            return event["delta"]?.string
        case "response.output_item.done": if let item = event["item"] { keep(item) }
        case "response.completed":
            isFinished = true
            reply.stopReason = declined ? "refusal" : reply.calls.isEmpty ? "end_turn" : "tool_use"
        case "response.incomplete":
            isFinished = true
            reply.stopReason = event["response"]?["incomplete_details"]?["reason"]?.string == "content_filter" ? "refusal" : "max_tokens"
        case "response.failed": throw GatewayError.stream(event["response"]?["error"]?["message"]?.string)
        case "error": throw GatewayError.stream(event["error"]?["message"]?.string ?? event["message"]?.string)
        default: break
        }
        return nil
    }

    /// Only the fields the gateway accepts back.
    private mutating func keep(_ item: JSONValue) {
        guard case .object(let members) = item else { return }
        switch item["type"]?.string {
        case "reasoning":
            reply.content.append(.object(members.filter { ["type", "id", "summary", "encrypted_content"].contains($0.key) && $0.value != .null }))
        case "function_call":
            let arguments = item["arguments"]?.string ?? ""
            let input = arguments.isEmpty ? .object([:]) : try? JSONDecoder().decode(JSONValue.self, from: Data(arguments.utf8))
            reply.calls.append(ToolCall(id: item["call_id"]?.string ?? "", name: item["name"]?.string ?? "", input: input))
            reply.content.append(.call(item["call_id"], item["name"], arguments))
        case "message":
            let parts = item["content"]?.array ?? []
            declined = declined || parts.contains { $0["type"]?.string == "refusal" }
            let text = parts.compactMap { $0["text"]?.string }.joined()
            if !text.isEmpty { reply.content.append(["type": "text", "text": .string(text)]) }
        default: break
        }
    }
}
