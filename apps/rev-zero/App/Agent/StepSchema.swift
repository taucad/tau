import DeviceModels
import Foundation
import RevZeroCore

/// What a model on the device may answer: one JSON object, which is one tool call or its closing words.
///
/// It is text and not a `JSONValue`, because a model writes the fields in the order the schema has them, and it must
/// name its tool first.
nonisolated enum StepSchema {
    static func text(for tools: [JSONValue]) -> String {
        let calls = tools.map { tool in
            variant(tool["name"]?.string ?? "", field: "input", schema: tool["input_schema"]?.string ?? "{}")
        }
        return "{\"anyOf\":[\((calls + [variant("none", field: "say", schema: "{\"type\":\"string\"}")]).joined(separator: ","))]}"
    }

    private static func variant(_ tool: String, field: String, schema: String) -> String {
        "{\"type\":\"object\",\"properties\":{\"tool\":{\"const\":\"\(tool)\"},\"\(field)\":\(schema)},"
            + "\"required\":[\"tool\",\"\(field)\"],\"additionalProperties\":false}"
    }

    /// Closing words in the form the model wrote them.
    static func step(saying words: String) -> String { "{\"tool\":\"none\",\"say\":\(JSONValue.string(words).text)}" }
}

nonisolated extension JSONValue {
    /// Compact, with sorted keys.
    var text: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "null"
    }
}

extension AgentTool {
    /// The tools a profile offers for what is open, in the form a request body has them. The schema is text here; see
    /// `StepSchema`.
    static func definitions(for profile: ContentPack.Profile, document: (any ModelInWords)?, variants: Bool) -> [JSONValue] {
        offered(by: profile, for: document).map { tool in
            if tool == .history, !variants, case .object(var whole) = tool.definition(variants: false), let schema = whole["input_schema"] {
                whole["input_schema"] = .string(schema.text)
                return .object(whole)
            }
            let schema = switch tool {
            case .writeFeatures: featuresSchema()
            case .setParameters where profile.narrow == true: values(of: document?.parameters.map(\.name) ?? [])
            default: tool.input.text
            }
            return ["name": .string(tool.rawValue), "description": .string(tool.summary), "input_schema": .string(schema)]
        }
    }

    private static func offered(by profile: ContentPack.Profile, for document: (any ModelInWords)?) -> [AgentTool] {
        // An app leaves out a tool it does not know.
        let named = profile.tools?.compactMap(AgentTool.init(rawValue:)) ?? allCases.filter { $0 != .writeFeatures }
        let tools = named.filter { $0 != .lookAtModel || profile.pictures != false }
        guard profile.narrow == true else { return tools }
        // `write_features` makes a project by itself.
        guard let document else { return tools.filter { $0 != .setParameters && $0 != .writeModel } }
        let isWritten = document.project.hasOutline || document.isEmpty
        let hasValues = !document.isEmpty && !document.parameters.isEmpty && featuresOf(source: document.source) == nil
        return tools.filter { tool in
            switch tool {
            case .setParameters: hasValues
            case .writeFeatures, .writeModel: isWritten
            default: true
            }
        }
    }

    /// The input of `set_parameters` with only the names there are, so that a small model cannot make one up.
    private static func values(of names: [String]) -> String {
        let value: JSONValue = [
            "type": "object", "properties": ["name": ["type": "string", "enum": .array(names.map(JSONValue.string))], "value": ["type": "string"]],
            "required": ["name", "value"], "additionalProperties": false,
        ]
        let list: JSONValue = ["type": "array", "items": value, "minItems": 1, "maxItems": .number(Double(names.count))]
        return JSONValue.object([
            "type": "object", "properties": ["values": list], "required": ["values"], "additionalProperties": false,
        ]).text
    }
}

/// A request body as a model on the device reads it. The body has the shape the gateway takes, with a few fields more.
nonisolated struct DeviceRequest: Sendable {
    var model: String
    var instructions: String
    /// Pairs of a request and the step that answers it.
    var examples: [ChatTurn] = []
    var conversation: [ChatTurn]
    var schema: String
    /// Whether the schema is also described to the model, for a runtime that can.
    var showsSchema: Bool
    var limit: Int
    /// 0 always takes the likeliest word.
    var temperature: Double
    /// Tells the steps of one request apart.
    var number: Int

    init(_ body: JSONValue) {
        model = body["model"]?.string ?? ""
        let system = body["system"]?.array ?? []
        instructions = system.compactMap { $0["text"]?.string }.joined(separator: "\n\n")
        for block in system {
            guard let ask = block["ask"]?.string, let step = block["step"]?.string else { continue }
            examples += [ChatTurn(.user, ask), ChatTurn(.assistant, step)]
        }
        let messages = body["messages"]?.array ?? []
        conversation = messages.map(Self.turn)
        number = messages.count
        schema = StepSchema.text(for: body["tools"]?.array ?? [])
        showsSchema = body["schema_in_prompt"]?.bool ?? false
        limit = body["max_tokens"]?.number.flatMap { Int(exactly: $0) } ?? 1_000
        temperature = body["temperature"]?.number ?? 0
    }

    /// Everything as one conversation.
    var turns: [ChatTurn] { [ChatTurn(.system, instructions)] + examples + conversation }

    /// The messages as turns, which is also how they are counted.
    static func turn(_ message: JSONValue) -> ChatTurn {
        let isModel = message["role"]?.string == "assistant"
        let texts = (message["content"]?.array ?? []).compactMap { block -> String? in
            switch block["type"]?.string {
            case "text": isModel ? StepSchema.step(saying: block["text"]?.string ?? "") : block["text"]?.string
            // As the model wrote it, so that it sees one form only.
            case "tool_use": block["text"]?.string ?? "{\"tool\":\((block["name"] ?? "").text),\"input\":\((block["input"] ?? [:]).text)}"
            case "tool_result": "Result:\n" + (block["content"]?.array ?? []).compactMap { $0["text"]?.string }.joined(separator: "\n")
            // Neither runtime is sent pictures.
            default: nil
            }
        }
        return ChatTurn(isModel ? .assistant : .user, texts.joined(separator: "\n\n"))
    }
}

nonisolated extension Reply {
    /// What a model on the device answered, in the form of a hosted reply, so that the loop cannot tell them apart.
    init(step text: String, number: Int) throws {
        guard let step = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)), let tool = step["tool"]?.string else {
            throw GatewayError.stream(nil)
        }
        if tool == "none" {
            let words = (step["say"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            self.text = words.isEmpty ? "Done." : words
            content = [["type": "text", "text": .string(self.text)]]
            stopReason = "end_turn"
        } else {
            let id = "step-\(number)"
            calls = [ToolCall(id: id, name: tool, input: step["input"])]
            content = [["type": "tool_use", "id": .string(id), "name": .string(tool), "input": step["input"] ?? [:], "text": .string(text)]]
            stopReason = "tool_use"
        }
    }
}

/// JSON whose fields keep their order.
nonisolated enum OrderedJSON: Hashable {
    struct Field: Hashable {
        var name: String
        var value: OrderedJSON
    }

    case object([Field])
    case array([OrderedJSON])
    case value(JSONValue)

    init(_ text: String) throws {
        var reader = Reader(bytes: Array(text.utf8))
        self = try reader.value()
    }

    subscript(name: String) -> OrderedJSON? {
        if case .object(let fields) = self { fields.first { $0.name == name }?.value } else { nil }
    }

    var fields: [Field]? { if case .object(let fields) = self { fields } else { nil } }
    var items: [OrderedJSON]? { if case .array(let items) = self { items } else { nil } }
    var plain: JSONValue? { if case .value(let value) = self { value } else { nil } }

    private struct Reader {
        var bytes: [UInt8]
        var place = 0

        /// Whether `mark` is next. It is then passed.
        mutating func take(_ mark: Unicode.Scalar) -> Bool {
            while place < bytes.count, [0x20, 0x09, 0x0A, 0x0D].contains(bytes[place]) { place += 1 }
            guard place < bytes.count, bytes[place] == UInt8(ascii: mark) else { return false }
            place += 1
            return true
        }

        mutating func expect(_ mark: Unicode.Scalar) throws {
            guard take(mark) else { throw CocoaError(.coderReadCorrupt) }
        }

        mutating func value() throws -> OrderedJSON {
            if take("{") {
                var fields: [Field] = []
                while !take("}") {
                    if !fields.isEmpty { try expect(",") }
                    guard let name = try value().plain?.string else { throw CocoaError(.coderReadCorrupt) }
                    try expect(":")
                    fields.append(Field(name: name, value: try value()))
                }
                return .object(fields)
            }
            if take("[") {
                var items: [OrderedJSON] = []
                while !take("]") {
                    if !items.isEmpty { try expect(",") }
                    items.append(try value())
                }
                return .array(items)
            }
            let start: Int
            if take("\"") {
                start = place - 1
                while place < bytes.count, bytes[place] != UInt8(ascii: "\"") { place += bytes[place] == UInt8(ascii: "\\") ? 2 : 1 }
                place = min(place + 1, bytes.count)
            } else {
                start = place
                while place < bytes.count, !",]} \n\r\t".utf8.contains(bytes[place]) { place += 1 }
            }
            return .value(try JSONDecoder().decode(JSONValue.self, from: Data(bytes[start..<place])))
        }
    }
}
