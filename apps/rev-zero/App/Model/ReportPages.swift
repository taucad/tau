import CoreGraphics
import CoreText
import Foundation
import ImageIO
import RevZeroCore

/// Draws a report as a PDF: words that can be searched and copied, tables, and pictures as they are in their files.
///
/// Every line, row and picture is a block that is never cut. Which page each stands on is the core's `pagePlaces`, with
/// proofs that none is cut, lost or out of order and that a heading stays with its words.
// CUSTOM: the system makes pages only of web pages and of views, and both cut lines and tables where a page ends.
nonisolated struct ReportPages {
    /// Sizes on paper, in points. They are read at arm's length and not from a screen, so `style.rs` is not asked.
    private enum Paper {
        static let margin: CGFloat = 56
        static let words: CGFloat = 10.5, title: CGFloat = 24, heading: CGFloat = 14, small: CGFloat = 8.5
        static let line: CGFloat = 1.4
        static let apart: CGFloat = 8, section: CGFloat = 20
        static let indent: CGFloat = 18
        static let picture: CGFloat = 270
        /// One that is taller than wide often has words under what it shows. Two of these fit on a page, on Letter too.
        static let tallPicture: CGFloat = 306
        static var ink: CGColor { CGColor(gray: 0.08, alpha: 1) }
        static var quiet: CGColor { CGColor(gray: 0.42, alpha: 1) }
        static var rule: CGColor { CGColor(gray: 0.8, alpha: 1) }
        static var fill: CGColor { CGColor(gray: 0.95, alpha: 1) }
        static var link: CGColor { CGColor(red: 0, green: 0.4, blue: 0.42, alpha: 1) }
    }

    private struct Block {
        var size: CGSize
        var gap: CGFloat = 0
        var keeps = false
        /// Draws it with its lower left corner at zero.
        var draw: (CGContext) -> Void
    }

    private let page: CGSize
    private var blocks: [Block] = []
    private var width: CGFloat { page.width - 2 * Paper.margin }
    private var room: CGFloat { page.height - 2 * Paper.margin }

    /// `project` stands under the title.
    @concurrent static func pdf(of draft: ReportDraft, project: String, on day: Date = .now, locale: Locale = .current) async throws -> (data: Data, pages: Int) {
        var pages = ReportPages(page: locale.measurementSystem == .us ? CGSize(width: 612, height: 792) : CGSize(width: 595, height: 842))
        let text = draft.text
        pages.add(AttributedString(draft.title), size: Paper.title, isBold: true, gap: 0, keepsNext: true)
        let date = day.formatted(.dateTime.day().month(.wide).year().locale(locale))
        pages.add(AttributedString("\(project), \(date)"), size: Paper.words, color: Paper.quiet, gap: 4)
        var gap = Paper.section
        for part in text.parts {
            switch part {
            case .heading(let words): pages.add(words, size: Paper.heading, isBold: true, gap: Paper.section, keepsNext: true)
            case .line(let line): pages.add(line, gap: gap)
            case .picture(let picture):
                guard let data = draft.pictures.first(where: { $0.name == picture.file })?.data else { continue }
                pages.add(data, caption: picture.caption)
            }
            gap = Paper.apart
        }
        if !draft.files.isEmpty {
            pages.add("Files with this report", size: Paper.heading, isBold: true, gap: Paper.section, keepsNext: true)
            for file in draft.files {
                pages.add(AttributedString("\(file.name), \(Int64(file.data.count).formatted(.byteCount(style: .file)))"), size: Paper.words, gap: 4)
            }
        }
        return try pages.drawn(title: draft.title)
    }

    private init(page: CGSize) { self.page = page }

    // MARK: - Blocks

    private mutating func add(_ line: SaidGroup.Line, gap: CGFloat, indent outer: CGFloat = 0, isQuote: Bool = false) {
        let indent = min(outer + Paper.indent * CGFloat(min(line.depth, 4)), width / 2)
        let first = blocks.count
        switch line.content {
        case .words(let words): add(words, size: Paper.words, gap: gap, indent: indent)
        case .formula(let formula, _):
            guard let piece = Formulas.drawing(of: formula)?.pieces.first else { break }
            // As large as the words, or as fits.
            let whole = width - indent, points = min(Paper.words, whole / max(CGFloat(piece.width), 0.01))
            let size = CGSize(width: width, height: CGFloat(piece.ascent + piece.descent) * points)
            let x = indent + (whole - CGFloat(piece.width) * points) / 2
            blocks.append(Block(size: size, gap: gap) { context in
                context.translateBy(x: x, y: CGFloat(piece.descent) * points)
                piece.draw(in: context, points: points, ink: Paper.ink)
            })
        case .code(let code):
            for (place, line) in code.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
                var words = AttributedString(line.isEmpty ? " " : String(line))
                words.inlinePresentationIntent = .code
                add(words, size: Paper.small, gap: place == 0 ? gap : 0, indent: indent + 6, isFilled: true)
            }
        case .table(let table): add(table, gap: gap, indent: indent)
        case .quote(let lines):
            for (place, line) in lines.enumerated() { add(line, gap: place == 0 ? gap : Paper.apart, indent: indent + Paper.indent, isQuote: true) }
        case .rule:
            let width = width
            blocks.append(Block(size: CGSize(width: width, height: 1), gap: gap) { context in
                context.setFillColor(Paper.rule)
                context.fill(CGRect(x: 0, y: 0, width: width, height: 0.5))
            })
        }
        guard blocks.indices.contains(first) else { return }
        if let mark = line.mark {
            let sign = switch mark {
            case .dot(let sign), .number(let sign): sign
            case .task(let isDone): isDone ? "☑" : "☐"
            }
            let words = Self.line(Self.text(AttributedString(sign), size: Paper.words))
            let (before, height) = (blocks[first].draw, blocks[first].size.height)
            blocks[first].draw = { context in
                before(context)
                Self.draw(words, x: indent - Paper.indent, height: height, in: context)
            }
        }
        if isQuote {
            for place in first..<blocks.count {
                let (before, height) = (blocks[place].draw, blocks[place].size.height)
                blocks[place].draw = { context in
                    context.setFillColor(Paper.rule)
                    context.fill(CGRect(x: outer - Paper.indent + 4, y: 0, width: 2, height: height))
                    before(context)
                }
            }
        }
    }

    /// Words, one block for each line of them. Neither the first nor the last stands alone on a page.
    private mutating func add(
        _ words: AttributedString, size: CGFloat, isBold: Bool = false, color: CGColor = Paper.ink, gap: CGFloat, indent: CGFloat = 0,
        keepsNext: Bool = false, isFilled: Bool = false, isCentred: Bool = false
    ) {
        let (width, whole) = (width, width - indent)
        let lines = Self.lines(Self.text(words, size: size, isBold: isBold, color: color), width: isFilled ? whole - 6 : whole)
        for (place, line) in lines.enumerated() {
            let height = Self.height(of: line, size)
            let isLast = place == lines.count - 1
            let x = isCentred ? (width - Self.width(line)) / 2 : indent
            blocks.append(Block(size: CGSize(width: width, height: height), gap: place == 0 ? gap : 0, keeps: isLast ? keepsNext : place == 0 || place == lines.count - 2) { context in
                if isFilled {
                    context.setFillColor(Paper.fill)
                    context.fill(CGRect(x: indent - 6, y: 0, width: whole + 6, height: height + 0.5))
                }
                Self.draw(line, x: x, height: height, in: context)
            })
        }
    }

    /// A picture keeps its caption. It is as large as fits, and never larger than two fifths of a page or so.
    private mutating func add(_ data: Data, caption: String) {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width > 0, image.height > 0 else { return }
        let height = image.height > image.width ? Paper.tallPicture : Paper.picture
        let scale = min(width / CGFloat(image.width), height / CGFloat(image.height))
        let size = CGSize(width: CGFloat(image.width) * scale, height: CGFloat(image.height) * scale)
        let x = (width - size.width) / 2
        blocks.append(Block(size: CGSize(width: width, height: size.height), gap: Paper.apart * 1.5, keeps: !caption.isEmpty) { context in
            context.interpolationQuality = .high
            context.draw(image, in: CGRect(x: x, y: 0, width: size.width, height: size.height))
        })
        if !caption.isEmpty { add(AttributedString(caption), size: Paper.small, color: Paper.quiet, gap: 4, isCentred: true) }
    }

    /// One block for each row. The columns share the width by the rule that tables in answers follow, and a table whose
    /// longest words do not fit side by side is drawn smaller.
    private mutating func add(_ table: SaidTable, gap: CGFloat, indent: CGFloat) {
        let between: CGFloat = 12, air: CGFloat = 4
        let rows = ([table.header] + table.rows).enumerated().map { place, cells in cells.map { Self.text($0, size: Paper.words, isBold: place == 0) } }
        let columns: [ColumnWords] = table.sides.indices.map { column in
            let cells = rows.map { $0[column] }
            let words = cells.flatMap { cell in
                cell.string.split(whereSeparator: \.isWhitespace).map { cell.attributedSubstring(from: NSRange($0.startIndex..<$0.endIndex, in: cell.string)) }
            }
            let (least, natural) = (words.map { Self.width($0) }.max() ?? 0, cells.map { Self.width($0) }.max() ?? 0)
            return ColumnWords(least: UInt32(least.rounded(.up)), natural: UInt32(max(least, natural).rounded(.up)))
        }
        let gaps = between * CGFloat(max(0, columns.count - 1)), whole = width - indent
        let widths = tableColumns(columns: columns, width: UInt32(max(0, whole - gaps))).map { CGFloat($0) }
        let wide = widths.reduce(gaps, +), scale = min(1, whole / max(wide, 1))
        for (place, row) in rows.enumerated() {
            let cells = zip(row, widths).map { Self.lines($0, width: $1 + 0.5) }
            let line = Paper.words * Paper.line
            // A line with a fraction in it is higher.
            let heights = cells.map { $0.map { max(line, Self.exactHeight(of: $0)) } }
            let height = max(line, heights.map { $0.reduce(0, +) }.max() ?? 0) + 2 * air
            let isLast = place == rows.count - 1
            blocks.append(Block(size: CGSize(width: width, height: height * scale), gap: place == 0 ? gap : 0, keeps: place == 0 && !isLast) { context in
                context.translateBy(x: indent, y: 0)
                context.scaleBy(x: scale, y: scale)
                if !isLast {
                    context.setFillColor(place == 0 ? Paper.quiet : Paper.rule)
                    context.fill(CGRect(x: 0, y: 0, width: wide, height: 0.5))
                }
                var left: CGFloat = 0
                for (column, lines) in cells.enumerated() {
                    var below = height - air
                    for (words, high) in zip(lines, heights[column]) {
                        below -= high
                        let free = widths[column] - Self.width(words)
                        let share: CGFloat = switch table.sides[column] {
                        case .leading: 0
                        case .center: 0.5
                        case .trailing: 1
                        }
                        context.saveGState()
                        context.translateBy(x: 0, y: below)
                        Self.draw(words, x: left + max(0, free) * share, height: high, in: context)
                        context.restoreGState()
                    }
                    left += widths[column] + between
                }
            })
        }
    }

    // MARK: - Drawing

    private func drawn(title: String) throws -> (Data, Int) {
        // Rounded up, so that what the core places never lies on its neighbour.
        let places = pagePlaces(blocks: blocks.map {
            PageBlock(height: UInt32($0.size.height.rounded(.up)), gap: UInt32($0.gap.rounded(.up)), keeps: $0.keeps)
        }, room: UInt32(room))
        let count = Int(places.last?.page ?? 0) + 1
        let data = NSMutableData()
        var frame = CGRect(origin: .zero, size: page)
        let about = [kCGPDFContextTitle: title, kCGPDFContextCreator: "Rev0"] as CFDictionary
        guard let consumer = CGDataConsumer(data: data), let context = CGContext(consumer: consumer, mediaBox: &frame, about) else { throw ReportError.noDrawing }
        var next = 0
        for number in 0..<count {
            context.beginPDFPage(nil)
            while next < blocks.count, Int(places[next].page) == number {
                let (block, place) = (blocks[next], places[next])
                context.saveGState()
                context.translateBy(x: Paper.margin, y: page.height - Paper.margin - CGFloat(place.top) - CGFloat(place.height))
                // What no page has room for is drawn smaller.
                let scale = min(1, CGFloat(place.height) / max(block.size.height, 1))
                context.scaleBy(x: scale, y: scale)
                block.draw(context)
                context.restoreGState()
                next += 1
            }
            let foot = Self.line(Self.text(AttributedString("Page \(number + 1) of \(count)"), size: Paper.small, color: Paper.quiet))
            context.saveGState()
            context.translateBy(x: Paper.margin, y: Paper.margin / 2)
            Self.draw(foot, x: width - Self.width(foot), height: Paper.small, in: context)
            let name = Self.lines(Self.text(AttributedString(title), size: Paper.small, color: Paper.quiet), width: width * 0.7)
            if let name = name.first { Self.draw(name, x: 0, height: Paper.small, in: context) }
            context.restoreGState()
            context.endPDFPage()
        }
        context.closePDF()
        return (data as Data, count)
    }

    /// In the middle of its height, from the left.
    private static func draw(_ line: CTLine, x: CGFloat, height: CGFloat, in context: CGContext) {
        var (ascent, descent) = (CGFloat(0), CGFloat(0))
        _ = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
        context.textMatrix = .identity
        context.textPosition = CGPoint(x: x, y: (height - ascent - descent) / 2 + descent)
        CTLineDraw(line, context)
        for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
            guard let room = (CTRunGetAttributes(run) as NSDictionary)[FormulaRoom.key.rawValue] as? FormulaRoom else { continue }
            context.saveGState()
            context.translateBy(x: x + CTLineGetOffsetForStringIndex(line, CTRunGetStringRange(run).location, nil), y: (height - ascent - descent) / 2 + descent)
            room.piece.draw(in: context, points: room.points, ink: room.ink)
            context.restoreGState()
        }
    }

    private static func height(of line: CTLine, _ size: CGFloat) -> CGFloat { max(size * Paper.line, exactHeight(of: line)).rounded(.up) }

    private static func exactHeight(of line: CTLine) -> CGFloat {
        var (ascent, descent) = (CGFloat(0), CGFloat(0))
        _ = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
        return ascent + descent
    }

    private static func line(_ text: NSAttributedString) -> CTLine { CTLineCreateWithAttributedString(text as CFAttributedString) }
    /// Without the spaces at its end.
    private static func width(_ line: CTLine) -> CGFloat { CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line)) }
    /// Of its longest line, unbroken.
    private static func width(_ text: NSAttributedString) -> CGFloat { lines(text, width: 100_000).map { width($0) }.max() ?? 0 }

    private static func lines(_ text: NSAttributedString, width: CGFloat) -> [CTLine] {
        let setter = CTTypesetterCreateWithAttributedString(text as CFAttributedString)
        var lines: [CTLine] = [], start = 0
        while start < text.length {
            let count = max(1, CTTypesetterSuggestLineBreak(setter, start, Double(width)))
            lines.append(CTTypesetterCreateLine(setter, CFRange(location: start, length: count)))
            start += count
        }
        return lines
    }

    private static func text(_ words: AttributedString, size: CGFloat, isBold: Bool = false, color: CGColor = Paper.ink) -> NSAttributedString {
        let text = NSMutableAttributedString()
        for run in words.runs {
            let intent = run.inlinePresentationIntent ?? []
            var traits: CTFontSymbolicTraits = []
            if isBold || intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
            if intent.contains(.emphasized) { traits.insert(.traitItalic) }
            let usual = CTFontCreateUIFontForLanguage(intent.contains(.code) ? .userFixedPitch : .system, size, nil) ?? CTFontCreateWithName("Helvetica" as CFString, size, nil)
            let font = traits.isEmpty ? usual : CTFontCreateCopyWithSymbolicTraits(usual, size, nil, traits, traits) ?? usual
            let ink = run.link == nil ? color : Paper.link
            if let mark = run[FormulaMark.Key.self], let drawing = Formulas.drawing(of: mark.formula) {
                for piece in drawing.pieces { text.append(FormulaRoom(piece: piece, points: size, ink: ink).words(font)) }
                continue
            }
            text.append(NSAttributedString(string: String(words[run.range].characters), attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): ink,
            ]))
        }
        return text
    }
}

/// Keeps the room of a formula free in a line of words.
private nonisolated final class FormulaRoom: NSObject {
    static let key = NSAttributedString.Key("rev0.formula.room")

    let piece: FormulaPiece
    let points: CGFloat
    let ink: CGColor

    init(piece: FormulaPiece, points: CGFloat, ink: CGColor) { (self.piece, self.points, self.ink) = (piece, points, ink) }

    /// One sign that is as large as the formula. A line may end after it.
    func words(_ font: CTFont) -> NSAttributedString {
        var calls = CTRunDelegateCallbacks(
            version: kCTRunDelegateVersion1,
            dealloc: { Unmanaged<FormulaRoom>.fromOpaque($0).release() },
            getAscent: { let room = Unmanaged<FormulaRoom>.fromOpaque($0).takeUnretainedValue(); return CGFloat(room.piece.ascent) * room.points },
            getDescent: { let room = Unmanaged<FormulaRoom>.fromOpaque($0).takeUnretainedValue(); return CGFloat(room.piece.descent) * room.points },
            getWidth: { let room = Unmanaged<FormulaRoom>.fromOpaque($0).takeUnretainedValue(); return CGFloat(room.piece.width) * room.points }
        )
        let kept = Unmanaged.passRetained(self)
        guard let delegate = CTRunDelegateCreate(&calls, kept.toOpaque()) else {
            kept.release()
            return NSAttributedString()
        }
        return NSAttributedString(string: "\u{FFFC}", attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTRunDelegateAttributeName as String): delegate,
            Self.key: self,
        ])
    }
}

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

    /// `SaidGroup` reads the words as it reads an answer. It keeps no pictures, so the core takes them out before.
    init(_ markdown: String) {
        let read = readReport(markdown: markdown)
        let found = read.pictures.map { Picture(file: $0.file, caption: $0.caption) }
        for group in SaidGroup.all(in: read.words) {
            if let heading = group.heading {
                if title == nil, parts.isEmpty { title = String(heading.characters) } else { parts.append(.heading(heading)) }
            }
            for line in group.lines {
                let said = line.words.map { String($0.characters) }
                if let place = said.flatMap({ reportPicture(line: $0) }).map({ Int($0) }), found.indices.contains(place) {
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
