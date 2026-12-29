import Foundation

/// The words of a report as they are laid out: its title, and then blocks and pictures in the order they were written.
nonisolated struct ReportText {
    struct Picture: Hashable {
        /// Beside the words, in the report's own folder.
        var file: String
        var caption: String
    }

    enum Part {
        case heading(AttributedString)
        case line(SaidGroup.Line)
        case picture(Picture)
    }

    private(set) var title: String?
    private(set) var parts: [Part] = []
    private(set) var pictures: [Picture] = []

    /// Goes before the number of a picture, in the place where it stood. No keyboard has it.
    private static let sign: Character = "\u{E002}"

    /// `SaidGroup` reads the words as it reads an answer. It keeps no pictures, so each leaves its number.
    init(_ markdown: String) {
        var found: [Picture] = []
        let words = markdown.replacing(/^[ \t]*!\[([^\]\n]*)\]\(<?([^)>\n]+)>?\)[ \t]*$/.anchorsMatchLineEndings()) { match in
            let file = String(match.output.2)
            found.append(Picture(file: file.removingPercentEncoding ?? file, caption: String(match.output.1)))
            return "\n\(Self.sign)\(found.count - 1)\n"
        }
        for group in SaidGroup.all(in: words) {
            if let heading = group.heading {
                if title == nil, parts.isEmpty { title = String(heading.characters) } else { parts.append(.heading(heading)) }
            }
            for line in group.lines {
                let said = line.words.map { String($0.characters) }
                if let said, said.first == Self.sign, let place = Int(said.dropFirst()), found.indices.contains(place) {
                    parts.append(.picture(found[place]))
                } else {
                    parts.append(.line(line))
                }
            }
        }
        // Each once, for who goes through them.
        var seen: Set<String> = []
        pictures = found.filter { seen.insert($0.file).inserted }
    }
}
