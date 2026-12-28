import SwiftUI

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

    @ViewBuilder private func view(of mark: SaidMark) -> some View {
        switch mark {
        // A dot says nothing to who hears it.
        case .sign(let sign): Text(sign).accessibilityHidden(sign.first?.isNumber != true)
        case .task(let isDone):
            Image(systemName: isDone ? "checkmark.square.fill" : "square").imageScale(.small)
                .accessibilityLabel(isDone ? "Done" : "Not done")
        }
    }

    @ViewBuilder private func content(of line: SaidGroup.Line) -> some View {
        switch line.content {
        case .words(let words): SaidLine(words: words)
        case .code(let code): SaidCode(code: code)
        case .table(let table): SaidTableView(table: table)
        case .quote(let lines):
            SaidLines(lines: lines)
                .padding(.leading, Theme.talk.listWords)
                .overlay(alignment: .leading) { Capsule().fill(Theme.line).frame(width: 3) }
        case .rule: Divider() // NATIVE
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

/// Words that run on. A session that is named in them is a small label, and a tap on it opens the session.
struct SaidLine: View {
    let words: AttributedString
    @Environment(\.sessions) private var sessions

    var body: some View {
        let said = self.said
        let pieces = said.runs[\.link].map { (link: $0.0, words: AttributedString(said[$0.1])) }
        if pieces.contains(where: { $0.link?.session != nil }) {
            pieces.reduce(Text(verbatim: "")) { text, piece in
                guard let link = piece.link, link.session != nil else { return Text("\(text)\(Text(piece.words))") }
                return Text("\(text)\(Self.name(piece.words, link).customAttribute(SessionName()))")
            }
            .textRenderer(SessionLabels())
        } else {
            Text(said)
        }
    }

    /// What names no session of this project is left as plain words, so that nothing looks as if it could be opened when it
    /// cannot. A link to somewhere else has a line under it: its ink is that of the words.
    private var said: AttributedString {
        var said = words
        for (link, place) in words.runs[\.link] {
            guard let link else { continue }
            if let id = link.session {
                if id != 0, sessions?.session(numbered: id) == nil { said[place].link = nil }
            } else {
                said[place].swiftUI.underlineStyle = .single
            }
        }
        return said
    }

    /// The room at both ends of the label is a space that never breaks, so it belongs to the words and cannot lie over what
    /// stands beside it.
    private static func name(_ words: AttributedString, _ link: URL) -> Text {
        var air = AttributedString("\u{2005}\u{2060}")
        air.link = link
        var end = AttributedString("\u{2060}\u{2005}")
        end.link = link
        return Text(air + words + end)
    }
}

nonisolated extension URL {
    /// `#3`, the number of a session.
    var session: UInt32? { scheme == nil ? fragment().flatMap { UInt32($0) } : nil }
}

/// Marks the words that name a session.
private nonisolated struct SessionName: TextAttribute {}

/// Draws a shape behind the names of sessions.
// CUSTOM: the system puts only a square behind words.
private nonisolated struct SessionLabels: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for line in layout {
            var label: CGRect?
            for run in line {
                if run[SessionName.self] != nil {
                    let part = run.typographicBounds.rect
                    label = label?.union(part) ?? part
                } else if let done = label {
                    fill(done, in: context)
                    label = nil
                }
            }
            if let label { fill(label, in: context) }
            context.draw(line)
        }
    }

    private func fill(_ label: CGRect, in context: GraphicsContext) {
        context.fill(Path(roundedRect: label, cornerRadius: label.height / 2), with: .color(.primary.opacity(0.1)))
    }
}
