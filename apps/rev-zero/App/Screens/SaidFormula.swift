import CoreGraphics
import RevZeroCore
import SwiftUI
import Synchronization

/// A formula in a line of its own, as large as the words around it. One that is wider than its bubble is moved with a finger.
struct FormulaLine: View {
    let formula: Formula
    /// For who hears it.
    let spoken: String
    @Environment(\.textPoints) private var points

    var body: some View {
        // NATIVE: the first that fits.
        ViewThatFits(in: .horizontal) {
            drawing
            ScrollView(.horizontal) { drawing }
                .contentMargins(.horizontal, Theme.talk.bubbleSide, for: .scrollContent)
                // To the edge of the bubble, so that it is seen to go on.
                .padding(.horizontal, -Theme.talk.bubbleSide)
                .scrollIndicatorsFlash(onAppear: true)
        }
        .padding(.vertical, Theme.talk.within / 2)
        .accessibilityElement()
        .accessibilityLabel(spoken)
    }

    // CUSTOM: the system sets no formulas.
    private var drawing: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            ForEach(Array((Formulas.drawing(of: formula)?.pieces ?? []).enumerated()), id: \.offset) { _, piece in
                Canvas { context, _ in
                    context.translateBy(x: 0, y: CGFloat(piece.ascent) * points)
                    for shape in piece.shapes {
                        let ink: GraphicsContext.Shading = shape.ink.map { .color(Color(cgColor: $0)) } ?? .foreground
                        let path = Path(shape.path(points))
                        if let pen = shape.pen { context.stroke(path, with: ink, lineWidth: CGFloat(pen) * points) } else { context.fill(path, with: ink) }
                    }
                }
                .frame(width: CGFloat(piece.width) * points, height: CGFloat(piece.ascent + piece.descent) * points)
                .alignmentGuide(.firstTextBaseline) { _ in CGFloat(piece.ascent) * points }
            }
        }
    }
}

/// Marks the words that stand for a formula. A place beside it keeps two that are alike apart.
nonisolated struct FormulaMark: Hashable, Sendable {
    enum Key: AttributedStringKey {
        typealias Value = FormulaMark
        static let name = "rev0.formula"
    }

    let formula: Formula
    let place: Int
}

nonisolated extension AttributedString {
    var hasFormula: Bool { runs.contains { $0[FormulaMark.Key.self] != nil } }

    /// What a person or a tool wrote: no Markdown, but formulas.
    static func written(_ words: String) -> AttributedString { mayHaveFormula(words) ? AttributedString(saidLine(words: words, isPlain: true)) : AttributedString(words) }

    /// An answer in one paragraph, if there is a formula in it.
    static func line(of answer: String) -> AttributedString? {
        guard mayHaveFormula(answer) else { return nil }
        let line = AttributedString(saidLine(words: answer, isPlain: false))
        return line.hasFormula ? line : nil
    }

    /// Without one of these signs there is none, and nothing has to be read.
    private static func mayHaveFormula(_ words: String) -> Bool { words.contains { $0 == "$" || $0 == "\\" } }
}

extension Formulas {
    /// Words with each formula in them as a picture that stands on their line. A line may end between two pieces of a formula,
    /// and not between it and the comma after it.
    static func text(_ words: AttributedString, points: CGFloat, scale: CGFloat, isDark: Bool) -> Text {
        words.runs[FormulaMark.Key.self].reduce(Text(verbatim: "")) { text, run in
            let (mark, place) = run
            guard let mark, let drawing = Self.drawing(of: mark.formula) else { return Text("\(text)\(Text(AttributedString(words[place])))") }
            let characters = words.characters
            let isTiedBefore = place.lowerBound > characters.startIndex && !characters[characters.index(before: place.lowerBound)].isWhitespace
            let isTiedAfter = place.upperBound < characters.endIndex && !characters[place.upperBound].isWhitespace
            let whole = drawing.pieces.indices.reduce(Text(verbatim: "")) { whole, number in
                Text("\(whole)\(picture(of: mark.formula, number, drawing.pieces[number], points: points, scale: scale, isDark: isDark))")
            }
            return Text("\(text)\(isTiedBefore ? "\u{2060}" : "")\(whole)\(isTiedAfter ? "\u{2060}" : "")")
        }
    }

    /// Each piece in a line of its own, which are as wide as the words must be at least.
    static func pieces(_ words: AttributedString, points: CGFloat, scale: CGFloat) -> [CGFloat] {
        words.runs.compactMap { $0[FormulaMark.Key.self] }.flatMap { mark in
            (drawing(of: mark.formula)?.pieces ?? []).map { size(of: $0, points: fitted(mark.formula, points), scale: scale).width }
        }
    }

    /// As large as the words, unless a piece of it would then be wider than a bubble on the narrowest phone.
    private static func fitted(_ formula: Formula, _ points: CGFloat) -> CGFloat {
        let widest = CGFloat(drawing(of: formula)?.pieces.map(\.width).max() ?? 0)
        return widest * points > room ? room / widest : points
    }

    private static let room: CGFloat = 270

    private struct PictureKey: Hashable {
        let formula: Formula
        let piece: Int
        let points: CGFloat
        let scale: CGFloat
        let isDark: Bool
    }

    private static var pictures: [PictureKey: CGImage] = [:]
    private static var bytes = 0

    private static func picture(of formula: Formula, _ number: Int, _ piece: FormulaPiece, points: CGFloat, scale: CGFloat, isDark: Bool) -> Text {
        let points = fitted(formula, points)
        // Ink takes the colour of the words by itself. Only a formula with colours of its own is drawn for light or dark.
        let isColoured = piece.shapes.contains { $0.color != nil }
        let key = PictureKey(formula: formula, piece: number, points: points, scale: scale, isDark: isDark && isColoured)
        guard let image = pictures[key] ?? drawn(piece, points: points, scale: scale, ink: CGColor(gray: key.isDark ? 1 : 0, alpha: 1)) else { return Text(verbatim: "") }
        if pictures[key] == nil {
            if bytes > 2_000_000 { releaseMemory() }
            pictures[key] = image
            bytes += image.bytesPerRow * image.height
        }
        let label = Text(number == 0 ? formulaSpoken(formula: formula) : "")
        let picture = Image(image, scale: scale, label: label).renderingMode(isColoured ? .original : .template)
        return Text(picture).baselineOffset(-size(of: piece, points: points, scale: scale).below)
    }

    static func releaseMemory() { (pictures, bytes) = ([:], 0) }

    /// In whole pixels, with the line that the words stand on between two of them, so that it is sharp.
    private static func size(of piece: FormulaPiece, points: CGFloat, scale: CGFloat) -> (width: CGFloat, above: CGFloat, below: CGFloat) {
        func whole(_ length: Float) -> CGFloat { (CGFloat(length) * points * scale).rounded(.up) / scale }
        return (max(whole(piece.width), 1 / scale), whole(piece.ascent) + 1 / scale, whole(piece.descent) + 1 / scale)
    }

    private static func drawn(_ piece: FormulaPiece, points: CGFloat, scale: CGFloat, ink: CGColor) -> CGImage? {
        let size = Self.size(of: piece, points: points, scale: scale)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB), let context = CGContext(
            data: nil, width: Int((size.width * scale).rounded()), height: Int(((size.above + size.below) * scale).rounded()),
            bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        context.scaleBy(x: scale, y: scale)
        context.translateBy(x: 0, y: size.below)
        piece.draw(in: context, points: points, ink: ink)
        return context.makeImage()
    }
}

/// How each formula is set, asked for once, because a view asks again each time it is laid out.
enum Formulas {
    nonisolated static func drawing(of formula: Formula) -> FormulaDrawing? {
        if let known = drawings.withLock({ $0[formula] }) { return known }
        let drawing = formulaDrawing(formula: formula)
        drawings.withLock {
            // About ten kilobytes each.
            if $0.count >= 64 { $0.removeAll() }
            $0[formula] = drawing
        }
        return drawing
    }

    private nonisolated static let drawings = Mutex<[Formula: FormulaDrawing]>([:])
}

nonisolated extension FormulaPiece {
    /// From where its line begins, with `y` growing upward.
    func draw(in context: CGContext, points: CGFloat, ink: CGColor) {
        context.saveGState()
        context.scaleBy(x: 1, y: -1)
        for shape in shapes {
            context.addPath(shape.path(points))
            if let pen = shape.pen {
                context.setLineWidth(CGFloat(pen) * points)
                context.setStrokeColor(shape.ink ?? ink)
                context.strokePath()
            } else {
                context.setFillColor(shape.ink ?? ink)
                context.fillPath()
            }
        }
        context.restoreGState()
    }
}

nonisolated extension FormulaShape {
    /// The colour that the formula itself gives it.
    var ink: CGColor? {
        guard let color, color.count == 4 else { return nil }
        return CGColor(srgbRed: CGFloat(color[0]), green: CGFloat(color[1]), blue: CGFloat(color[2]), alpha: CGFloat(color[3]))
    }

    func path(_ points: CGFloat) -> CGPath {
        func at(_ x: Float, _ y: Float) -> CGPoint { CGPoint(x: CGFloat(x) * points, y: CGFloat(y) * points) }
        let path = CGMutablePath()
        for step in steps {
            switch step {
            case .move(let x, let y): path.move(to: at(x, y))
            case .line(let x, let y): path.addLine(to: at(x, y))
            case .quad(let cx, let cy, let x, let y): path.addQuadCurve(to: at(x, y), control: at(cx, cy))
            case .cubic(let ax, let ay, let bx, let by, let x, let y): path.addCurve(to: at(x, y), control1: at(ax, ay), control2: at(bx, by))
            case .close: path.closeSubpath()
            }
        }
        return path
    }
}
