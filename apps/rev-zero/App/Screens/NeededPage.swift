import RevZeroCore
import SwiftUI

/// What there is to buy and to make for the model: every part once with its number, as it is written on an order, and where it
/// comes from.
struct NeededPage: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var needed: NeededParts?

    var body: some View {
        NavigationStack {
            Filled(fill, or: Vacancy("Nothing to list", symbol: "list.bullet", words: "There is no part in the model yet."), looking: "Counting the parts") {
                List { // NATIVE
                    if let needed {
                        section("To buy", needed.parts.filter { $0.made == .bought })
                        section("To make", needed.parts.filter { $0.made != .bought })
                        if !needed.leftOut.isEmpty {
                            Section {
                                Label { Text("\(needed.leftOut.formatted(.list(type: .and))) \(needed.leftOut.count == 1 ? "is" : "are") not built, and so not in this list.").styled(.detail) } icon: {
                                    Image(systemName: "exclamationmark.triangle").warningSign(beside: .detail)
                                }
                                .listRowBackground(Color.clear)
                            }
                        }
                    }
                }
            }
            .page("To buy and make")
            .closes { dismiss() }
        }
        .frame(minWidth: ThisDevice.isMac ? 460 : nil, minHeight: ThisDevice.isMac ? 540 : nil)
        .task(id: document.version) { needed = await document.needed(for: app.ways(in: document.about)) }
    }

    private var fill: PageFill { pageFill(rows: UInt32(clamping: (needed?.parts.count ?? 0) + (needed?.leftOut.count ?? 0)), isLooking: needed == nil) }

    @ViewBuilder private func section(_ title: String, _ parts: [NeededPart]) -> some View {
        if !parts.isEmpty {
            Section { ForEach(parts.indices, id: \.self) { row(parts[$0]) } } header: { Text(title).systemWords(on: .page, as: .detail) }
        }
    }

    private func row(_ part: NeededPart) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title(of: part)).styled(.name)
                ForEach(lines(of: part), id: \.self) { Text($0).styled(.detail) }
                ForEach(part.package?.shops ?? [], id: \.self) { shop in
                    if let link = shop.link.flatMap(URL.init(string:)) {
                        Link(shop.name, destination: link).styled(.detail).frame(minHeight: Theme.target)
                    } else {
                        Text(shop.name).styled(.detail)
                    }
                }
            }
            Spacer(minLength: 0)
            Text("× \(part.count)").styled(.count).accessibilityLabel("\(part.count) of them")
        }
        .textSelection(.enabled)
        .listRowBackground(Theme.card)
    }

    /// As the list of parts writes it. A model of one part has no name but the project's.
    private func title(of part: NeededPart) -> String {
        guard part.package == nil, let first = part.names.first else { return part.title }
        return part.names.count > 1 ? nameWords(name: part.title) : partPlace(name: first).title ?? document.about.name
    }

    private func lines(of part: NeededPart) -> [String] {
        guard let package = part.package else { return [part.made.map(\.inWords)].compactMap(\.self) }
        let maker = [package.maker, package.mpn].compactMap(\.self).joined(separator: " ")
        // The designation has the standard in it where it is not the part's own.
        let standard = package.designation == nil ? package.standard.joined(separator: ", ") : ""
        let drawn = [package.author.map { "Drawn by \($0)" }, package.licence].compactMap(\.self).joined(separator: ", ")
        return [package.designation ?? "", standard, maker, drawn].filter { !$0.isEmpty }
    }
}

/// Opens that list, below what the model weighs.
struct NeededRow: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        // One part by itself is no list.
        if document.items.count > 1 || document.scene.map({ $0.build.parts.count > 1 }) == true { row }
    }

    private var row: some View {
        Button { app.showsNeeded = true } label: {
            HStack(spacing: Theme.gap) {
                Text("To buy and make").styled(.name)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").mark(beside: .name)
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Lists every part with its number and where it is from")
        .listRowBackground(Color.clear)
    }
}
