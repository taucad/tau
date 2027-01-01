import RevZeroCore
import SwiftUI

/// What there is to buy and to make for the model, from what and by whom: every kind of part once with its number. A tap on one
/// says who makes or sells it and what goes on the order.
struct NeededPage: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var list: BomList?
    /// Counts the lists that came.
    @State private var round = 0
    @State private var hasFailed = false
    @State private var tries = 0
    @State private var path: [NeededPlace]
    @State private var shared: ExportedFile?

    init(document: ModelDocument) {
        self.document = document
        #if DEBUG
        _path = State(initialValue: Demo.needed)
        #else
        _path = State(initialValue: [])
        #endif
    }

    private struct Asked: Equatable {
        let version: String
        let design: Design
        let tries: Int
    }

    var body: some View {
        NavigationStack(path: $path) {
            Filled(fill, or: vacancy, looking: "Counting the parts") { List { if let list { rows(list) } } } // NATIVE
                .page("To buy and make")
                .closes { dismiss() }
                .navigationDestination(for: NeededPlace.self) { place in
                    if let list { NeededPlacePage(document: document, list: list, round: round, place: place, path: $path) }
                }
        }
        .frame(minWidth: ThisDevice.isMac ? 460 : nil, minHeight: ThisDevice.isMac ? 540 : nil)
        .problemAlert()
        .sheet(item: $shared) { ShareSheet(file: $0.url) }
        .task(id: Asked(version: document.version, design: app.rule(of: document.about), tries: tries)) {
            let found = await document.bill(designedFor: app.rule(of: document.about))
            guard !Task.isCancelled else { return }
            hasFailed = found == nil
            if let found { (list, round) = (found, round + 1) }
        }
    }

    private var fill: PageFill {
        let count = list.map { $0.entries.count + $0.stock.count + $0.extras.count + $0.makers.count + $0.gaps.count + $0.unused.count + ($0.unread == nil ? 0 : 1) }
        return pageFill(rows: UInt32(clamping: count ?? 0), isLooking: list == nil && !hasFailed)
    }

    private var vacancy: Vacancy {
        list == nil ? Vacancy("The list could not be made", symbol: "exclamationmark.triangle", action: ("Try again", { (hasFailed, tries) = (false, tries + 1) }))
            : Vacancy("Nothing to list", symbol: "list.bullet", words: "There is no part in the model yet.")
    }

    // MARK: - The list

    @ViewBuilder private func rows(_ list: BomList) -> some View {
        if hasFailed {
            Section {
                Text("The list could not be made again, so this is the one from before.").styled(.words)
                Button("Try again") { (hasFailed, tries) = (false, tries + 1) }
            }
            .listRowBackground(Theme.card)
        }
        if let unread = list.unread { Section { self.unread(unread) } }
        let (wood, other) = (list.entries.filter { $0.line == .make && $0.way == .woodworking && $0.trouble == nil }, list.entries.filter { $0.line == .make && $0.way != .woodworking && $0.trouble == nil })
        parts("To buy", list.entries.filter { [.buy, .inside].contains($0.line) }, list)
        materials("Materials to buy", list.stock.filter { !$0.isTimber })
        materials("Timber to buy", list.stock.filter(\.isTimber), says: list.market.map { "In sizes sold in \($0). Each cut takes 3 mm. Buy a little more, because boards have knots and split ends." })
        parts("Cut list", wood, list)
        parts("To make", other, list)
        parts("Cannot be made as it is", list.entries.filter { $0.line == .make && $0.trouble != nil }, list)
        parts("Nobody has said how", list.entries.filter { $0.line == .unclear }, list, says: "Say how these are made, or that they are bought.")
        missing(list)
        nowhere(list)
        extras(list)
        Section {
            link(.makers) {
                Text("Machines and suppliers").styled(.name)
                Spacer(minLength: 0)
                if !list.makers.isEmpty { Text("\(list.makers.count)").styled(.count) }
            }
            Button { share(list) } label: { Label("Share as a table", systemImage: "square.and.arrow.up").styled(.choice).frame(minHeight: Theme.target) }
                .accessibilityHint("Makes a file that Numbers, Excel and other programs open")
                .listRowBackground(Theme.card)
        }
    }

    @ViewBuilder private func parts(_ title: String, _ entries: [BomEntry], _ list: BomList, says footer: String? = nil) -> some View {
        if !entries.isEmpty {
            Section {
                ForEach(entries, id: \.pieces) { entry in
                    link(.part(entry.pieces)) { row(entry.title(in: document), entry.lines, goes: entry.goes, trouble: entry.trouble ?? entry.placed.trouble(with: entry.to), count: entry.count) }
                }
            } header: { Text(title).footnote() } footer: { if let footer { Text(footer).footnote() } }
        }
    }

    @ViewBuilder private func materials(_ title: String, _ stock: [BomStock], says footer: String? = nil) -> some View {
        if !stock.isEmpty {
            Section {
                ForEach(stock, id: \.about) { one in
                    link(.material(one.about)) { row(one.title, one.lines, goes: one.placed.goes(to: one.to), trouble: one.placed.trouble(with: one.to), count: one.count) }
                }
            } header: { Text(title).footnote() } footer: { if let footer { Text(footer).footnote() } }
        }
    }

    private func extras(_ list: BomList) -> some View {
        Section {
            ForEach(list.extras, id: \.about) { one in
                link(.purchase(one.about)) { row(one.name, [one.unit, one.note].compactMap(\.self), goes: one.placed.goes(to: one.to), trouble: one.placed.trouble(with: one.to), count: one.count) }
            }
            if list.unread == nil, !document.isFixed {
                link(.newPurchase) { Label("Something else to buy", systemImage: "plus").styled(.choice).frame(minHeight: Theme.target) }
            }
        } header: { if !list.extras.isEmpty { Text("Also to buy").footnote() } } footer: { if list.extras.isEmpty { Text("Such as glue, paint or sandpaper, which no model shows.").footnote() } }
    }

    /// What is not built, and whatever could not be looked at.
    @ViewBuilder private func missing(_ list: BomList) -> some View {
        let broken = list.entries.filter { $0.line == .notBuilt }
        if !broken.isEmpty || !list.gaps.isEmpty {
            Section {
                ForEach(broken, id: \.pieces) { row($0.title(in: document), [], trouble: $0.trouble, count: $0.count).listRowBackground(Theme.card) }
                ForEach(list.gaps, id: \.self) { row($0.title.isEmpty ? document.about.name : $0.title, [], trouble: $0.why).listRowBackground(Theme.card) }
            } header: { Text("Not in this list").footnote() } footer: { Text("These do not build, so nobody can say what they need.").footnote() }
        }
    }

    /// What is said of a part that has another name now or is gone.
    @ViewBuilder private func nowhere(_ list: BomList) -> some View {
        if !list.unused.isEmpty {
            Section {
                ForEach(list.unused, id: \.about) { one in
                    HStack(alignment: .firstTextBaseline, spacing: Theme.gap) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(one.title.isEmpty ? document.about.name : one.title).styled(.name)
                            Text(one.said.map(\.inWords).joined(separator: ", ")).styled(.detail)
                        }
                        Spacer(minLength: 0)
                        if !document.isFixed { more(one, list) }
                    }
                    .listRowBackground(Theme.card)
                }
            } header: { Text("For parts that are gone").footnote() } footer: { Text("The model has no part of these names any more. Say which part it is now, or remove it.").footnote() }
        }
    }

    private func more(_ one: BomUnused, _ list: BomList) -> some View {
        MenuButton {
            if one.isOfParts {
                Section("It is now") {
                    ForEach(list.entries.filter { $0.package == nil }, id: \.pieces) { entry in
                        Button(entry.title(in: document)) { say(one.said.map { BomEdit(of: .pieces(names: entry.pieces), word: $0.word, value: $0.value) } + [BomEdit(of: .fact(about: one.about), word: nil, value: nil)]) }
                    }
                }
            }
            Button("Remove", systemImage: "trash", role: .destructive) { say([BomEdit(of: .fact(about: one.about), word: nil, value: nil)]) }
        } label: {
            Image(systemName: "ellipsis").mark(beside: .heading).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
        }
        .accessibilityLabel("What to do with it")
    }

    @ViewBuilder private func unread(_ why: BomUnread) -> some View {
        Label { Text(why == .newer ? "A newer version of Rev0 wrote who makes and sells these parts. Update the app to see it." : "What was said of these parts cannot be read, so it is not in this list.").styled(.words) } icon: {
            Image(systemName: "exclamationmark.triangle").warningSign(beside: .words)
        }
        .listRowBackground(Theme.card)
        if why == .broken, !document.isFixed {
            Button("Start it again") { Task { if let problem = await document.forgetFacts() { app.problem = problem } } }.listRowBackground(Theme.card)
        }
    }

    private func link(_ place: NeededPlace, @ViewBuilder label: () -> some View) -> some View {
        NavigationLink(value: place) { HStack(spacing: Theme.gap, content: label) }.listRowBackground(Theme.card)
    }

    private func row(_ title: String, _ lines: [String], goes: String? = nil, trouble: String? = nil, count: UInt32? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).styled(.name)
                ForEach(lines, id: \.self) { Text($0).styled(.detail) }
                if let goes, trouble == nil { Text(goes).styled(.detail) }
                if let trouble {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: "exclamationmark.triangle").warningSign(beside: .detail).accessibilityHidden(true)
                        Text(trouble).styled(.detail)
                    }
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            if let count { Text("× \(count)").styled(.count).accessibilityLabel("\(count) of them") }
        }
        .accessibilityElement(children: .combine)
    }

    private func say(_ edits: [BomEdit]) {
        Task { if let problem = await app.say(edits, in: document) { app.problem = problem } }
    }

    private func share(_ list: BomList) {
        Task {
            do { shared = try await ExportedFile.write(bomTable(list: list, project: document.about.name), name: "\(document.about.name) parts", kind: "csv") } catch { app.problem = message(for: error) }
        }
    }
}

// MARK: - In words

nonisolated extension BomEntry {
    /// A model of one part has no name but the project's.
    @MainActor func title(in document: ModelDocument) -> String { title.isEmpty ? document.about.name : title }

    /// What it is, as it goes on an order or to whoever makes it.
    var lines: [String] {
        let maker = [package?.maker, package?.mpn].compactMap(\.self).joined(separator: " ")
        // The designation has the standard in it where it is not the part's own.
        let standard = package.map { $0.designation ?? $0.standard.joined(separator: ", ") } ?? ""
        // What is to buy, and a cut list, say by themselves how a thing is got.
        let how = package != nil || line == .buy || line == .unclear || way == .woodworking ? nil : way?.inWords
        let made = [how, material.map { isAssumed ? "probably \($0)" : $0 }].compactMap(\.self).joined(separator: ", ")
        let packed = packs.flatMap { packs in pack.map { "\(packs) \(packs == 1 ? "pack" : "packs") of \($0)" } } ?? ""
        return [standard, maker, size ?? "", made.prefix(1).uppercased() + made.dropFirst(), packed, note ?? ""].filter { !$0.isEmpty }
    }

    var goes: String? { placed.goes(to: to) }
}

nonisolated extension BomStock {
    var lines: [String] {
        let left = missing == 0 ? nil : missing == pieces ? nil : "\(missing) of \(pieces) parts are not in this amount"
        return [amount, left, note].compactMap(\.self).filter { !$0.isEmpty }
    }
}

nonisolated extension BomPlaced {
    /// Where something goes, when that holds.
    func goes(to name: String?) -> String? {
        switch self {
        case .given: name.map { "To \($0)" }
        case .nobody: "To nobody"
        case .open, .missing, .unfit: nil
        }
    }

    func trouble(with name: String?) -> String? {
        switch self {
        case .missing: "“\(name ?? "")” is not among the machines and suppliers"
        case .unfit: "“\(name ?? "")” does not do this"
        case .given, .open, .nobody: nil
        }
    }
}

nonisolated extension BomUnused {
    /// What is said of a material or of a part from the library goes with that, and with nothing else.
    var isOfParts: Bool { about.hasPrefix("piece:") || about.hasPrefix("row:") }
}

nonisolated extension BomWord {
    var inWords: String {
        switch word {
        case "to": "to \(value)"
        case "way": partWayNamed(word: value)?.inWords ?? value
        case "sku": "order number \(value)"
        case "pack": "packs of \(value)"
        case "url": URL(string: value)?.host() ?? value
        default: value
        }
    }
}

nonisolated extension BomRefusal {
    /// For the person.
    var words: String {
        switch self {
        case .unread(why: .newer): "A newer version of Rev0 wrote this. Update the app to change it."
        case .unread(why: .broken): "What this project says of its parts cannot be read. Start it again in the list of what to buy and make."
        case .full: "This project has no room for more words about its parts. Take some away first."
        case .long: "That is too long."
        case .noPiece(_, isSure: true), .noSuch: "That is not in the list any more."
        case .noPiece: "Some of the model cannot be read now, so this part was not found. Put the model right first."
        case .taken(let name): name == PartFacts.nobody ? "That word means that a part goes to nobody. Take another name." : "There is one of that name already. Take another name."
        case .unclear(word: "url", _): "A link begins with https://."
        case .unclear(word: "pack", _), .unclear(word: "count", _): "That has to be a whole number, 1 or more."
        case .unclear: "That could not be done. Try again."
        }
    }
}

/// Opens that list, below what the model weighs.
struct NeededRow: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        if document.hasModel { row }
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
        .accessibilityHint("Lists every part with its number, what it is made from and who makes or sells it")
        .listRowBackground(Color.clear)
    }
}
