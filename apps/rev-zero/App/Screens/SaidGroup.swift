import Foundation
import Synchronization

/// A part of an answer that has a bubble of its own: a heading and what stands under it. Most answers are one group with
/// no heading.
nonisolated struct SaidGroup {
    /// One block of it, below the one before.
    struct Line {
        /// Before the first block of an item in a list.
        var mark: SaidMark?
        /// How many lists it stands in.
        var depth = 0
        var content: Content

        /// Its words, when it is nothing but words.
        var words: AttributedString? { if case .words(let words) = content { words } else { nil } }
        fileprivate var isRule: Bool { if case .rule = content { true } else { false } }
    }

    enum Content {
        case words(AttributedString)
        case code(String)
        case table(SaidTable)
        case quote([Line])
        /// A line across.
        case rule
    }

    var heading: AttributedString?
    var lines: [Line] = []
}

nonisolated enum SaidMark: Equatable {
    /// `•` or `2.`
    case sign(String)
    /// A box to tick. It says how things stand, and nobody ticks it here.
    case task(isDone: Bool)
}

nonisolated struct SaidTable {
    enum Side { case leading, center, trailing }

    var sides: [Side]
    var header: [AttributedString]
    var rows: [[AttributedString]] = []

    /// A row as a sentence, for who hears it: its name, and then each value with the name of its column.
    func spoken(_ row: [AttributedString]) -> String {
        zip(header, row).enumerated().compactMap { place, cell in
            let (name, value) = (String(cell.0.characters), String(cell.1.characters))
            return value.isEmpty ? nil : place == 0 || name.isEmpty ? value : "\(name): \(value)"
        }
        .joined(separator: ". ")
    }

    var spokenHeader: String { header.map { String($0.characters) }.filter { !$0.isEmpty }.joined(separator: ", ") }
}

// MARK: - Reading

nonisolated extension SaidGroup {
    /// The system reads the Markdown (tables and lines through words included), and this puts its blocks into bubbles.
    ///
    /// What was read is kept for a while, because a view asks again each time it is laid out.
    static func all(in words: String) -> [SaidGroup] {
        if let known = known.withLock({ $0[words] }) { return known }
        let groups = read(words)
        known.withLock {
            // About half a megabyte with what is made of it, and most of it from answers that are long gone.
            if $0.count >= 64 || $0.keys.reduce(words.utf8.count, { $0 + $1.utf8.count }) > 131_072 { $0.removeAll() }
            $0[words] = groups
        }
        return groups
    }

    private static let known = Mutex<[String: [SaidGroup]]>([:])

    private static func read(_ words: String) -> [SaidGroup] {
        // NATIVE: Foundation's reader of Markdown.
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let said = try? AttributedString(markdown: SaidReader.prepared(words), options: options) else {
            return [SaidGroup(lines: [Line(content: .words(AttributedString(words)))])]
        }
        var reader = SaidReader()
        for (intent, place) in said.runs[\.presentationIntent] { reader.read(said[place], intent?.components.reversed() ?? []) }
        return reader.groups.compactMap { group in
            var group = group
            // The bubbles are already apart.
            while group.lines.last?.isRule == true { group.lines.removeLast() }
            while group.lines.first?.isRule == true { group.lines.removeFirst() }
            return group.heading == nil && group.lines.isEmpty ? nil : group
        }
    }
}

/// Puts one block after the other into groups.
private nonisolated struct SaidReader {
    private(set) var groups = [SaidGroup()]
    /// The items of lists that have their mark.
    private var marked: Set<Int> = []
    /// The quote, the table and the row that the last block belongs to.
    private var quote: Int?
    private var table: Int?
    private var row: Int?

    /// The system does not know boxes to tick, so they become signs of their own that no keyboard has.
    private static let open: Character = "\u{E000}"
    private static let done: Character = "\u{E001}"

    static func prepared(_ words: String) -> String {
        words
            // Models also write the dot itself.
            .replacing(/^([ \t>]*)• */.anchorsMatchLineEndings()) { "\($0.output.1)- " }
            .replacing(/^([ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\](?=[ \t])/.anchorsMatchLineEndings()) { "\($0.output.1)\($0.output.2 == " " ? open : done)" }
    }

    /// `path` is where the block stands, from the outside in.
    mutating func read(_ said: AttributedSubstring, _ path: [PresentationIntent.IntentType]) {
        guard let start = path.firstIndex(where: { $0.kind == .blockQuote }) else {
            quote = nil
            if let line = line(said, path, after: groups[groups.count - 1].lines.last) { put(line, isAlone: path.count <= 1) }
            return
        }
        // Everything within a quote is one line of what it stands in.
        let id = path[start].identity
        var (within, isGoingOn) = ([SaidGroup.Line](), false)
        if quote == id, case .quote(let lines) = groups[groups.count - 1].lines.last?.content { (within, isGoingOn) = (lines, true) }
        quote = id
        let outer = standing(in: Array(path[..<start]))
        guard let line = line(said, path[start...].filter { $0.kind != .blockQuote }, after: within.last) else { return }
        if line.isMore { within.removeLast() }
        within.append(line.line)
        if isGoingOn {
            groups[groups.count - 1].lines[groups[groups.count - 1].lines.count - 1].content = .quote(within)
        } else {
            groups[groups.count - 1].lines.append(.init(mark: outer.mark, depth: outer.depth, content: .quote(within)))
        }
    }

    /// `isMore` is the block before with something added to it: another cell of a table.
    private mutating func line(_ said: AttributedSubstring, _ path: [PresentationIntent.IntentType], after last: SaidGroup.Line?) -> (line: SaidGroup.Line, isMore: Bool, isHeading: Bool)? {
        for (depth, part) in path.enumerated() {
            guard case .table(let columns) = part.kind else { continue }
            guard let its = path[(depth + 1)...].first(where: { if case .tableCell = $0.kind { false } else { true } }) else { return nil }
            var column = 0
            if case .tableCell(let place) = path.last?.kind { column = place }
            let empty = [AttributedString](repeating: AttributedString(), count: columns.count)
            guard columns.indices.contains(column) else { return nil }
            var (line, isMore) = (SaidGroup.Line(content: .rule), false)
            var found = SaidTable(sides: columns.map { $0.alignment == .right ? .trailing : $0.alignment == .center ? .center : .leading }, header: empty)
            if table == part.identity, let last, case .table(let begun) = last.content {
                (line, found, isMore) = (last, begun, true)
            } else {
                let place = standing(in: Array(path[..<depth]))
                (line.mark, line.depth, row) = (place.mark, place.depth, nil)
            }
            if case .tableHeaderRow = its.kind {
                found.header[column] = Self.words(said)
            } else {
                // A row without any words is not there at all.
                if row != its.identity { found.rows.append(empty) }
                row = its.identity
                found.rows[found.rows.count - 1][column] = Self.words(said)
            }
            table = part.identity
            line.content = .table(found)
            return (line, isMore, false)
        }
        table = nil
        var place = standing(in: path)
        switch path.last?.kind {
        case .thematicBreak: return (.init(mark: place.mark, depth: place.depth, content: .rule), false, false)
        case .codeBlock:
            let code = String(said.characters).trimmingCharacters(in: .newlines)
                .replacing(String(Self.open), with: "[ ]").replacing(String(Self.done), with: "[x]")
            return code.isEmpty ? nil : (.init(mark: place.mark, depth: place.depth, content: .code(code)), false, false)
        case .header:
            var words = Self.words(said)
            // In a list or a quote it stands out as bold words and does not begin a bubble.
            if path.count > 1 { words.inlinePresentationIntent = .stronglyEmphasized }
            return (.init(mark: place.mark, depth: place.depth, content: .words(words)), false, path.count == 1)
        default:
            var words = Self.words(said)
            if let first = words.characters.first, first == Self.open || first == Self.done {
                words.characters.removeFirst()
                while words.characters.first?.isWhitespace == true { words.characters.removeFirst() }
                if place.mark != nil { place.mark = .task(isDone: first == Self.done) }
            }
            return (.init(mark: place.mark, depth: place.depth, content: .words(words)), false, false)
        }
    }

    private mutating func put(_ found: (line: SaidGroup.Line, isMore: Bool, isHeading: Bool), isAlone: Bool) {
        let last = groups.count - 1
        if found.isMore { groups[last].lines.removeLast() }
        guard let words = found.line.words, isAlone else { return groups[last].lines.append(found.line) }
        if found.isHeading { return groups.append(SaidGroup(heading: words)) }
        // Most models write a heading as a line of bold words.
        var plain: [AttributedString] = []
        func flush() {
            guard var joined = plain.first else { return }
            for line in plain.dropFirst() { joined += AttributedString("\n") + line }
            groups[groups.count - 1].lines.append(.init(content: .words(joined)))
            plain = []
        }
        for line in words.lines {
            if let heading = line.asHeading { flush(); groups.append(SaidGroup(heading: heading)) } else { plain.append(line) }
        }
        flush()
    }

    /// How deep in lists something stands, and its mark if it is the first in its item.
    private mutating func standing(in path: [PresentationIntent.IntentType]) -> (mark: SaidMark?, depth: Int) {
        var (depth, dots, isOrdered) = (0, 0, false)
        var mark: SaidMark?
        for part in path {
            switch part.kind {
            case .orderedList: isOrdered = true
            case .unorderedList: (isOrdered, dots) = (false, dots + 1)
            case .listItem(let ordinal):
                depth += 1
                // Only the innermost item has a mark here. One around it that has no words of its own needs none.
                mark = marked.insert(part.identity).inserted ? .sign(isOrdered ? "\(ordinal)." : dots == 1 ? "•" : dots == 2 ? "◦" : "▪") : nil
            default: break
            }
        }
        return (mark, depth)
    }

    /// The words of a block, with its lines where they were written, and without what only this reader needs.
    private static func words(_ said: AttributedSubstring) -> AttributedString {
        var words = AttributedString()
        for run in said.runs {
            let intent = run.inlinePresentationIntent ?? []
            var part = AttributedString(said[run.range])
            let isBreak = intent.contains(.inlineHTML) && String(part.characters).wholeMatch(of: /<br *\/?>/.ignoresCase()) != nil
            if isBreak || !intent.isDisjoint(with: [.softBreak, .lineBreak]) { part = AttributedString("\n") }
            part.presentationIntent = nil
            words += part
        }
        return words
    }
}

private nonisolated extension AttributedString {
    var lines: [AttributedString] {
        var (lines, rest) = ([AttributedString](), self)
        while let end = rest.characters.firstIndex(of: "\n") {
            lines.append(AttributedString(rest[..<end]))
            rest = AttributedString(rest[rest.characters.index(after: end)...])
        }
        return lines + [rest]
    }

    /// A line of bold words alone, without the colon after them.
    var asHeading: AttributedString? {
        var words = self
        if words.characters.last == ":", words.runs.last?.inlinePresentationIntent?.contains(.stronglyEmphasized) != true { words.characters.removeLast() }
        guard !words.characters.isEmpty, words.runs.allSatisfy({ $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true }) else { return nil }
        return words
    }
}

// MARK: - Said elsewhere

nonisolated extension String {
    /// What fits a small card: the words before the first heading, table or the like, which say the most important.
    var opening: String {
        let groups = SaidGroup.all(in: self)
        guard let first = groups.first else { return withoutSessionLinks }
        let words = first.heading == nil ? first.lines.prefix { $0.words != nil } : []
        if words.isEmpty { return spoken }
        // Nothing but words: they keep what is bold in them.
        if groups.count == 1, words.count == first.lines.count, words.allSatisfy({ $0.mark == nil }) { return withoutSessionLinks }
        return words.compactMap { $0.words.map { String($0.characters) } }.joined(separator: "\n")
    }

    /// All of it as sentences, for VoiceOver.
    var spoken: String {
        SaidGroup.all(in: self).flatMap { group in (group.heading.map { [String($0.characters)] } ?? []) + Self.spoken(group.lines) }.joined(separator: "\n")
    }

    private static func spoken(_ lines: [SaidGroup.Line]) -> [String] {
        lines.flatMap { line -> [String] in
            let said: [String] = switch line.content {
            case .words(let words): [String(words.characters)]
            case .code(let code): [code]
            case .table(let table): table.rows.isEmpty ? [table.spokenHeader] : table.rows.map(table.spoken)
            case .quote(let lines): spoken(lines)
            case .rule: []
            }
            guard let first = said.first, let mark = line.mark else { return said }
            return switch mark {
            case .sign(let sign): sign.first?.isNumber == true ? ["\(sign) \(first)"] + said.dropFirst() : said
            case .task(let isDone): ["\(isDone ? "Done" : "Not done"): \(first)"] + said.dropFirst()
            }
        }
    }

    /// An answer that is still being given, without what would look broken until the rest of it is there: half a link, a
    /// table that has no more than its first line, a line of nothing but signs, and bold words or code that have no end yet.
    var asFarAsGiven: String {
        var lines = withoutHalfLink.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        func bare(_ line: String?) -> String { line?.trimmingCharacters(in: .whitespaces) ?? "" }
        while !lines.isEmpty, bare(lines.last).isEmpty { lines.removeLast() }
        // Under words, `-` alone would make a heading of them.
        if lines.last?.wholeMatch(of: /[-=*_|:+#`~> \t]*/) != nil { lines.removeLast() }
        if bare(lines.last).hasPrefix("|"), !bare(lines.dropLast().last).hasPrefix("|") { lines.removeLast() }
        guard var last = lines.popLast() else { return "" }
        if lines.count(where: { bare($0).hasPrefix("```") }).isMultiple(of: 2), !bare(last).hasPrefix("```") {
            for sign in ["`", "**"] where last.ranges(of: sign).count % 2 == 1 {
                while last.last?.isWhitespace == true { last.removeLast() }
                if last.hasSuffix(sign) { last.removeLast(sign.count) } else { last += sign }
            }
        }
        return (lines + [last]).joined(separator: "\n")
    }

    /// While an answer is still being given, a link at its end may be half there. Its words are shown and its address is not.
    private var withoutHalfLink: String {
        replacing(/\[([^\[\]]*)(?:\](?:\([^)]*)?)?$/) { String($0.output.1) }
    }
}
