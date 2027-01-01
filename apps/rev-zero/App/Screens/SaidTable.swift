import RevZeroCore
import SwiftUI

/// A table in an answer. Its columns share the width of the bubble by a rule of the core (`core/src/protocol/table.rs`),
/// and when not even its longest words fit side by side, a finger moves it.
// CUSTOM: the system's `Table` is a list of its own that scrolls, and `Grid` breaks numbers as readily as sentences.
struct SaidTableView: View {
    let table: SaidTable
    /// It goes on at the right.
    @State private var hasMore = false
    @Environment(\.textPoints) private var points
    @Environment(\.displayScale) private var scale

    var body: some View {
        // The first that fits: what the columns ask for at least is the ideal width of the first.
        ViewThatFits(in: .horizontal) {
            grid(isMoved: false)
            ScrollView(.horizontal) { grid(isMoved: true).padding(.bottom, Theme.talk.within) }
                // To the edge of the bubble, so that it is seen to go on.
                .contentMargins(.horizontal, Theme.talk.bubbleSide, for: .scrollContent)
                .onScrollGeometryChange(for: Bool.self) { $0.visibleRect.maxX < $0.contentSize.width - 1 } action: { hasMore = $1 }
                // When the edge falls between two columns, only this shade says that there is another.
                .overlay(alignment: .trailing) {
                    LinearGradient(colors: [.clear, Theme.line], startPoint: .leading, endPoint: .trailing)
                        .frame(width: Theme.talk.listWords)
                        .opacity(hasMore ? 1 : 0)
                        .allowsHitTesting(false)
                }
                .padding(.horizontal, -Theme.talk.bubbleSide)
                .scrollIndicatorsFlash(onAppear: true)
        }
        // Its lines set it apart from the words around it.
        .padding(.vertical, Theme.talk.within / 2)
        .surface(.rows)
    }

    private func grid(isMoved: Bool) -> some View {
        TableLayout(sides: table.sides, rows: table.rows.count + 1, isMoved: isMoved) {
            ForEach(table.sides.indices, id: \.self) { column in
                // Every word of the column in a line of its own, which is as wide as the longest.
                Text(words(of: column)).styled(.heading).fixedSize()
                    .frame(minWidth: formulas(in: column), alignment: .leading)
                    .hidden().accessibilityHidden(true).isNoLine()
            }
            ForEach(0...table.rows.count, id: \.self) { row in
                Color.clear
                    .overlay(alignment: .bottom) { if row < table.rows.count { Theme.line.frame(height: 1) } }
                    .accessibilityElement()
                    .accessibilityLabel(row == 0 ? table.spokenHeader : table.spokenRows[row - 1])
                    .accessibilityAddTraits(row == 0 ? .isHeader : [])
                    // Then its cells are heard one by one, because something in them can be opened.
                    .accessibilityHidden(hasLinks(row))
            }
            ForEach(0..<(table.rows.count + 1) * table.sides.count, id: \.self) { place in
                let (row, column) = place.quotientAndRemainder(dividingBy: table.sides.count)
                SaidLine(words: cells(row)[column])
                    .styled(row == 0 ? .heading : .words)
                    .multilineTextAlignment(table.sides[column].text)
                    .accessibilityHidden(!hasLinks(row))
            }
        }
    }

    private func cells(_ row: Int) -> [AttributedString] { row == 0 ? table.header : table.rows[row - 1] }
    private func hasLinks(_ row: Int) -> Bool { cells(row).contains { $0.runs.contains { $0.link != nil } } }

    /// The widest piece of a formula.
    private func formulas(in column: Int) -> CGFloat {
        (0...table.rows.count).flatMap { Formulas.pieces(cells($0)[column], points: points, scale: scale) }.max() ?? 0
    }

    private func words(of column: Int) -> String {
        (0...table.rows.count).flatMap { row -> [String] in
            var cell = cells(row)[column]
            // A formula is measured as it is drawn.
            for place in cell.runs[FormulaMark.Key.self].filter({ $0.0 != nil }).map(\.1).reversed() { cell.replaceSubrange(place, with: AttributedString(" ")) }
            // The label of a session has room at both ends, which does not break.
            let said = cell.runs[\.link].map { link, place in
                let words = String(cell[place].characters)
                return link?.session == nil ? words : SessionName.start + words + SessionName.end
            }
            return said.joined().split { $0 == " " || $0.isNewline }.map(String.init)
        }
        .joined(separator: "\n")
    }
}

private nonisolated extension SaidSide {
    var text: TextAlignment {
        switch self {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    var share: CGFloat {
        switch self {
        case .leading: 0
        case .center: 0.5
        case .trailing: 1
        }
    }
}

/// Places the longest words of every column, which are only measured, then what lies behind every row, then the cells.
private nonisolated struct TableLayout: Layout {
    let sides: [SaidSide]
    let rows: Int
    let isMoved: Bool

    private var gap: CGFloat { Theme.talk.margin }
    private var gaps: CGFloat { gap * CGFloat(sides.count - 1) }
    /// Above and below the words of a row. The first and the last have the room of the bubble instead.
    private var air: CGFloat { Theme.talk.within }

    func makeCache(subviews: Subviews) -> [ColumnWords] {
        sides.indices.map { column in
            let least = subviews[column].sizeThatFits(.unspecified).width
            let natural = (0..<rows).map { cell($0, column, subviews).sizeThatFits(.unspecified).width }.max() ?? 0
            return ColumnWords(least: UInt32(least.rounded(.up)), natural: UInt32(max(least, natural).rounded(.up)))
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout [ColumnWords]) -> CGSize {
        let widths = widths(in: proposal.width, cache)
        let heights = heights(widths, subviews)
        return CGSize(width: widths.reduce(gaps, +), height: heights.reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout [ColumnWords]) {
        let widths = widths(in: bounds.width, cache)
        var top = bounds.minY
        for (row, height) in heights(widths, subviews).enumerated() {
            let line = above(row, widths, subviews)
            subviews[sides.count + row].place(at: CGPoint(x: bounds.minX, y: top), proposal: ProposedViewSize(width: bounds.width, height: height))
            var left = bounds.minX
            for (column, width) in widths.enumerated() {
                let share = sides[column].share
                let drop = line - size(row, column, width, subviews)[.firstTextBaseline]
                cell(row, column, subviews).place(
                    at: CGPoint(x: left + width * share, y: top + (row == 0 ? 0 : air) + drop), anchor: UnitPoint(x: share, y: 0),
                    proposal: ProposedViewSize(width: width, height: nil)
                )
                left += width + gap
            }
            top += height
        }
        for column in sides.indices { subviews[column].place(at: bounds.origin, proposal: .unspecified) }
    }

    private func cell(_ row: Int, _ column: Int, _ subviews: Subviews) -> LayoutSubview { subviews[sides.count + rows + row * sides.count + column] }

    /// Without a width to fit into, it is as narrow as its words allow. The hundredth is for sums that come back a hair
    /// smaller than they were.
    private func widths(in width: CGFloat?, _ columns: [ColumnWords]) -> [CGFloat] {
        let least = tableLeast(columns: columns)
        let room = isMoved ? 0 : max(least, UInt32(min(max((width ?? 0) - gaps + 0.01, 0), 10_000)))
        return tableColumns(columns: columns, width: room).map { CGFloat($0) }
    }

    private func size(_ row: Int, _ column: Int, _ width: CGFloat, _ subviews: Subviews) -> ViewDimensions {
        cell(row, column, subviews).dimensions(in: ProposedViewSize(width: width, height: nil))
    }

    /// How far the first line of a row lies below its top. All its cells stand on it, also beside a fraction.
    private func above(_ row: Int, _ widths: [CGFloat], _ subviews: Subviews) -> CGFloat {
        widths.enumerated().map { size(row, $0, $1, subviews)[.firstTextBaseline] }.max() ?? 0
    }

    private func heights(_ widths: [CGFloat], _ subviews: Subviews) -> [CGFloat] {
        (0..<rows).map { row in
            let line = above(row, widths, subviews)
            let words = widths.enumerated().map { column, width in
                let size = size(row, column, width, subviews)
                return line - size[.firstTextBaseline] + size.height
            }.max() ?? 0
            return words + (row == 0 ? 0 : air) + (row == rows - 1 ? 0 : air)
        }
    }
}
