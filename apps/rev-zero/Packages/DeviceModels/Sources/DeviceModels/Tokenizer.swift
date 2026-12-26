import Foundation

/// Byte-level BPE, read from a model's own `tokenizer.json`. `TokenCheck` tells whether it is right for that model.
public struct BPETokenizer: Sendable {
    private struct Pair: Hashable { var left, right: Int32 }
    private struct Merge { var rank, result: Int32 }

    /// The text of each token, with every byte written as one character.
    let pieces: [String]
    let ids: [String: Int]
    /// Tokens that are not made of bytes, such as the end of a message.
    let added: Set<Int>
    /// Those of them that are never part of the text.
    private let special: Set<Int>
    private let bytes: [Int32]
    private let merges: [Pair: Merge]
    private let composes: Bool
    private let words: NSRegularExpression
    private let marks: NSRegularExpression?

    public init(contentsOf url: URL) throws {
        let file = try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
        guard file.model.type == "BPE", let pattern = file.pre_tokenizer.pattern else {
            throw LanguageError.damaged("The tokenizer is of another kind.")
        }
        words = try NSRegularExpression(pattern: pattern)
        composes = file.normalizer?.type == "NFC"
        var ids = file.model.vocab
        for token in file.added_tokens { ids[token.content] = token.id }
        guard !ids.isEmpty, Set(ids.values) == Set(0 ..< ids.count) else {
            throw LanguageError.damaged("The tokenizer has gaps.")
        }
        var pieces = [String](repeating: "", count: ids.count)
        for (piece, id) in ids { pieces[id] = piece }
        self.pieces = pieces
        self.ids = ids
        added = Set(file.added_tokens.map(\.id))
        special = Set(file.added_tokens.filter(\.special).map(\.id))
        bytes = try Self.characters.map {
            guard let id = ids[String($0)] else { throw LanguageError.damaged("The tokenizer lacks a byte.") }
            return Int32(id)
        }
        var merges = [Pair: Merge](minimumCapacity: file.model.merges.count)
        for (rank, merge) in file.model.merges.enumerated() {
            guard let left = ids[merge.left], let right = ids[merge.right], let result = ids[merge.left + merge.right] else {
                throw LanguageError.damaged("The tokenizer has a merge without a token.")
            }
            merges[Pair(left: Int32(left), right: Int32(right))] = Merge(rank: Int32(rank), result: Int32(result))
        }
        self.merges = merges
        // Where two could start at one place, the longer wins.
        let contents = file.added_tokens.map(\.content).sorted { $0.utf16.count > $1.utf16.count }
        marks = contents.isEmpty ? nil : try NSRegularExpression(
            pattern: contents.map(NSRegularExpression.escapedPattern).joined(separator: "|")
        )
    }

    /// - Parameter marks: Whether the text of an added token, such as `<|im_end|>`, stands for that token. Never for
    ///   words that a person wrote.
    public func tokens(_ text: String, marks reads: Bool) -> [Int] {
        guard reads, let marks else { return plain(text) }
        var tokens: [Int] = []
        Self.split(text, by: marks) { part, matches in
            if matches, let id = ids[part] { tokens.append(id) } else { tokens += plain(part) }
        }
        return tokens
    }

    public func text(_ tokens: [Int], special shows: Bool = true) -> String {
        var data: [UInt8] = []
        for id in tokens where pieces.indices.contains(id) && (shows || !special.contains(id)) {
            if added.contains(id) {
                data += pieces[id].utf8
            } else {
                data += pieces[id].unicodeScalars.compactMap { Self.values[$0] }
            }
        }
        return String(decoding: data, as: UTF8.self)
    }

    private func plain(_ text: String) -> [Int] {
        var tokens: [Int] = []
        Self.split(composes ? text.precomposedStringWithCanonicalMapping : text, by: words) { word, _ in join(word, into: &tokens) }
        return tokens
    }

    /// Joins the pair that was learned first, until no pair is known.
    private func join(_ word: String, into tokens: inout [Int]) {
        var parts = word.utf8.map { bytes[Int($0)] }
        func merge(_ at: Int) -> Merge? {
            parts.indices.contains(at) && at + 1 < parts.count ? merges[Pair(left: parts[at], right: parts[at + 1])] : nil
        }
        var next = parts.indices.map(merge)
        while let at = next.indices.min(by: { next[$0]?.rank ?? .max < next[$1]?.rank ?? .max }), let best = next[at] {
            parts[at] = best.result
            parts.remove(at: at + 1)
            next.remove(at: at + 1)
            next[at] = merge(at)
            if at > 0 { next[at - 1] = merge(at - 1) }
        }
        tokens += parts.map(Int.init)
    }

    /// Every part of the text in order: what matches, and what lies between.
    private static func split(_ text: String, by pattern: NSRegularExpression, _ body: (String, Bool) -> Void) {
        let whole = text as NSString
        var end = 0
        for match in pattern.matches(in: text, range: NSRange(location: 0, length: whole.length)) where match.range.length > 0 {
            if match.range.location > end {
                body(whole.substring(with: NSRange(location: end, length: match.range.location - end)), false)
            }
            body(whole.substring(with: match.range), true)
            end = match.range.location + match.range.length
        }
        if end < whole.length { body(whole.substring(from: end), false) }
    }

    /// The character that stands for each byte: itself where it can be seen, otherwise the next one from U+0100.
    private static let characters: [Unicode.Scalar] = {
        var next: UInt32 = 0x100
        return (UInt8.min ... .max).map { byte in
            switch byte {
            case 0x21 ... 0x7E, 0xA1 ... 0xAC, 0xAE ... 0xFF: return Unicode.Scalar(byte)
            default:
                defer { next += 1 }
                return Unicode.Scalar(next) ?? "?"
            }
        }
    }()

    private static let values = Dictionary(uniqueKeysWithValues: zip(characters, UInt8.min ... .max))
}

/// The parts of `tokenizer.json` that are used.
private struct File: Decodable {
    struct Model: Decodable {
        var type: String
        var vocab: [String: Int]
        var merges: [Merge]
    }

    /// `["a", "b"]`, or `"a b"` in older files.
    struct Merge: Decodable {
        var left, right: String

        init(from decoder: any Decoder) throws {
            let value = try decoder.singleValueContainer()
            let parts = try (try? value.decode([String].self)) ?? value.decode(String.self).split(separator: " ").map(String.init)
            guard parts.count == 2 else { throw DecodingError.dataCorruptedError(in: value, debugDescription: "Not a pair") }
            (left, right) = (parts[0], parts[1])
        }
    }

    struct Added: Decodable {
        var id: Int
        var content: String
        var special: Bool
    }

    struct Normalizer: Decodable { var type: String }

    /// One step, or several in order. The step with a pattern cuts the text into words.
    struct Step: Decodable {
        struct Pattern: Decodable { var Regex: String? }

        var pattern: String?

        private enum Key: CodingKey { case pattern, pretokenizers }

        init(from decoder: any Decoder) throws {
            let step = try decoder.container(keyedBy: Key.self)
            pattern = try step.decodeIfPresent(Pattern.self, forKey: .pattern)?.Regex
                ?? step.decodeIfPresent([Step].self, forKey: .pretokenizers)?.lazy.compactMap(\.pattern).first
        }
    }

    var model: Model
    var added_tokens: [Added]
    var normalizer: Normalizer?
    var pre_tokenizer: Step
}

/// Known answers for a tokenizer, made with the reference implementation: see `tokens/check.py`.
public struct TokenCheck: Decodable, Sendable {
    public struct Line: Decodable, Sendable {
        public var text: String
        public var tokens: [Int]
    }

    public var lines: [Line]

    public init(contentsOf url: URL) throws {
        self = try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
    }

    /// The lines that this tokenizer gets wrong.
    public func faults(of tokenizer: BPETokenizer) -> [Line] {
        lines.filter { tokenizer.tokens($0.text, marks: true) != $0.tokens }
    }
}
