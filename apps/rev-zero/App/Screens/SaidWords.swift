import SwiftUI

/// The words of an answer. A session that is named in them is a small label, and a tap on it opens the session.
struct SaidWords: View {
    let words: String

    var body: some View {
        let said = (try? AttributedString(markdown: words, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(words)
        let pieces = said.runs[\.link].map { (link: $0.0, words: AttributedString(said[$0.1])) }
        if pieces.contains(where: { $0.link?.isSession == true }) {
            pieces.reduce(Text(verbatim: "")) { text, piece in
                guard let link = piece.link, link.isSession else { return Text("\(text)\(Text(piece.words))") }
                return Text("\(text)\(Self.name(piece.words, link).customAttribute(SessionName()))")
            }
            .textRenderer(SessionLabels())
        } else {
            Text(said)
        }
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

private extension URL {
    /// `#3`, the number of a session.
    nonisolated var isSession: Bool { scheme == nil && fragment().flatMap { UInt32($0) } != nil }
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
