#if DEBUG
import Foundation
import RevZeroCore

/// Answers with everything that a model writes in Markdown, for the eye, and what was read in them, for CI.
enum DemoWords {
    static func answer(for view: String) -> String {
        switch view {
        case "formatting-lists": lists
        case "formatting-wide": wide
        case "formatting-formulas": formulas
        case "formatting-formulas-more": moreFormulas
        default: table
        }
    }

    static func report(_ view: String) {
        for (place, group) in SaidGroup.all(in: answer(for: view)).enumerated() {
            print("said \(place): \(group.heading.map { "# \(String($0.characters)) " } ?? "")\(group.lines.map(outline).joined(separator: " "))") // lint: allow read by CI
        }
        if view == "formatting-lists" { OldNew.compare() }
        // Whatever part of an answer is there, no sign of a table is ever seen as words.
        let answer = answer(for: view)
        let broken = answer.indices.filter { end in
            SaidGroup.all(in: saidSoFar(words: String(answer[..<end]))).contains { $0.lines.contains { $0.words?.characters.contains { "|\\".contains($0) } == true } }
        }
        print("said: \(broken.count) of \(answer.count) beginnings show a sign") // lint: allow read by CI
        print("said aloud: \(saidAloud(words: answer).replacing("\n", with: " / "))") // lint: allow read by CI
        print("said first: \(saidFirst(words: answer).replacing("\n", with: " / "))") // lint: allow read by CI
    }

    private static func outline(_ line: SaidGroup.Line) -> String {
        let mark = switch line.mark {
        case nil: ""
        case .dot(let sign), .number(let sign): sign
        case .task(let isDone): isDone ? "done" : "open"
        }
        let content = switch line.content {
        case .words(let words): "\(words.characters.count)"
        case .formula(_, let spoken): "formula(\(spoken))"
        case .code(let code): "code\(code.split(separator: "\n").count)"
        case .table(let table): "table\(table.sides.count)x\(table.rows.count)"
        case .quote(let lines): "quote(\(lines.map(outline).joined(separator: " ")))"
        case .rule: "rule"
        }
        return "[\(line.depth)\(mark) \(content)]"
    }

    /// The table directly under words, as models often write it.
    private static let table = """
        The steering wheel has no slider of its own. It follows Steering at exactly **20 to 1**, so ±18° at the road wheels gives one full turn each way.
        | Slider | Limits | Movement |
        |---|---|---|
        | Gear_gate | –7 to 7° | side to side |
        | Gear_shift | –8 to 8° | positive is forward |
        | High_low_range | –9 to 9° | positive is forward |
        | Diff_lock | –6 to 0° | –6 is towards the car's left |
        | Handbrake | 0 to 30° | pulls up |
        | Clutch | 0 to 24° | |

        **Changed from before**
        - The column keeps its 62° angle.
        """

    /// The answer that the owner sent a picture of, when formulas were still seen as they are written.
    private static let weighed = #"""
        I calculated them rather than measuring the forces directly: the 25.4 g lid weighs \(0.0254 \times 9.81 \approx 0.249\ \text{N}\). Assuming 30 strands at 45° share that load equally, each carries \(0.249 \div (30 \sin 45^\circ) \approx 0.0117\ \text{N}\) axially; uneven loading could make some forces higher.
        """#

    /// Short enough for the card over the model.
    static let brief = #"The lid weighs \(0.0254 \times 9.81 \approx 0.249\ \text{N}\), so each strand carries \(\frac{1}{30}\) of it."#

    private static let formulas = weighed + "\n\n" + #"""
        ### Will a strand buckle?
        By Euler's formula it holds
        \[
        F_{\text{crit}} = \frac{\pi^2 E I}{(K L)^2}, \qquad I = \frac{\pi d^4}{64}
        \]
        with \(K = 1\), so a strand costs $5 to $10 less than a rod.

        | Strand | \(\sigma = \frac{F}{A}\) | Limit |
        |---|--:|---|
        | Sleeve | \(0.0149\,\text{MPa}\) | \(\le 40\,\text{MPa}\) |
        | Cap | \(3.2 \times 10^{-3}\,\text{MPa}\) | \(\sqrt{\sigma_x^2 + 3\tau^2}\) |
        """#

    private static let moreFormulas = #"""
        - The deflection is \(\delta = \frac{F L^3}{3 E I}\), and **the area** \(A = \pi r^2\).
        - Over the whole length:
          $$\int_0^L w(x)\,dx = \sum_{i=1}^{n} F_i$$

        > In a quote: \(\color{red}{\sigma} > \color{green}{40}\)

        \[ \sigma_v = \sqrt{\tfrac{1}{2}\left[(\sigma_1 - \sigma_2)^2 + (\sigma_2 - \sigma_3)^2 + (\sigma_3 - \sigma_1)^2\right]} \le \frac{R_{p0.2}}{S} \]

        \[ \begin{pmatrix} x' \\ y' \end{pmatrix} = \begin{pmatrix} \cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{pmatrix} \begin{pmatrix} x \\ y \end{pmatrix} \]
        """#

    private static let lists = """
        ### Print it
        1. Turn the cup so that its *flat side* is down.
           - Use a brim of 5 mm.
             - None on a clean plate.
           - Take `0.2 mm` layers.
        2. Print the lid.

        ### Still to do
        - [x] Round the rim
        - [ ] Cut the slot

        ### Good to know
        > PLA goes soft in a hot window.
        > - PETG does not.

        ---

        The walls are ~~2 mm~~ 3 mm. More is in [the guide](https://example.com/guide).
        """

    private static let wide = """
        | Part | Material | Width | Depth | Height | Weight | What to look out for |
        |:--|:-:|--:|--:|--:|--:|---|
        | Cup | PETG | 80 mm | 80 mm | 100 mm | 64 g | The tallest part, so slow the printer down at the top |
        | Tray | PLA | 120 mm | 70 mm | 22 mm | 58 g | Flat floor<br>No brim |

        ```gcode
        M104 S240 ; heat the nozzle for PETG, and wait for it below
        G28
        G1 Z0.2 F1200
        ```
        """
}

/// A part of an answer that has a bubble of its own: a heading and what stands under it. Most answers are one group with
/// no heading.
nonisolated struct OldGroup {
    /// One block of it, below the one before.
    struct Line {
        /// Before the first block of an item in a list.
        var mark: OldMark?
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
        case table(OldTable)
        case quote([Line])
        /// A line across.
        case rule
    }

    var heading: AttributedString?
    var lines: [Line] = []
}

nonisolated enum OldMark: Equatable {
    /// `•` or `2.`
    case sign(String)
    /// A box to tick. It says how things stand, and nobody ticks it here.
    case task(isDone: Bool)
}

nonisolated struct OldTable {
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

nonisolated extension OldGroup {
    static func all(in words: String) -> [OldGroup] { read(words) }

    private static func read(_ words: String) -> [OldGroup] {
        // NATIVE: Foundation's reader of Markdown.
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let said = try? AttributedString(markdown: OldReader.prepared(words), options: options) else {
            return [OldGroup(lines: [Line(content: .words(AttributedString(words)))])]
        }
        var reader = OldReader()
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
private nonisolated struct OldReader {
    private(set) var groups = [OldGroup()]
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
        var (within, isGoingOn) = ([OldGroup.Line](), false)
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
    private mutating func line(_ said: AttributedSubstring, _ path: [PresentationIntent.IntentType], after last: OldGroup.Line?) -> (line: OldGroup.Line, isMore: Bool, isHeading: Bool)? {
        for (depth, part) in path.enumerated() {
            guard case .table(let columns) = part.kind else { continue }
            guard let its = path[(depth + 1)...].first(where: { if case .tableCell = $0.kind { false } else { true } }) else { return nil }
            var column = 0
            if case .tableCell(let place) = path.last?.kind { column = place }
            let empty = [AttributedString](repeating: AttributedString(), count: columns.count)
            guard columns.indices.contains(column) else { return nil }
            var (line, isMore) = (OldGroup.Line(content: .rule), false)
            var found = OldTable(sides: columns.map { $0.alignment == .right ? .trailing : $0.alignment == .center ? .center : .leading }, header: empty)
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

    private mutating func put(_ found: (line: OldGroup.Line, isMore: Bool, isHeading: Bool), isAlone: Bool) {
        let last = groups.count - 1
        if found.isMore { groups[last].lines.removeLast() }
        guard let words = found.line.words, isAlone else { return groups[last].lines.append(found.line) }
        if found.isHeading { return groups.append(OldGroup(heading: words)) }
        // Most models write a heading as a line of bold words.
        var plain: [AttributedString] = []
        func flush() {
            guard var joined = plain.first else { return }
            for line in plain.dropFirst() { joined += AttributedString("\n") + line }
            groups[groups.count - 1].lines.append(.init(content: .words(joined)))
            plain = []
        }
        for line in words.lines {
            if let heading = line.asHeading { flush(); groups.append(OldGroup(heading: heading)) } else { plain.append(line) }
        }
        flush()
    }

    /// How deep in lists something stands, and its mark if it is the first in its item.
    private mutating func standing(in path: [PresentationIntent.IntentType]) -> (mark: OldMark?, depth: Int) {
        var (depth, dots, isOrdered) = (0, 0, false)
        var mark: OldMark?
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


nonisolated enum OldNew {
    /// Runs of one look are one, and a block of HTML has no empty line at its end.
    static func words(_ said: AttributedString) -> String {
        var runs: [(text: String, look: String)] = []
        for run in said.runs {
            let intent = run.inlinePresentationIntent ?? []
            let look = "\(intent.contains(.stronglyEmphasized) ? "b" : "")\(intent.contains(.emphasized) ? "i" : "")\(intent.contains(.code) ? "c" : "")\(intent.contains(.strikethrough) ? "s" : "")\(run.link.map { "->\($0.absoluteString)" } ?? "")"
            let text = String(said[run.range].characters)
            if runs.last?.look == look { runs[runs.count - 1].text += text } else { runs.append((text, look)) }
        }
        if let last = runs.last, last.text.hasSuffix("\n") { runs[runs.count - 1].text.removeLast() }
        return runs.filter { !$0.text.isEmpty }.map { "\($0.text)|\($0.look)" }.joined(separator: "^")
    }
    static func old(_ line: OldGroup.Line) -> String {
        let mark = switch line.mark { case nil: ""; case .sign(let sign): sign; case .task(let isDone): "\(isDone)" }
        let content = switch line.content {
        case .words(let said): words(said)
        case .code(let code): "code \(code)"
        case .table(let table): "table \(([table.header] + table.rows).map { $0.map(words).joined(separator: ";") }.joined(separator: "/"))"
        case .quote(let lines): "quote(\(lines.map(old).joined(separator: " ")))"
        case .rule: "rule"
        }
        return "[\(line.depth)\(mark) \(content)]"
    }
    static func new(_ line: SaidGroup.Line) -> String {
        let mark = switch line.mark { case nil: ""; case .dot(let sign), .number(let sign): sign; case .task(let isDone): "\(isDone)" }
        let content = switch line.content {
        case .words(let said): words(said)
        case .formula(_, let spoken): "formula \(spoken)"
        case .code(let code): "code \(code)"
        case .table(let table): "table \(([table.header] + table.rows).map { $0.map(words).joined(separator: ";") }.joined(separator: "/"))"
        case .quote(let lines): "quote(\(lines.map(new).joined(separator: " ")))"
        case .rule: "rule"
        }
        return "[\(line.depth)\(mark) \(content)]"
    }
    static let pieces = [
        "Plain words here", "**Bold line**", "**Bold line:**", "**Bold**: and more", "# Heading", "### Small *slanted* heading", "- one", "- two **bold**", "  - inner", "    - innermost",
        "1. first", "2. second", "   3) deep", "* star", "+ plus", "• dot", "- [ ] open", "- [x] done", "> quoted", "> - in a quote", ">> twice", "```", "let a = 1", "    four spaces", "---", "",
        "", "", "| A | B |", "|---|:-:|", "| 1 | 2 |", "| only one |", "a `code` b", "~~gone~~ and ~one~", "[Lid](#3) says", "[guide](https://example.com/a?b=1&c=2)", "https://example.com/bare", "<https://example.com/angle>",
        "www.example.com", "me@example.com", "line<br>break", "<b>html</b>", "<div>", "</div>", "&amp; &lt; \\* \\_", "***both***", "a * b * c", "snake_case_word", "5 * 3 = 15", "![alt](pic.png)", "ends with two  ", "ends with \\\\", "\u{E100}4\u{E100}", "Ünïcödé 🎉", "[half](", "**open", "1986. A year", "===",
        "(see https://a.b/c).", "https://a.b/x_(y) and", "Look at www.a.b!", "http://localhost:3000", "a@b", "x.y+z@mail.co.uk, too", "https://a_b.c_d.com", "HTTPS://EXAMPLE.com/Q?a=1&amp;b=2", "foo:https://a.b",
        "**https://a.b**", "`https://a.b`", "[https://a.b](https://c.d)", "ftp://a.b/c;", "1. https://a.b/ä?x=y#z", "| https://a.b | www.c.d |", "*www.a.b*", "https://", "www.", "www.a", "me@a_b.com", "me@a.b.", "https://a.b/&copy;",
    ]
    static func compare() {
        var state: UInt64 = 0x9E37_79B9_7F4A_7C15
        func next(_ n: Int) -> Int { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return Int((state >> 8) % UInt64(n)) }
        var texts = pieces
        for _ in 0..<20_000 { texts.append((0..<(1 + next(6))).map { _ in pieces[next(pieces.count)] }.joined(separator: "\n")) }
        var (differ, shown) = (0, 0)
        for text in texts {
            let before = OldGroup.all(in: text).map { "{\($0.heading.map { "# \(words($0))" } ?? "")\($0.lines.map(old).joined(separator: " "))}" }.joined()
            let after = SaidGroup.all(in: text).map { "{\($0.heading.map { "# \(words($0))" } ?? "")\($0.lines.map(new).joined(separator: " "))}" }.joined()
            guard before != after else { continue }
            differ += 1
            guard text.count < 160, shown < 200 else { continue }
            shown += 1
            print("said-old-new: \(text.debugDescription)\nsaid-old \(before.debugDescription)\nsaid-new \(after.debugDescription)") // lint: allow read by CI
        }
        print("said-old-new: \(differ) of \(texts.count) differ") // lint: allow read by CI
    }
}
#endif
