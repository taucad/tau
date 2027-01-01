import RevZeroCore
import SwiftUI

/// The parts a model is put together from.
struct AssemblyPanel: View {
    let document: ModelDocument
    @State private var shown = PartRows.Shown()

    var body: some View {
        ScrollViewReader { reader in
            List { // NATIVE
                PartNews(document: document)
                ThingRows(document: document)
                WeightRow(document: document)
                NeededRow(document: document)
                ChecksRow(desk: document.checks)
                PartRows(document: document, shown: $shown)
                AddThingRow(document: document)
            }
                .plainRows(underBar: false)
                .finds(partsOf: document, shown: $shown, in: reader)
                .weighs(document)
        }
    }
}

/// The rows of a parts list, each part turning by itself as the models in the project list do. A tap shows it alone, and
/// another one the whole model again.
///
/// A part that the model has several times is one row with their number, and a tap shows all of them. Its copies are
/// listed below it when they are asked for, or when one is tapped in the model.
struct PartRows: View {
    @Environment(AppModel.self) private var app
    let document: ModelDocument
    @Binding var shown: Shown

    struct Shown {
        /// Rows whose copies are shown, by the first of them.
        var opened: Set<String> = []
        /// What was tapped here, which is in sight already.
        var touched: Set<String> = []
    }

    private struct Row: Identifiable {
        let id: String
        let title: String
        let place: String
        let names: [String]
        /// What it is made of and what it weighs, where that is known.
        let weight: String?
        /// What the first of them is drawn in.
        let pieces: [Instance]
        /// How it is made, and how it would be if the person had picked nothing.
        let way: PartWay?
        let usual: PartWay?
        /// What the project says of all of them alike.
        let picked: PartWay?
    }

    /// A line of the list. The list can only go to one that is out of sight by the identity it has in `ForEach`.
    private enum Line: Identifiable {
        case part(Row)
        case copy(String)

        var id: String {
            switch self {
            case .part(let row): row.id
            case .copy(let name): PartRows.place(of: name)
            }
        }
    }

    var body: some View {
        ForEach(lines) { line in
            switch line {
            case .part(let row): part(row)
            case .copy(let name): copy(name)
            }
        }
    }

    private var lines: [Line] {
        rows.flatMap { row in
            [.part(row)] + (row.names.count > 1 && shown.opened.contains(row.id) ? row.names.map(Line.copy) : [])
        }
    }

    private func part(_ row: Row) -> some View {
        let names = Set(row.names), isSelected = document.parts == names
        return HStack(spacing: Theme.gap) {
            if let scene = document.scene { TurningPart(name: row.id, pieces: row.pieces, scene: scene, selected: document.parts) }
            VStack(alignment: .leading, spacing: 1) {
                Text(row.title)
                if !row.place.isEmpty { Text(row.place).styled(.detail) }
                if let weight = row.weight { Text(weight).styled(.detail) }
                if isSelected { making(row) }
            }
            Spacer(minLength: 0)
            if row.names.count > 1 { count(row) }
            PartChecksButton(desk: document.checks, names: row.names)
        }
        .systemWords(on: .page)
        .contentShape(.rect)
        .onTapGesture { select(names) }
        .listRowBackground(isSelected ? Theme.accent.opacity(0.08) : Color.clear)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(row.names.count > 1 ? "\(row.title), \(row.names.count) of them" : row.title)
        .accessibilityValue([row.place, row.weight ?? "", isSelected ? row.way?.inWords ?? "" : "", checks(of: row) ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { select(names) }
        .accessibilityActions {
            if row.names.count > 1 { Button(shown.opened.contains(row.id) ? "Hide each" : "Show each") { toggle(row) } }
            if checks(of: row) != nil { Button("Show its checks") { document.checks.open(row.names) } }
            if isSelected {
                ForEach(PartWay.all, id: \.self) { way in Button("Set to \(way.inWords)") { make(row, by: way) } }
                Button("Set to as designed") { make(row, by: nil) }
            }
        }
    }

    private func checks(of row: Row) -> String? {
        document.checks.count(of: row.names).map { checksSaid(count: $0, isCurrent: document.checks.isCurrent).words }
    }

    /// How it is made, which the person can change here. A row has it while it is selected, so that the list stays short.
    private func making(_ row: Row) -> some View {
        WayMenu(way: row.way, usual: row.usual, picked: Binding(get: { row.picked }, set: { make(row, by: $0) }))
    }

    private func make(_ row: Row, by way: PartWay?) {
        guard way != row.picked || way == nil else { return }
        Task { if let problem = await app.make(row.names, by: way, in: document) { app.problem = problem } }
    }

    /// How many there are, which also opens them.
    private func count(_ row: Row) -> some View {
        Button { toggle(row) } label: {
            HStack(spacing: 6) {
                Text("× \(row.names.count)").styled(.count)
                Image(systemName: "chevron.right")
                    .mark(beside: .name)
                    .rotationEffect(.degrees(shown.opened.contains(row.id) ? 90 : 0))
            }
            .fixedSize()
            .frame(minWidth: Theme.target, minHeight: Theme.target, alignment: .trailing)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func copy(_ name: String) -> some View {
        let named = partPlace(name: name)
        let isSelected = document.parts == [name]
        return VStack(alignment: .leading, spacing: 1) {
            Text(named.title ?? document.about.name)
            if !named.place.isEmpty { Text(named.place).styled(.detail) }
        }
        .systemWords(on: .page)
        .padding(.leading, Theme.picture + Theme.gap)
        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
        .contentShape(.rect)
        .onTapGesture { select([name]) }
        .listRowBackground(isSelected ? Theme.accent.opacity(0.08) : Color.clear)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }

    /// The first copy has the name its row goes by.
    fileprivate static func place(of name: String) -> String { "copy \(name)" }

    private func select(_ names: Set<String>) {
        document.toggleAlone(names)
        shown.touched = document.parts
    }

    private func toggle(_ row: Row) {
        withAnimation(Theme.quick) { shown.opened.formSymmetricDifference([row.id]) }
    }

    private var rows: [Row] {
        guard let build = document.scene?.build else { return [] }
        let pieces = Dictionary(grouping: build.instances) { $0.name ?? "" }
        let weights = document.weighing?.named ?? [:]
        let ways = app.ways(in: document), unpicked = Ways(design: ways.design, picked: [:])
        return build.parts.compactMap { part in
            guard let first = part.names.first else { return nil }
            let title = part.names.count > 1 ? nameWords(name: part.title) : partPlace(name: first).title ?? document.about.name
            let drawn = pieces[first] ?? []
            // Copies that are not all made alike have no one way to name.
            func all(_ way: (Instance) -> PartWay?) -> PartWay? {
                let found = Set(part.names.flatMap { pieces[$0] ?? [] }.map(way))
                return found.count == 1 ? found.first ?? nil : nil
            }
            func way(_ ways: Ways) -> PartWay? { all { partWay(ways: ways, name: $0.name, within: $0.within, made: $0.made, material: $0.material) } }
            return Row(
                id: first, title: title, place: partPlaces(names: part.names), names: part.names,
                weight: document.weighing?.line(of: part.names, in: weights), pieces: drawn, way: way(ways), usual: way(unpicked), picked: all { partPick(ways: ways, name: $0.name, within: $0.within) }
            )
        }
    }
}

extension View {
    /// Goes to the part that was tapped in the model, and keeps one that was tapped in the list in sight, for a list with ``PartRows``.
    func finds(partsOf document: ModelDocument, shown: Binding<PartRows.Shown>, in reader: ScrollViewProxy) -> some View {
        task(id: document.parts) {
            guard let name = document.parts.first,
                  let row = document.scene?.build.parts.first(where: { $0.names.contains(name) }), let id = row.names.first
            else { return }
            let isOneOfSeveral = document.parts.count < row.names.count
            if document.parts == shown.wrappedValue.touched {
                // The way back to the whole model takes some of the list's room, and may do so over what was tapped.
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                return withAnimation(Theme.quick) { reader.scrollTo(isOneOfSeveral ? PartRows.place(of: name) : id) }
            }
            if isOneOfSeveral { withAnimation(Theme.quick) { _ = shown.wrappedValue.opened.insert(id) } }
            // The list has to know the new rows before it can go to one.
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            withAnimation(Theme.quick) { reader.scrollTo(isOneOfSeveral ? PartRows.place(of: name) : id, anchor: .center) }
        }
    }
}
