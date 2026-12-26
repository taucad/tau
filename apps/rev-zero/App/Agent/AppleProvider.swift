import Foundation
import FoundationModels
import os
import UIKit

/// The model Apple builds into the device. Private Cloud Compute is never asked, so nothing leaves the device.
final class AppleProvider: AssistantProvider {
    nonisolated static let id = "device-apple"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "apple")

    func answers(_ id: String) -> Bool { id == Self.id }

    var models: [AssistantModel] { [AssistantModel(id: Self.id, name: "Apple's model", provider: .init(name: "Apple"))] }

    func trouble(with id: String) -> String? {
        switch SystemLanguageModel.default.availability {
        case .available: nil
        case .unavailable(.deviceNotEligible):
            "Apple's model does not run on \(Self.device). It needs \(Self.isPad ? "a newer iPad" : "an iPhone 15 Pro or newer")."
        case .unavailable(.appleIntelligenceNotEnabled): "Turn on Apple Intelligence in the Settings app to use Apple's model."
        case .unavailable(.modelNotReady): Self.notReady
        case .unavailable: Self.unusable
        }
    }

    func capacity(of id: String) -> Capacity {
        Capacity(window: SystemLanguageModel.default.contextSize) { text in
            if #available(iOS 26.4, *), let count = try? await SystemLanguageModel.default.tokenCount(for: Prompt(text)) { return count }
            return Capacity.estimate(text)
        }
    }

    func reply(to body: JSONValue, for work: RequestOrigin, onText: @escaping @MainActor @Sendable (String) -> Void) async throws -> Reply {
        if let trouble = trouble(with: Self.id) { throw DeviceModelError.cannotAnswer(trouble) }
        let request = DeviceRequest(body)
        let schema: GenerationSchema
        do {
            schema = try AppleSchema.schema(from: request.schema)
        } catch {
            Self.log.error("The schema was refused: \(error, privacy: .public)")
            throw DeviceModelError.cannotAnswer(Self.unusable)
        }
        // A session of its own for each step. The messages are the history.
        let session = LanguageModelSession(model: SystemLanguageModel.default, instructions: Self.instructions(request))
        let isGreedy = request.temperature == 0
        let options = GenerationOptions(
            samplingMode: isGreedy ? .greedy : nil, temperature: isGreedy ? nil : request.temperature, maximumResponseTokens: request.limit
        )
        let content: GeneratedContent
        do {
            content = try await session.respond(
                to: Self.prompt(request), schema: schema, includeSchemaInPrompt: request.showsSchema, options: options
            ).content
        } catch {
            try Task.checkCancellation()
            Self.log.notice("No answer: \(error, privacy: .public)")
            return Reply(stopReason: try Self.stopReason(for: error))
        }
        try Task.checkCancellation()
        // Cut off at the limit.
        guard content.isComplete else { return Reply(stopReason: "max_tokens") }
        let reply = try Reply(step: content.jsonString, number: request.number)
        if !reply.text.isEmpty { onText(reply.text) }
        return reply
    }

    // MARK: - What it reads

    private static func instructions(_ request: DeviceRequest) -> String {
        let examples = request.examples.map { $0.role == .user ? "Example request: \($0.text)" : "Answer: \($0.text)" }
        return ([request.instructions] + examples).joined(separator: "\n\n")
    }

    /// One message goes as it is. More of them say whose they are.
    private static func prompt(_ request: DeviceRequest) -> String {
        guard request.conversation.count > 1 else { return request.conversation.first?.text ?? "" }
        return request.conversation.map { ($0.role == .assistant ? "You answered:\n" : "You were sent:\n") + $0.text }.joined(separator: "\n\n")
    }

    // MARK: - What went wrong

    private static var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    private static var device: String { isPad ? "this iPad" : "this iPhone" }
    private static var unusable: String { "Apple's model cannot be used on \(device) right now." }
    private static var notReady: String { "Apple's model is still getting ready on \(device). Try again later." }
    private static let busy = DeviceModelError.stopped("Apple's model is busy. Try again in a moment.")
    private static let foreign = DeviceModelError.cannotAnswer("Apple's model does not work in this language yet.")
    private static let long = DeviceModelError.tooLong("That is too much for Apple's model to read at once. Ask for less, or pick one of Tau's models.")

    /// A reason the loop knows, or an error in words. iOS 27 has new names for the same errors.
    private static func stopReason(for error: any Error) throws -> String {
        if #available(iOS 27, *) {
            switch error {
            case let error as LanguageModelError:
                switch error {
                case .contextSizeExceeded: throw long
                case .guardrailViolation, .refusal: return "refusal"
                case .rateLimited, .timeout: throw busy
                case .unsupportedLanguageOrLocale: throw foreign
                default: throw DeviceModelError.cannotAnswer(unusable)
                }
            case is SystemLanguageModel.Error: throw DeviceModelError.cannotAnswer(notReady)
            case is LanguageModelSession.Error: throw busy
            default: break
            }
        }
        // Apps that run on iOS 26 get these. They are deprecated from iOS 27 on, which this target is not.
        guard let error = error as? LanguageModelSession.GenerationError else { throw DeviceModelError.stopped(unusable) }
        switch error {
        case .exceededContextWindowSize: throw long
        case .guardrailViolation, .refusal: return "refusal"
        case .rateLimited, .concurrentRequests: throw busy
        case .assetsUnavailable: throw DeviceModelError.cannotAnswer(notReady)
        case .unsupportedLanguageOrLocale: throw foreign
        // The answer did not end as the schema wants, because it reached its limit.
        case .decodingFailure: return "max_tokens"
        default: throw DeviceModelError.cannotAnswer(unusable)
        }
    }
}

/// Turns a JSON schema into Apple's kind. It knows the keywords Rev0's own schemas use and refuses any other. A number is
/// held to a range when it has both ends.
nonisolated struct AppleSchema {
    enum Fault: Error { case unknown(String) }

    private var names: [OrderedJSON: String] = [:]
    private var made: [DynamicGenerationSchema] = []

    static func schema(from text: String) throws -> GenerationSchema {
        let step = try OrderedJSON(text)
        guard let choices = step["anyOf"]?.items else { throw Fault.unknown("no anyOf") }
        var bridge = AppleSchema()
        let root = DynamicGenerationSchema(name: "step", anyOf: try choices.map { try bridge.part($0, named: "step") })
        return try GenerationSchema(root: root, dependencies: bridge.made)
    }

    private static let known: Set = [
        "type", "properties", "required", "additionalProperties", "items", "minItems", "maxItems", "enum", "const", "anyOf", "minimum",
        "maximum", "description",
    ]

    private mutating func part(_ schema: OrderedJSON, named name: String) throws -> DynamicGenerationSchema {
        if let odd = schema.fields?.first(where: { !Self.known.contains($0.name) }) { throw Fault.unknown(odd.name) }
        if let text = schema["const"]?.plain?.string { return DynamicGenerationSchema(type: String.self, guides: [.constant(text)]) }
        if let options = schema["enum"]?.items {
            return DynamicGenerationSchema(type: String.self, guides: [.anyOf(options.compactMap { $0.plain?.string })])
        }
        if let choices = schema["anyOf"]?.items {
            return try shared(schema, named: name) { bridge, name in
                DynamicGenerationSchema(name: name, anyOf: try choices.map { try bridge.part($0, named: name) })
            }
        }
        let type = schema["type"]?.plain?.string ?? "none"
        switch type {
        case "object":
            let fields = schema["properties"]?.fields ?? []
            let needed = Set((schema["required"]?.items ?? []).compactMap { $0.plain?.string })
            // A kind of solid or cut has its own name in its first field.
            let kind = fields.first?.value["const"]?.plain?.string
            return try shared(schema, named: kind ?? name) { bridge, name in
                DynamicGenerationSchema(name: name, properties: try fields.map { field in
                    DynamicGenerationSchema.Property(
                        name: field.name, description: field.value["description"]?.plain?.string,
                        schema: try bridge.part(field.value, named: field.name), isOptional: !needed.contains(field.name)
                    )
                })
            }
        case "array":
            guard let items = schema["items"] else { throw Fault.unknown("array without items") }
            return DynamicGenerationSchema(
                arrayOf: try part(items, named: name), minimumElements: whole(schema["minItems"]), maximumElements: whole(schema["maxItems"])
            )
        case "string": return DynamicGenerationSchema(type: String.self)
        case "boolean": return DynamicGenerationSchema(type: Bool.self)
        case "integer":
            guard let least = whole(schema["minimum"]), let most = whole(schema["maximum"]), least <= most else {
                return DynamicGenerationSchema(type: Int.self)
            }
            return DynamicGenerationSchema(type: Int.self, guides: [.range(least...most)])
        case "number":
            guard let least = schema["minimum"]?.plain?.number, let most = schema["maximum"]?.plain?.number, least <= most else {
                return DynamicGenerationSchema(type: Double.self)
            }
            return DynamicGenerationSchema(type: Double.self, guides: [.range(least...most)])
        default: throw Fault.unknown(type)
        }
    }

    /// Each object is made once under a name of its own, and everything that uses it refers to it.
    private mutating func shared(
        _ schema: OrderedJSON, named name: String, make: (inout AppleSchema, String) throws -> DynamicGenerationSchema
    ) throws -> DynamicGenerationSchema {
        if let name = names[schema] { return DynamicGenerationSchema(referenceTo: name) }
        let taken = Set(names.values)
        let name = ([name] + (2...99).map { "\(name)\($0)" }).first { !taken.contains($0) && $0 != "step" } ?? name
        names[schema] = name
        made.append(try make(&self, name))
        return DynamicGenerationSchema(referenceTo: name)
    }

    private func whole(_ value: OrderedJSON?) -> Int? { value?.plain?.number.flatMap { Int(exactly: $0) } }
}
