import RevZeroCore
import SwiftUI
import Synchronization

/// The words of one group of an answer, and the tables, lists, quotes and code among them.
struct SaidWords: View {
    let group: SaidGroup
    /// One of several, which are all equally wide, so that they are seen as one answer.
    var isOneOfSeveral = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.talk.within) {
            if let heading = group.heading { SaidLine(words: heading).bold().accessibilityAddTraits(.isHeader) }
            SaidLines(lines: group.lines)
        }
        .frame(maxWidth: isOneOfSeveral ? .infinity : nil, alignment: .leading)
    }
}

/// Blocks one below the other. Those of a list stand further in, with their marks in the room before them.
private struct SaidLines: View {
    let lines: [SaidGroup.Line]

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.talk.within) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                // Deeper than this there would be no room for words on a phone.
                let inset = Theme.talk.listWords * Double(min(line.depth, 4))
                if let mark = line.mark {
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        view(of: mark).frame(minWidth: Theme.talk.listWords, alignment: .leading)
                        content(of: line)
                    }
                    .padding(.leading, max(0, inset - Theme.talk.listWords))
                } else {
                    content(of: line).padding(.leading, inset)
                }
            }
        }
    }

    @ViewBuilder private func view(of mark: SaidSign) -> some View {
        switch mark {
        // A dot says nothing to who hears it.
        case .dot(let sign): Text(sign).accessibilityHidden(true)
        case .number(let sign): Text(sign)
        case .task(let isDone):
            Image(systemName: isDone ? "checkmark.square.fill" : "square").imageScale(.small)
                .accessibilityLabel(isDone ? "Done" : "Not done")
        }
    }

    @ViewBuilder private func content(of line: SaidGroup.Line) -> some View {
        switch line.content {
        case .words(let words): SaidLine(words: words)
        case .formula(let formula, let spoken): FormulaLine(formula: formula, spoken: spoken).isGround()
        case .code(let code): SaidCode(code: code).isGround()
        case .table(let table): SaidTableView(table: table).isGround()
        case .quote(let lines):
            SaidLines(lines: lines)
                .padding(.leading, Theme.talk.listWords)
                .overlay(alignment: .leading) { Capsule().fill(Theme.line).frame(width: 3) }
        case .rule: Divider().isGround() // NATIVE
        }
    }
}

/// Lines that are kept as they are. Long ones go on past the edge, because a break in them would mean something.
private struct SaidCode: View {
    let code: String

    var body: some View {
        ScrollView(.horizontal) {
            Text(code).monospaced().styled(.words).surface(.rows)
                .padding(Theme.talk.bubbleTop)
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .background(Theme.fill, in: .rect(cornerRadius: Theme.talk.bubbleRadius - Theme.talk.bubbleTop))
    }
}

/// Words that run on. A session that is named in them is a small teal label with a speech bubble, and a tap
/// on it opens the session.
struct SaidLine: View {
    let words: AttributedString
    @Environment(\.sessions) private var sessions
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var scheme
    @Environment(\.displayScale) private var scale
    @Environment(\.textPoints) private var points

    var body: some View {
        let ink = Styles.link(contrast)
        let said = self.said(ink)
        let pieces = said.runs[\.link].map { (link: $0.0, words: AttributedString(said[$0.1])) }
        if pieces.contains(where: { $0.link?.session != nil }) {
            pieces.reduce(Text(verbatim: "")) { text, piece in
                guard let link = piece.link, link.session != nil else { return Text("\(text)\(self.text(piece.words))") }
                return Text("\(text)\(SessionLabel.text(piece.words, link, ink))")
            }
            .textRenderer(SessionLabels(ink: ink))
        } else {
            text(said)
        }
    }

    private func text(_ words: AttributedString) -> Text {
        words.hasFormula ? Formulas.text(words, points: points, scale: scale, isDark: scheme == .dark) : Text(words)
    }

    /// What names no session of this project is left as plain words, so that nothing looks as if it could be opened when it
    /// cannot. A link to somewhere else has the same teal, and a line under it instead of a label.
    private func said(_ ink: Color) -> AttributedString {
        var said = words
        for (link, place) in words.runs[\.link] {
            guard let link else { continue }
            if let id = link.session {
                if id != 0, sessions?.session(numbered: id) == nil { said[place].link = nil }
            } else {
                said[place].swiftUI.underlineStyle = .single
                said[place].swiftUI.foregroundColor = ink
            }
        }
        return said
    }
}

/// The name of a session alone, on what opens it, in the look it has in a sentence.
struct SessionLabel: View {
    let title: String
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        let ink = Styles.link(contrast)
        Self.text(AttributedString(title), nil, ink).textRenderer(SessionLabels(ink: ink))
    }

    /// The room at both ends of the label and that of its sign are spaces that never break, so they belong to the link: a tap
    /// on the sign opens the session too, and nothing lies over what stands beside the label.
    fileprivate static func text(_ words: AttributedString, _ link: URL?, _ ink: Color) -> Text {
        func part(_ words: AttributedString, _ part: SessionName.Part) -> Text {
            var words = words
            words.link = link
            words.swiftUI.foregroundColor = ink
            return Text(words).customAttribute(SessionName(part: part))
        }
        return Text("\(part(AttributedString(SessionName.start), .start))\(part(words, .words))\(part(AttributedString(SessionName.end), .end))")
    }
}

nonisolated extension URL {
    /// `#3`, the number of a session.
    var session: UInt32? { scheme == nil ? fragment().flatMap { UInt32($0) } : nil }

    /// `#report/bracket-check`, the name of a report in this project.
    var report: String? {
        guard scheme == nil, let fragment = fragment(), fragment.hasPrefix("report/") else { return nil }
        return String(fragment.dropFirst("report/".count))
    }
}

/// Marks the words that name a session, and the room before and after them.
nonisolated struct SessionName: TextAttribute {
    enum Part { case start, words, end }

    let part: Part

    /// Half the size of the words is free, and then comes the room of the sign with the distance to the name: the whole size
    /// and a sixth.
    static let start = "\u{2002}\u{2060}\u{2003}\u{2060}\u{2006}\u{2060}"
    static let end = "\u{2060}\u{2002}\u{2060}"
}

/// Draws a shape behind the names of sessions, and a speech bubble before each.
// CUSTOM: the system puts only a square behind words, and a symbol among them is no part of their link.
private nonisolated struct SessionLabels: TextRenderer {
    let ink: Color
    /// Where a name goes on in another line, its label reaches this far past the letters. It is not told to the system as
    /// `displayPadding`, which makes the words narrower when they are measured than when they are drawn: at some widths an
    /// empty line then stood below them.
    private let overhang: CGFloat = 4

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for line in layout {
            var label: [(part: SessionName.Part, place: CGRect)] = []
            for run in line {
                let part = run[SessionName.self]?.part
                // Two names can stand side by side.
                if part == nil || part == .start { draw(label, in: context); label = [] }
                if let part { label.append((part, run.typographicBounds.rect)) }
            }
            draw(label, in: context)
            context.draw(line)
        }
    }

    private func draw(_ label: [(part: SessionName.Part, place: CGRect)], in context: GraphicsContext) {
        guard let first = label.first, let last = label.last else { return }
        var shape = label.reduce(first.place) { $0.union($1.place) }
        if first.part != .start { shape.origin.x -= overhang; shape.size.width += overhang }
        if last.part != .end { shape.size.width += overhang }
        context.fill(Path(roundedRect: shape, cornerRadius: shape.height / 2), with: .color(Theme.personBubble))
        guard first.part == .start else { return }
        var sign = context.resolve(Image(systemName: "message"))
        guard sign.size.width > 0 else { return }
        sign.shading = .color(ink)
        // Half the size of the words, the size and a sixth of it are together five thirds.
        let size = first.place.width * 3 / 5
        let width = size * 0.8
        let height = width * sign.size.height / sign.size.width
        context.draw(sign, in: CGRect(x: first.place.minX + size / 2, y: first.place.midY - height / 2, width: width, height: height))
    }
}

// MARK: - From the core

/// A part of an answer that has a bubble of its own, as the core reads it (`saidBubbles`), with words the system can show.
nonisolated struct SaidGroup: Sendable {
    /// One block of it, below the one before.
    struct Line: Sendable {
        /// Before the first block of an item in a list.
        var mark: SaidSign?
        /// How many lists it stands in.
        var depth: Int
        var content: Content

        /// Its words, when it is nothing but words.
        var words: AttributedString? { if case .words(let words) = content { words } else { nil } }

        fileprivate init(_ block: SaidBlock) {
            (mark, depth) = (block.mark, Int(block.depth))
            content = switch block.content {
            case .words(let runs): .words(AttributedString(runs))
            case .formula(let formula, let spoken): .formula(formula, spoken: spoken)
            case .code(let text): .code(text)
            case .table(let grid): .table(SaidTable(grid))
            case .quote(let blocks): .quote(blocks.map(Line.init))
            case .rule: .rule
            }
        }
    }

    enum Content: Sendable {
        case words(AttributedString)
        /// In a line of its own.
        case formula(Formula, spoken: String)
        case code(String)
        case table(SaidTable)
        case quote([Line])
        /// A line across.
        case rule
    }

    var heading: AttributedString?
    var lines: [Line]

    /// What was read is kept for a while, because a view asks again each time it is laid out.
    static func all(in words: String) -> [SaidGroup] {
        if let known = known.withLock({ $0[words] }) { return known }
        let groups = soFar(in: words)
        known.withLock {
            // About half a megabyte with what is made of it, and most of it from answers that are long gone.
            if $0.count >= 64 || $0.keys.reduce(words.utf8.count, { $0 + $1.utf8.count }) > 131_072 { $0.removeAll() }
            $0[words] = groups
        }
        return groups
    }

    /// The same for an answer that is still being given. Each beginning of it is read once, and would only push out others.
    static func soFar(in words: String) -> [SaidGroup] {
        saidBubbles(words: words).map { SaidGroup(heading: $0.heading.map(AttributedString.init), lines: $0.blocks.map(Line.init)) }
    }

    private static let known = Mutex<[String: [SaidGroup]]>([:])
}

nonisolated struct SaidTable: Sendable {
    var sides: [SaidSide]
    var header: [AttributedString]
    var rows: [[AttributedString]]
    /// For who hears it.
    var spokenHeader: String
    var spokenRows: [String]

    fileprivate init(_ grid: SaidGrid) {
        (sides, spokenHeader, spokenRows) = (grid.sides, grid.spokenHeader, grid.spokenRows)
        header = grid.header.map(AttributedString.init)
        rows = grid.rows.map { $0.map(AttributedString.init) }
    }
}

nonisolated extension AttributedString {
    init(_ runs: [SaidRun]) {
        self = runs.enumerated().reduce(into: AttributedString()) { words, item in
            let (place, run) = item
            var part = AttributedString(run.text)
            var look: InlinePresentationIntent = []
            if run.isBold { look.insert(.stronglyEmphasized) }
            if run.isSlanted { look.insert(.emphasized) }
            if run.isCode { look.insert(.code) }
            if run.isStruck { look.insert(.strikethrough) }
            if !look.isEmpty { part.inlinePresentationIntent = look }
            part.link = run.link.flatMap { URL(string: $0) }
            part[FormulaMark.Key.self] = run.formula.map { FormulaMark(formula: $0, place: place) }
            words += part
        }
    }
}
