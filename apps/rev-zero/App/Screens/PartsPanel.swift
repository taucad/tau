import RevZeroCore
import SwiftUI

/// The whole model as a tree: every operation, and every value in it, changeable in place. If it has a part several times,
/// its parts are counted above that.
struct PartsPanel: View {
    let document: ModelDocument
    /// Rows whose children are hidden, and rows whose values are shown, by position in the outline.
    @State private var folded: Set<Int> = []
    @State private var opened: Int?
    @State private var shown = PartRows.Shown()
    @State private var hidesParts = false
    @ScaledMetric private var symbolWidth = 24.0

    var body: some View {
        let shows = rows
        ScrollViewReader { reader in
            Filled(shows.fill, or: Vacancy("No parts yet", symbol: "square.stack.3d.up", words: "Say what you want to make.")) {
                List { // NATIVE
                    if shows.news { PartNews(document: document) }
                    ThingRows(document: document)
                    if shows.weight {
                        WeightRow(document: document)
                        NeededRow(document: document)
                        ChecksRow(desk: document.checks)
                    }
                    if hasCopies {
                        Section {
                            if !hidesParts { PartRows(document: document, shown: $shown) }
                        } header: { partsHeader }
                    }
                    // A heading over nothing would be as empty as a page.
                    if shows.steps, hasCopies || document.items.count > 1 {
                        Section { steps } header: { Text("Steps").systemWords(on: .page, as: .detail) }
                    } else {
                        steps
                    }
                    if shows.saysOnePiece {
                        Text("It is in one piece. Change it with its parameters, or say what should be different.").styled(.detail).frame(minHeight: Theme.target)
                    }
                    AddThingRow(document: document)
                }
                .plainRows(underBar: false)
            }
            .finds(partsOf: document, shown: $shown, in: reader)
            .weighs(document)
            .onChange(of: document.selection, initial: true) {
                guard let index = selected, index != opened else { return }
                withAnimation(Theme.quick) {
                    reveal(index)
                    // The list goes to the part instead, where it has a row for that.
                    if document.parts.isEmpty || !hasCopies || hidesParts { reader.scrollTo(index, anchor: .center) }
                }
            }
        }
    }

    /// Which rows there are is decided in one place, so that the page is only called empty when it has none.
    private var rows: PartsRows {
        let state = document.partsState
        return partsRows(facts: PartsFacts(
            hasNews: !state.troubles.isEmpty || !state.offers.isEmpty || document.updatedPart != nil,
            things: UInt32(clamping: document.items.count), isEmpty: document.isEmpty, hasModel: document.hasModel, listsParts: hasCopies,
            steps: UInt32(clamping: document.outline.count), canHaveSteps: document.about.hasOutline
        ))
    }

    private var hasCopies: Bool { document.scene?.build.parts.contains { $0.names.count > 1 } == true }

    private var steps: some View {
        ForEach(visible, id: \.self) { index in
            // The tree is rebuilt under a finger that is dragging a value; positions stay put.
            if document.outline.indices.contains(index) { row(index, document.outline[index]) }
        }
    }

    /// Many parts would put the steps out of reach, so they can be hidden.
    private var partsHeader: some View {
        Button { withAnimation(Theme.quick) { hidesParts.toggle() } } label: {
            HStack {
                Text("Parts").systemWords(on: .page, as: .detail)
                Spacer()
                Image(systemName: "chevron.right").mark(beside: .name).rotationEffect(.degrees(hidesParts ? 0 : 90))
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(hidesParts ? "Show parts" : "Hide parts")
    }

    @ViewBuilder private func row(_ index: Int, _ node: OutlineNode) -> some View {
        let title = operationTitle(name: node.name)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: Theme.gap) {
                Image(systemName: node.symbol).styled(.words, node.kind == .control ? .back : .usual).frame(width: symbolWidth)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                    if opened != index, let digest = digest(of: node) {
                        Text(digest).monospacedDigit().styled(.detail).lineLimit(1)
                    }
                }
                Spacer()
                if hasChildren(index) {
                    Button(folded.contains(index) ? "Show inside" : "Hide inside", systemImage: "chevron.right") {
                        withAnimation(Theme.quick) { folded.formSymmetricDifference([index]) }
                    }
                    .labelStyle(.iconOnly).buttonStyle(.plain)
                    .mark(beside: .name)
                    .rotationEffect(.degrees(folded.contains(index) ? 0 : 90))
                    .frame(width: Theme.target, height: Theme.target)
                    .contentShape(.rect)
                    // A finger has all of it, and the row keeps its height.
                    .padding(.vertical, -6)
                }
            }
            .contentShape(.rect)
            .onTapGesture { withAnimation(Theme.quick) { tap(index, node) } }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(title)
            .accessibilityValue(digest(of: node) ?? "")
            .accessibilityAddTraits(opened == index ? [.isButton, .isSelected] : .isButton)
            .accessibilityAction { tap(index, node) }
            .accessibilityActions {
                if hasChildren(index) {
                    Button(folded.contains(index) ? "Show inside" : "Hide inside") { folded.formSymmetricDifference([index]) }
                }
            }
            if opened == index {
                ForEach(node.arguments.indices, id: \.self) { value(node: index, argument: $0, node.arguments[$0]) }
                    .padding(.leading, symbolWidth + Theme.gap)
            }
        }
        .systemWords(on: .page)
        .padding(.leading, CGFloat(min(node.depth, 8)) * 14)
        .listRowBackground(opened == index ? Theme.accent.opacity(0.08) : Color.clear)
        .id(index)
    }

    @ViewBuilder private func value(node: Int, argument: Int, _ shown: OutlineArgument) -> some View {
        let title = argumentTitle(name: shown.name)
        if shown.editable {
            ValueControl(
                title: title, control: Self.control(for: shown.text), literal: shown.text, original: shown.text,
                set: { literal in
                    // Look the value up again: the text before it may have grown since this row was drawn.
                    guard document.outline.indices.contains(node), document.outline[node].arguments.indices.contains(argument) else { return }
                    try? document.set(document.outline[node].arguments[argument], to: literal, gesture: "tree \(node) \(argument)")
                },
                end: document.endGesture
            )
        } else if let parameter = document.parameters.first(where: { $0.name == shown.text }) {
            // The value is one of the sliders, so it is that slider.
            ParameterRow(document: document, parameter: parameter)
        } else {
            LabeledContent(title, value: "Follows other sizes").styled(.words, .back)
        }
    }

    private static func control(for literal: String) -> ParameterControl {
        if literal == "true" || literal == "false" { return .toggle }
        if literal.hasPrefix("\"") { return .text(maxLength: nil) }
        if let vector = literalNumbers(literal: literal) { return .vector(length: UInt32(vector.count)) }
        return .number
    }

    // MARK: - Tree

    /// Rows not inside a folded one. The outline is flat, with depths.
    private var visible: [Int] {
        var rows: [Int] = []
        var hiddenBelow: UInt32?
        for (index, node) in document.outline.enumerated() {
            if let depth = hiddenBelow, node.depth > depth { continue }
            hiddenBelow = folded.contains(index) ? node.depth : nil
            rows.append(index)
        }
        return rows
    }

    private func hasChildren(_ index: Int) -> Bool {
        let next = index + 1
        return next < document.outline.count && document.outline[next].depth > document.outline[index].depth
    }

    /// The innermost row that holds the selection.
    private var selected: Int? {
        guard let selection = document.selection else { return nil }
        return document.outline.indices.last { index in
            let node = document.outline[index]
            return node.start <= selection.lowerBound && selection.upperBound <= node.end
        }
    }

    private func reveal(_ index: Int) {
        var depth = document.outline[index].depth
        for above in stride(from: index - 1, through: 0, by: -1) where document.outline[above].depth < depth {
            folded.remove(above)
            depth = document.outline[above].depth
        }
        opened = index
    }

    private func tap(_ index: Int, _ node: OutlineNode) {
        // A step can be anywhere in the model.
        document.showWhole()
        document.parts = []
        if opened == index {
            opened = nil
            document.selection = nil
        } else {
            opened = index
            document.selection = node.start..<max(node.end, node.start)
        }
    }

    /// Plain values only; a formula says nothing to someone who does not read code.
    private func digest(of node: OutlineNode) -> String? {
        let values = node.arguments.compactMap { argument -> String? in
            let text = argument.editable ? argument.text : document.parameters.first { $0.name == argument.text }.map(document.literal(of:))
            guard let text, !argument.name.hasPrefix("$"), text != "true", text != "false" else { return nil }
            if let vector = literalNumbers(literal: text) { return vector.map(writtenNumber).joined(separator: " × ") }
            if let number = literalNumber(literal: text) { return "\(argumentTitle(name: argument.name)) \(writtenNumber(number: number))" }
            return literalText(literal: text)
        }
        return values.isEmpty ? nil : values.joined(separator: ", ")
    }
}

private extension OutlineNode {
    /// The system's symbol for what this step does.
    var symbol: String {
        switch name {
        case "cube": "cube"
        case "sphere": "circle.fill"
        case "cylinder": "cylinder"
        case "polyhedron": "diamond"
        case "square": "rectangle"
        case "circle": "circle"
        case "polygon": "pentagon"
        case "text": "textformat"
        case "union": "square.on.square"
        case "difference": "square.on.square.dashed"
        case "intersection": "square.on.square.intersection.dashed"
        case "translate": "arrow.up.and.down.and.arrow.left.and.right"
        case "rotate": "rotate.3d"
        case "scale", "resize": "arrow.up.left.and.arrow.down.right"
        case "mirror": "arrow.left.and.right.righttriangle.left.righttriangle.right"
        case "color": "paintpalette"
        case "linear_extrude": "square.stack.3d.up"
        case "rotate_extrude": "arrow.triangle.2.circlepath"
        case "hull": "seal"
        case "minkowski", "offset": "app"
        case "for", "intersection_for": "repeat"
        case "if", "else": "arrow.triangle.branch"
        default: kind == .definition ? "puzzlepiece" : "shippingbox"
        }
    }
}
