import SwiftUI

/// A part of an answer that has a bubble of its own: a heading and what stands under it. Most answers are one group with
/// no heading.
nonisolated struct SaidGroup {
    struct Line {
        /// `•` or `2.` before a line of a list.
        var mark: String?
        var words: String
    }

    var heading: String?
    var lines: [Line] = []

    static func all(in words: String) -> [SaidGroup] {
        var groups = [SaidGroup()]
        var isJoined = false
        for line in words.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = line.trimmingCharacters(in: .whitespaces)
            if let heading = line.wholeMatch(of: /#{1,6} +(.+)|\*\*([^*]+)\*\*:?/) {
                groups.append(SaidGroup(heading: String(heading.1 ?? heading.2 ?? "")))
                isJoined = false
            } else if let item = line.wholeMatch(of: /(?:([-*•])|(\d{1,2}[.)])) +(.+)/) {
                groups[groups.count - 1].lines.append(Line(mark: item.2.map(String.init) ?? "•", words: String(item.3)))
                isJoined = false
            } else if line.isEmpty {
                isJoined = false
            } else if isJoined, let last = groups[groups.count - 1].lines.indices.last {
                groups[groups.count - 1].lines[last].words += "\n" + line
            } else {
                groups[groups.count - 1].lines.append(Line(words: line))
                isJoined = true
            }
        }
        return groups.filter { $0.heading != nil || !$0.lines.isEmpty }
    }
}

/// The words of one group of an answer.
struct SaidWords: View {
    let group: SaidGroup
    /// One of several, which are all equally wide, so that they are seen as one answer.
    var isOneOfSeveral = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.talk.within) {
            if let heading = group.heading { SaidLine(words: heading).bold().accessibilityAddTraits(.isHeader) }
            ForEach(Array(group.lines.enumerated()), id: \.offset) { _, line in
                if let mark = line.mark {
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        Text(mark).frame(minWidth: Theme.talk.listWords, alignment: .leading)
                        SaidLine(words: line.words)
                    }
                } else {
                    SaidLine(words: line.words)
                }
            }
        }
        .frame(maxWidth: isOneOfSeveral ? .infinity : nil, alignment: .leading)
    }
}

/// Words that run on. A session that is named in them is a small label, and a tap on it opens the session.
private struct SaidLine: View {
    let words: String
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
    /// cannot.
    private var said: AttributedString {
        var said = (try? AttributedString(markdown: words, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(words)
        for (link, place) in said.runs[\.link] {
            guard let id = link?.session, id != 0, sessions?.session(numbered: id) == nil else { continue }
            said[place].link = nil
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

nonisolated extension String {
    /// What fits a small card: of an answer with headings only what stands before them, which says the most important.
    var opening: String {
        let groups = SaidGroup.all(in: self)
        guard groups.count > 1, let first = groups.first, first.heading == nil else { return withoutSessionLinks }
        return first.lines.map(\.words).joined(separator: "\n").withoutSessionLinks
    }

    /// While an answer is still being given, a link at its end may be half there. Its words are shown and its address is not.
    var withoutHalfLink: String {
        replacing(/\[([^\[\]]*)(?:\](?:\([^)]*)?)?$/) { String($0.output.1) }
    }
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
