import Foundation

/// Byte-level BPE, as the model was trained with. Its tables are in the model's file.
struct Tokenizer {
    static let start: Int32 = 50_281
    static let end: Int32 = 50_282
    static let padding: Int32 = 50_283

    private struct Pair: Hashable { var left, right: UInt16 }
    private struct Merge { var rank: Int, result: UInt16 }

    /// The token of each byte.
    private let bytes: [UInt16]
    private let merges: [Pair: Merge]

    /// - Parameter merges: Left, right and result, in order of rank.
    init(bytes: [UInt16], merges: [UInt16]) {
        self.bytes = bytes
        var table = [Pair: Merge](minimumCapacity: merges.count / 3)
        for rank in 0 ..< merges.count / 3 {
            table[Pair(left: merges[rank * 3], right: merges[rank * 3 + 1])] = Merge(rank: rank, result: merges[rank * 3 + 2])
        }
        self.merges = table
    }

    /// Runs of white space count as one space. What looks like a special token is plain text.
    func tokens(_ text: String) -> [Int32] {
        let plain = text.split(whereSeparator: \.isWhitespace).joined(separator: " ").precomposedStringWithCanonicalMapping
        return Self.words(plain).flatMap(join)
    }

    private func join(_ word: String) -> [Int32] {
        var parts = word.utf8.map { bytes[Int($0)] }
        while parts.count > 1 {
            var best: (at: Int, merge: Merge)?
            for at in 0 ..< parts.count - 1 {
                if let merge = merges[Pair(left: parts[at], right: parts[at + 1])], merge.rank < best?.merge.rank ?? .max {
                    best = (at, merge)
                }
            }
            guard let best else { break }
            parts[best.at] = best.merge.result
            parts.remove(at: best.at + 1)
        }
        return parts.map(Int32.init)
    }

    private enum Kind { case letter, number, other }

    private static func kind(_ scalar: Unicode.Scalar) -> Kind {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: .letter
        case .decimalNumber, .letterNumber, .otherNumber: .number
        default: .other
        }
    }

    /// GPT-2's words: a run of letters, of digits or of other signs, with the space before it, and English endings such
    /// as “'s” by themselves.
    private static func words(_ text: String) -> [String] {
        let scalars = Array(text.unicodeScalars)
        var words: [String] = []
        var at = 0
        while at < scalars.count {
            var end = at
            if scalars[at] == "'", let ending = ["re", "ve", "ll", "s", "t", "m", "d"].first(where: { scalars[(at + 1)...].starts(with: $0.unicodeScalars) }) {
                end = at + 1 + ending.unicodeScalars.count
            } else {
                if scalars[end] == " ", end + 1 < scalars.count { end += 1 }
                let first = kind(scalars[end])
                end += 1
                while end < scalars.count, scalars[end] != " ", kind(scalars[end]) == first { end += 1 }
            }
            var word = String.UnicodeScalarView()
            word.append(contentsOf: scalars[at ..< end])
            words.append(String(word))
            at = end
        }
        return words
    }
}
