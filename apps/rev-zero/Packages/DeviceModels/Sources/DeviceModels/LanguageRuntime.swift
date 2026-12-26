import Foundation
import MLX
import MLXGuidedGeneration
import MLXLLM
import MLXLMCommon

/// One language model in memory, and its replies. Whoever owns it decides when it may load.
public actor LanguageRuntime {
    private struct Loaded {
        var container: ModelContainer
        var tokenizer: BPETokenizer
        var chat: ChatFormat
        /// What the grammar reads of the tokenizer, made for the first schema.
        var grammar: GrammarTokenizer?
        /// The last schema. Compiling one takes longer than starting it again.
        var schema: (text: String, constraint: GrammarConstraint)?
    }

    private var loaded: Loaded?

    public init() {}

    /// - Parameter cache: What MLX may keep for reuse, in bytes.
    public func load(from folder: URL, chat: ChatFormat, cache: Int) async throws {
        #if targetEnvironment(simulator)
        throw LanguageError.unavailable
        #else
        unload()
        Memory.cacheLimit = cache
        let tokenizer = try BPETokenizer(contentsOf: folder.appending(component: "tokenizer.json"))
        // A wrong tokenizer gives fluent nonsense, so it has to prove itself before the weights are read.
        guard try TokenCheck(contentsOf: folder.appending(component: "tokens.check.json")).faults(of: tokenizer).isEmpty else {
            throw LanguageError.damaged("The tokenizer does not give the known answers.")
        }
        guard let stop = chat.stop.first, tokenizer.ids[stop] != nil else {
            throw LanguageError.damaged("The mark that ends a reply is not a token.")
        }
        let container = try await LLMModelFactory.shared.loadContainer(
            from: folder, using: Loader(adapter: Adapter(tokenizer: tokenizer, stop: stop))
        )
        try Task.checkCancellation()
        loaded = Loaded(container: container, tokenizer: tokenizer, chat: chat)
        #endif
    }

    /// Give the memory back. A reply under way keeps the model until it ends.
    public func unload() {
        loaded = nil
        Memory.clearCache()
    }

    /// The length of a text in tokens, or a guess that is rather too high while no model is loaded.
    public func count(_ text: String) -> Int {
        loaded?.tokenizer.tokens(text, marks: false).count ?? text.utf8.count / 3 + 1
    }

    public struct Answer: Sendable {
        public var text: String
        public var promptTokens, replyTokens: Int
        /// The whole time, and the part of it until the first word.
        public var seconds, promptSeconds: Double
        /// False when the limit or `onText` ended the reply.
        public var finished: Bool

        /// For a script that stands in for a model.
        public init(text: String, promptTokens: Int, replyTokens: Int, seconds: Double, promptSeconds: Double, finished: Bool) {
            self.text = text
            (self.promptTokens, self.replyTokens) = (promptTokens, replyTokens)
            (self.seconds, self.promptSeconds) = (seconds, promptSeconds)
            self.finished = finished
        }
    }

    /// One reply. With a schema, output is held to it. `onText` returning false stops it, and so does cancelling the task.
    public func answer(
        _ turns: [ChatTurn], schema: String?, limit: Int, temperature: Float, onText: @Sendable (String) -> Bool
    ) async throws -> Answer {
        guard let loaded else { throw LanguageError.notLoaded }
        let prompt = loaded.chat.prompt(turns, with: loaded.tokenizer)
        let stops = Set(loaded.chat.stop.compactMap { loaded.tokenizer.ids[$0] })
        let guide = try schema.map { try constraint(for: $0) }
        let size = loaded.tokenizer.pieces.count
        return try await loaded.container.perform { context in
            // MLX reports its errors, such as too little memory, to this scope. Without it they end the app.
            try withError {
                let clock = ContinuousClock()
                let start = clock.now
                var first: ContinuousClock.Instant?
                var answer = Answer(text: "", promptTokens: prompt.count, replyTokens: 0, seconds: 0, promptSeconds: 0, finished: false)
                let input = LMInput(tokens: MLXArray(prompt.map(Int32.init)))
                let parameters = GenerateParameters(maxTokens: limit, temperature: temperature)
                var goes = true
                func take(_ text: String) -> Bool {
                    first = first ?? clock.now
                    answer.text += text
                    goes = onText(text)
                    return goes
                }
                if let guide {
                    do {
                        answer.replyTokens = try GuidedGenerationLoop.run(
                            input: input, context: context, constraint: guide, maxTokens: limit, vocabSize: size,
                            logitSampler: temperature > 0 ? parameters.sampler() : nil, emit: take
                        )
                        answer.finished = goes
                    } catch GuidedGenerationError.incompleteOutput {
                        answer.replyTokens = limit
                    }
                } else {
                    var tokens = try TokenIterator(input: input, model: context.model, parameters: parameters)
                    var reader = context.tokenizer.makeStreamingDetokenizer()
                    while goes, let token = tokens.next() {
                        try Task.checkCancellation()
                        if stops.contains(token) {
                            answer.finished = true
                            break
                        }
                        answer.replyTokens += 1
                        reader.append(token: token)
                        if let text = reader.next() { _ = take(text) }
                    }
                    if goes, let text = reader.finish() { _ = take(text) }
                    // The next token is already being worked out.
                    Stream.defaultStream.synchronize()
                }
                let end = clock.now
                answer.seconds = (end - start) / .seconds(1)
                answer.promptSeconds = ((first ?? end) - start) / .seconds(1)
                return answer
            }
        }
    }

    private func constraint(for schema: String) throws -> GrammarConstraint {
        guard let loaded else { throw LanguageError.notLoaded }
        if let known = loaded.schema, known.text == schema { return try known.constraint.freshMatcher() }
        let host = Adapter(tokenizer: loaded.tokenizer, stop: loaded.chat.stop.first ?? "")
        let grammar = try loaded.grammar ?? GrammarTokenizer(
            // Added tokens are left empty, which keeps them out of the text. Only the stop may end it.
            vocab: loaded.tokenizer.pieces.enumerated().map { loaded.tokenizer.added.contains($0) ? "" : $1 },
            vocabType: .byteLevel, eosTokenId: Int32(host.eosTokenId ?? 0)
        )
        // Fixed white space, so that a model cannot spend its limit on blanks.
        let constraint = try GrammarConstraint(
            tokenizer: grammar, jsonSchema: schema, anyWhitespace: false, fastForward: true, hostTokenizer: host
        )
        self.loaded?.grammar = grammar
        self.loaded?.schema = (schema, constraint)
        return try constraint.freshMatcher()
    }
}

/// The tokenizer as MLX asks for it.
private struct Adapter: MLXLMCommon.Tokenizer {
    var tokenizer: BPETokenizer
    var stop: String

    var bosToken: String? { nil }
    var eosToken: String? { stop }
    var unknownToken: String? { nil }

    func encode(text: String, addSpecialTokens: Bool) -> [Int] { tokenizer.tokens(text, marks: true) }
    func decode(tokenIds: [Int], skipSpecialTokens: Bool) -> String { tokenizer.text(tokenIds, special: !skipSpecialTokens) }
    func convertTokenToId(_ token: String) -> Int? { tokenizer.ids[token] }
    func convertIdToToken(_ id: Int) -> String? { tokenizer.pieces.indices.contains(id) ? tokenizer.pieces[id] : nil }

    /// `ChatFormat` does this.
    func applyChatTemplate(
        messages: [[String: any Sendable]], tools: [[String: any Sendable]]?, additionalContext: [String: any Sendable]?
    ) throws -> [Int] {
        throw TokenizerError.missingChatTemplate
    }
}

private struct Loader: TokenizerLoader {
    var adapter: Adapter

    func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer { adapter }
}
