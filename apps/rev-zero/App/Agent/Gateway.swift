import Foundation

nonisolated struct ToolCall: Codable, Sendable {
    var id: String
    var name: String
    /// `nil` when the reply ended before the input was complete.
    var input: JSONValue?
}

/// One finished reply. `content` goes back to the model as it came, thinking signatures included.
nonisolated struct Reply: Sendable {
    var content: [JSONValue] = []
    var text = ""
    var calls: [ToolCall] = []
    var stopReason: String?
    var tokens = TokenUse()
}

/// What one answer took, as the supplier counts it.
nonisolated struct TokenUse: Sendable {
    /// Read afresh, read from the supplier's cache and written to it.
    var fresh = 0.0
    var cached = 0.0
    var kept = 0.0
    /// Thoughts included.
    var written = 0.0

    init() {}

    /// The three forms of the wires. Two of them count what came from the cache among all that was read.
    init(_ usage: JSONValue) {
        written = usage["output_tokens"]?.number ?? usage["completion_tokens"]?.number ?? 0
        if let cached = usage["cache_read_input_tokens"]?.number {
            (self.cached, kept) = (cached, usage["cache_creation_input_tokens"]?.number ?? 0)
            fresh = usage["input_tokens"]?.number ?? 0
        } else {
            cached = (usage["input_tokens_details"] ?? usage["prompt_tokens_details"])?["cached_tokens"]?.number ?? 0
            fresh = max(0, (usage["input_tokens"]?.number ?? usage["prompt_tokens"]?.number ?? 0) - cached)
        }
    }
}

nonisolated enum GatewayError: LocalizedError {
    case status(Int, String?)
    case stream(String?)
    case unfinished

    var errorDescription: String? {
        switch self {
        case .status(402, _): "Not enough Tau credit left."
        case .status(429, let reason): reason ?? "Too many requests just now. Wait a moment and try again."
        case .status(let code, let reason): reason ?? "Tau answered with an error (\(code)). Try again."
        case .stream(let reason): reason ?? "The assistant stopped part way. Try again."
        case .unfinished: "The connection dropped before the assistant finished. Try again."
        }
    }
}

/// The forms a request can take. Tau has one for each kind of supplier, and a model's id begins with its supplier.
nonisolated enum Wire {
    /// Anthropic's Messages, which every request is composed for.
    case messages
    /// OpenAI's Responses.
    case responses
    /// Chat completions, which everyone else speaks.
    case completions

    init?(for model: String) {
        switch model.prefix(while: { $0 != "-" }) {
        case "anthropic": self = .messages
        case "openai", "xai": self = .responses
        case "google", "together", "moonshot", "cerebras", "morph": self = .completions
        default: return nil
        }
    }

    var path: String {
        switch self {
        case .messages: "v1/llm/anthropic/v1/messages"
        case .responses: "v1/llm/openai/v1/responses"
        case .completions: "v1/llm/openai/v1/chat/completions"
        }
    }

    func request(_ body: JSONValue) -> JSONValue {
        switch self {
        case .messages: body
        case .responses: OpenAIWire.request(body)
        case .completions: CompletionsWire.request(body)
        }
    }

    var assembler: any Assembler {
        switch self {
        case .messages: ReplyAssembler()
        case .responses: ResponsesAssembler()
        case .completions: CompletionsAssembler()
        }
    }
}

/// Tau's model gateway, streamed and billed to the signed-in account. `body` is composed for Anthropic's Messages wire,
/// and `Wire` puts it in the form the model takes.
nonisolated enum Gateway {
    /// Whether the app can put a request in the form this model takes.
    static func speaks(to model: String) -> Bool { Wire(for: model) != nil }

    /// A project's name in Tau's books, which hold nothing else about it.
    static func label(of project: UUID) -> String { "rz_\(project.uuidString.lowercased())" }

    static func reply(
        to body: JSONValue, token: String, project: UUID?, kernel: String, onText: @MainActor @Sendable (String) -> Void
    ) async throws -> Reply {
        let wire = Wire(for: body["model"]?.string ?? "") ?? .messages
        var request = URLRequest(url: Configuration.api.appending(path: wire.path))
        request.httpMethod = "POST"
        request.timeoutInterval = 300
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        if wire == .messages { request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version") }
        request.setValue(UUID().uuidString, forHTTPHeaderField: "x-tau-attempt-id")
        request.setValue(kernel, forHTTPHeaderField: "x-tau-kernel")
        if let project { request.setValue(label(of: project), forHTTPHeaderField: "x-tau-project-id") }
        // Sorted, so that what was sent before is sent the same way again and the provider's cache holds.
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        request.httpBody = try encoder.encode(wire.request(body))

        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            var data = Data()
            for try await byte in bytes.prefix(16_384) { data.append(byte) }
            let answer = try? JSONDecoder().decode(JSONValue.self, from: data)
            throw GatewayError.status(status, answer?["error"]?["message"]?.string ?? answer?["message"]?.string)
        }

        var assembler = wire.assembler
        for try await line in bytes.lines where line.hasPrefix("data:") {
            let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            // How chat completions end.
            if data == "[DONE]" { break }
            let event = try JSONDecoder().decode(JSONValue.self, from: Data(data.utf8))
            if let text = try assembler.take(event) { await onText(text) }
            if assembler.isFinished { return assembler.reply }
        }
        // Chat completions count their tokens after the reason to stop, so they are read to the end.
        if wire == .completions, assembler.reply.stopReason != nil { return assembler.reply }
        throw GatewayError.unfinished
    }
}

/// Puts a streamed reply back together, one event at a time.
nonisolated protocol Assembler {
    var reply: Reply { get }
    var isFinished: Bool { get }
    mutating func take(_ event: JSONValue) throws -> String?
}

/// The assembler for Anthropic's wire. Pure, so the order of events is its only input.
nonisolated struct ReplyAssembler: Assembler {
    private(set) var reply = Reply()
    private(set) var isFinished = false
    private var block: [String: JSONValue] = [:]
    private var json = ""

    /// Returns new text to show, if the event carries any.
    mutating func take(_ event: JSONValue) throws -> String? {
        switch event["type"]?.string {
        case "message_start": if let usage = event["message"]?["usage"] { reply.tokens = TokenUse(usage) }
        case "content_block_start":
            if case .object(let members) = event["content_block"] { block = members }
            json = ""
        case "content_block_delta":
            guard let delta = event["delta"] else { return nil }
            switch delta["type"]?.string {
            case "text_delta":
                append(delta["text"]?.string, to: "text")
                reply.text += delta["text"]?.string ?? ""
                return delta["text"]?.string
            case "thinking_delta": append(delta["thinking"]?.string, to: "thinking")
            case "signature_delta": append(delta["signature"]?.string, to: "signature")
            case "input_json_delta": json += delta["partial_json"]?.string ?? ""
            default: break
            }
        case "content_block_stop": finishBlock()
        case "message_delta":
            if let reason = event["delta"]?["stop_reason"]?.string { reply.stopReason = reason }
            if let written = event["usage"]?["output_tokens"]?.number { reply.tokens.written = written }
        case "message_stop": isFinished = true
        case "error": throw GatewayError.stream(event["error"]?["message"]?.string)
        default: break
        }
        return nil
    }

    private mutating func append(_ text: String?, to key: String) {
        block[key] = .string((block[key]?.string ?? "") + (text ?? ""))
    }

    private mutating func finishBlock() {
        defer { block = [:] }
        switch block["type"]?.string {
        case "tool_use":
            let input = json.isEmpty ? .object([:]) : try? JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
            block["input"] = input ?? .object([:])
            reply.calls.append(ToolCall(id: block["id"]?.string ?? "", name: block["name"]?.string ?? "", input: input))
            // Only the fields the gateway accepts back.
            reply.content.append(.object(block.filter { ["type", "id", "name", "input"].contains($0.key) }))
        case "text":
            // An empty text block is refused when it is sent back.
            guard let text = block["text"], text.string?.isEmpty == false else { return }
            reply.content.append(["type": "text", "text": text])
        case "thinking":
            reply.content.append(.object(block.filter { ["type", "thinking", "signature"].contains($0.key) }))
        case "redacted_thinking":
            reply.content.append(.object(block.filter { ["type", "data"].contains($0.key) }))
        default: break
        }
    }
}
