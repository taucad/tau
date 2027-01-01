import RevZeroCore
import SwiftUI

/// A page behind the list of what to buy and to make.
nonisolated enum NeededPlace: Hashable {
    /// The parts of one line, as they were when it was opened. What is said there is said of these and of no others.
    case part([String])
    case material(String)
    case purchase(String), newPurchase
    case makers
    case maker(String), newMaker
}

struct NeededPlacePage: View {
    let document: ModelDocument
    let list: BomList
    let place: NeededPlace
    @Binding var path: [NeededPlace]
    @Environment(AppModel.self) private var app

    var body: some View {
        switch place {
        case .part(let pieces):
            if let entry = list.entries.first(where: { !Set($0.pieces).isDisjoint(with: pieces) }) { part(entry, pieces) } else { gone }
        case .material(let about):
            if let one = list.stock.first(where: { $0.about == about }) { material(one) } else { gone }
        case .purchase(let about):
            if let one = list.extras.first(where: { $0.about == about }) { purchase(one) } else { gone }
        case .newPurchase: NewPurchase(taken: list.extras.map(\.name)) { edits in await add(edits) }
        case .makers: makers
        case .maker(let about):
            if let one = list.makers.first(where: { $0.about == about }) { maker(one) } else { gone }
        case .newMaker: NewMaker(taken: list.makers.map(\.name)) { edits in await add(edits) }
        }
    }

    private var gone: some View {
        Filled(pageFill(rows: 0, isLooking: false), or: Vacancy("Not in the list any more", symbol: "list.bullet", words: "The model or what is said of it has changed.")) { EmptyView() }
            .page("", isFirst: false)
    }

    // MARK: - One line

    private func part(_ entry: BomEntry, _ pieces: [String]) -> some View {
        let these = BomSubject.pieces(names: pieces)
        // What is written on an order is the same wherever the project uses a part of the library.
        let order = entry.item.map { BomSubject.fact(about: $0) } ?? these
        return List { // NATIVE
            Section {
                LabeledContent("How many", value: "\(entry.count)")
                if let designation = entry.package?.designation { fact("Order as", designation) }
                if let standard = entry.package?.standard, !standard.isEmpty { fact("Standard", standard.joined(separator: ", ")) }
                if let maker = entry.package?.maker { fact("Maker", maker) }
                if let number = entry.package?.mpn { fact("Maker's number", number) }
                if let size = entry.size { fact("Size", size) }
                if let material = entry.material { fact("Material", entry.isAssumed ? "Probably \(material)" : material) }
                if let trouble = entry.trouble { Text(trouble).styled(.words) }
                ForEach(entry.package?.shops ?? [], id: \.self) { shop in
                    LabeledContent("Sold by") { if let link = shop.link.flatMap(URL.init(string:)) { Link(shop.name, destination: link) } else { Text(shop.name) } }
                }
                if let drawn = entry.package.map({ [$0.author, $0.licence].compactMap(\.self).joined(separator: ", ") }), !drawn.isEmpty { fact("Drawn by", drawn) }
            }
            Section {
                if entry.package == nil {
                    Picker("How it is made", selection: Binding(get: { entry.way }, set: { way in say(these, "way", way.map { partWayWord(way: $0) }) })) {
                        Text(entry.way == nil ? "Not said" : "As designed").tag(PartWay?.none)
                        ForEach(PartWay.all, id: \.self) { Text($0.title).tag(PartWay?.some($0)) }
                    }
                }
                goes(these, entry.to, entry.placed, isOwn: entry.isOwn, way: entry.way)
            } footer: { if let trouble = entry.placed.trouble(with: entry.to) { Text("\(trouble). Choose another, or change it under Machines and suppliers.").footnote() } }
            ordering(order, sku: entry.sku, url: entry.url, pack: entry.line == .make ? nil : (entry.pack, entry.packs))
            note(these, entry.note)
        }
        .disabled(document.isFixed)
        .systemWords(on: .page)
        .page(entry.title(in: document), isFirst: false)
    }

    private func material(_ one: BomStock) -> some View {
        let this = BomSubject.fact(about: one.about)
        return List { // NATIVE
            Section {
                fact(one.count == nil ? "How much" : "Size", one.amount)
                if let count = one.count { LabeledContent("How many", value: "\(count)") }
                if one.pieces > 0 { LabeledContent("For", value: "\(one.pieces) \(one.pieces == 1 ? "part" : "parts")") }
            } footer: { if one.missing > 0 { Text("\(one.missing) of them could not be measured, so get more.").footnote() } }
            Section { goes(this, one.to, one.placed, isOwn: true, way: nil) }
            ordering(this, sku: one.sku, url: one.url, pack: nil)
            note(this, one.note)
        }
        .disabled(document.isFixed)
        .systemWords(on: .page)
        .page(one.title, isFirst: false)
    }

    private func purchase(_ one: BomExtra) -> some View {
        let this = BomSubject.fact(about: one.about)
        return List { // NATIVE
            Section {
                SaidField("Name", one.name) { rename(one.about, to: $0, kind: "extra:") { .purchase($0) } }
                SaidField("How many", one.count.map(String.init), isNumber: true) { say(this, "count", $0) }
                SaidField("Of what", one.unit, prompt: "bottles, metres") { say(this, "unit", $0) }
            }
            Section { goes(this, one.to, one.placed, isOwn: true, way: nil) }
            ordering(this, sku: one.sku, url: one.url, pack: nil)
            note(this, one.note)
            removal(one.about)
        }
        .disabled(document.isFixed)
        .systemWords(on: .page)
        .page(one.name, isFirst: false)
    }

    private func fact(_ title: String, _ value: String) -> some View { LabeledContent(title) { Text(value).textSelection(.enabled) } }

    /// Who makes or sells it. `way` is `nil` for what is only bought.
    private func goes(_ subject: BomSubject, _ to: String?, _ placed: BomPlaced, isOwn: Bool, way: PartWay?) -> some View {
        let usual = way.flatMap { way in list.makers.first { $0.usual.contains(way) }?.name }
        let fit = list.makers.filter { $0.ways.contains(way ?? .bought) }.map(\.name)
        let now = isOwn ? placed == .nobody ? PartFacts.nobody : to : nil
        return Group {
            Picker("Goes to", selection: Binding(get: { now }, set: { say(subject, "to", $0) })) {
                Text(usual.map { "As usual: \($0)" } ?? "Not said").tag(String?.none)
                ForEach(fit, id: \.self) { Text($0).tag(String?.some($0)) }
                if let now, now != PartFacts.nobody, !fit.contains(now) { Text(now).tag(String?.some(now)) }
                Text("Nobody").tag(String?.some(PartFacts.nobody))
            }
            if fit.isEmpty { NavigationLink("New machine or supplier", value: NeededPlace.newMaker) }
        }
    }

    private func ordering(_ subject: BomSubject, sku: String?, url: String?, pack: (size: UInt32?, count: UInt32?)?) -> some View {
        Section {
            SaidField("Order number", sku) { say(subject, "sku", $0) }
            SaidField("Link", url, prompt: "https://", isLink: true) { say(subject, "url", $0) }
            if let link = url.flatMap(URL.init(string:)) { Link("Open the link", destination: link) }
            if let pack { SaidField("In a pack", pack.size.map(String.init), isNumber: true) { say(subject, "pack", $0) } }
        } header: { Text("On the order").footnote() } footer: {
            if let count = pack?.count, let size = pack?.size { Text("That makes \(count) \(count == 1 ? "pack" : "packs") of \(size).").footnote() }
        }
    }

    private func note(_ subject: BomSubject, _ note: String?) -> some View {
        Section { SaidField("Note", note, isLong: true) { say(subject, "note", $0) } } header: { Text("Note").footnote() }
    }

    private func removal(_ about: String) -> some View {
        Section { Button("Remove", role: .destructive) { change([BomEdit(of: .fact(about: about), word: nil, value: nil)]) { _ = path.popLast() } } }
    }

    // MARK: - Who makes and sells

    private var makers: some View {
        List { // NATIVE
            Section {
                ForEach(list.makers, id: \.about) { one in
                    NavigationLink(value: NeededPlace.maker(one.about)) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(one.name).styled(.name)
                            Text("\(one.isMachine ? "Machine" : "Supplier"). \(one.ways.map(\.inWords).formatted(.list(type: .and)))").styled(.detail)
                            if one.pieces > 0 { Text("\(one.pieces) \(one.pieces == 1 ? "part" : "parts")").styled(.detail) }
                        }
                    }
                }
                if !document.isFixed { NavigationLink(value: NeededPlace.newMaker) { Label("New machine or supplier", systemImage: "plus").styled(.choice).frame(minHeight: Theme.target) } }
            } footer: { Text("The printer on your desk, a friend with a saw, a shop. Each part can go to one of them, and all of one kind can go to the same one.").footnote() }
        }
        .page("Machines and suppliers", isFirst: false)
    }

    private func maker(_ one: BomMaker) -> some View {
        let this = BomSubject.fact(about: one.about)
        return List { // NATIVE
            Section {
                SaidField("Name", one.name) { rename(one.about, to: $0, kind: "target:") { .maker($0) } }
                Picker("What it is", selection: Binding(get: { one.isMachine }, set: { say(this, "kind", $0 ? "machine" : "supplier") })) {
                    Text("Machine").tag(true)
                    Text("Supplier").tag(false)
                }
                SaidField("Link", one.url, prompt: "https://", isLink: true) { say(this, "url", $0) }
                if let link = one.url.flatMap(URL.init(string:)) { Link("Open the link", destination: link) }
            }
            WayToggles(title: "What it does", ways: PartWay.all, isOn: { one.ways.contains($0) }) { way, isOn in
                let word = partWayWord(way: way)
                change([BomEdit(of: this, word: word, value: isOn ? "yes" : nil)] + (!isOn && one.usual.contains(way) ? [BomEdit(of: .fact(about: "way:\(word)"), word: "to", value: nil)] : []))
            }
            if !one.ways.isEmpty {
                WayToggles(title: "Goes here unless a part says otherwise", ways: one.ways, isOn: { one.usual.contains($0) }) { way, isOn in
                    say(.fact(about: "way:\(partWayWord(way: way))"), "to", isOn ? one.name : nil)
                }
            }
            removal(one.about)
        }
        .disabled(document.isFixed)
        .systemWords(on: .page)
        .page(one.name, isFirst: false)
    }

    // MARK: - Saying it

    private func say(_ subject: BomSubject, _ word: String, _ value: String?) { change([BomEdit(of: subject, word: word, value: value)]) }

    private func change(_ edits: [BomEdit], then next: @escaping () -> Void = {}) {
        Task {
            if let problem = await app.say(edits, in: document) { app.problem = problem } else { next() }
        }
    }

    private func rename(_ about: String, to name: String?, kind: String, place: @escaping (String) -> NeededPlace) {
        guard let name else { return }
        change([BomEdit(of: .fact(about: about), word: "name", value: name)]) { if let last = path.indices.last { path[last] = place(kind + name) } }
    }

    /// Whether it was added. The page goes then.
    private func add(_ edits: [BomEdit]) async -> Bool {
        if let problem = await app.say(edits, in: document) {
            app.problem = problem
            return false
        }
        _ = path.popLast()
        return true
    }
}

/// A word that is kept once the person has written it, and not at every letter.
private struct SaidField: View {
    let title: String
    let value: String
    let prompt: String?
    var isNumber = false, isLink = false, isLong = false
    let save: (String?) -> Void
    @State private var draft: String?
    @FocusState private var isWriting: Bool

    init(_ title: String, _ value: String?, prompt: String? = nil, isNumber: Bool = false, isLink: Bool = false, isLong: Bool = false, save: @escaping (String?) -> Void) {
        (self.title, self.value, self.prompt, self.isNumber, self.isLink, self.isLong, self.save) = (title, value ?? "", prompt, isNumber, isLink, isLong, save)
    }

    var body: some View {
        if isLong { field.lineLimit(2...8) } else { LabeledContent(title) { field.multilineTextAlignment(.trailing) } }
    }

    private var field: some View {
        TextField(title, text: Binding(get: { draft ?? value }, set: { draft = $0 }), prompt: Text(prompt ?? (isLong ? "Anything to remember" : "Not said")), axis: isLong ? .vertical : .horizontal)
            .focused($isWriting)
            .submitLabel(.done)
            .onSubmit(keep)
            .onChange(of: isWriting) { if !isWriting { keep() } }
            .onChange(of: value) { if !isWriting { draft = nil } }
            .onDisappear(perform: keep)
            .autocorrectionDisabled(isNumber || isLink)
            #if os(iOS)
            .keyboardType(isNumber ? .numberPad : isLink ? .URL : .default)
            .textInputAutocapitalization(isLink ? .never : .sentences)
            #endif
    }

    private func keep() {
        guard let draft else { return }
        self.draft = nil
        let now = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if now != value { save(now.isEmpty ? nil : now) }
    }
}

private struct WayToggles: View {
    let title: String
    let ways: [PartWay]
    let isOn: (PartWay) -> Bool
    let set: (PartWay, Bool) -> Void

    var body: some View {
        Section {
            ForEach(ways, id: \.self) { way in
                Toggle(way == .bought ? "Sells what is ready to use" : way.title, isOn: Binding(get: { isOn(way) }, set: { set(way, $0) })).tint(Theme.switchOn)
            }
        } header: { Text(title).footnote() }
    }
}

private struct NewMaker: View {
    /// The names that there are.
    let taken: [String]
    let add: ([BomEdit]) async -> Bool
    @State private var name = ""
    @State private var isMachine = true
    @State private var ways: Set<PartWay> = []
    @State private var isAdding = false
    @FocusState private var isNaming: Bool

    private var wanted: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List { // NATIVE
            Section {
                TextField("Name", text: $name, prompt: Text("Desk printer")).focused($isNaming)
                Picker("What it is", selection: $isMachine) {
                    Text("Machine").tag(true)
                    Text("Supplier").tag(false)
                }
            } footer: { if taken.contains(wanted) { Text("There is one of that name already.").footnote() } }
            WayToggles(title: "What it does", ways: PartWay.all, isOn: ways.contains) { way, isOn in if isOn { ways.insert(way) } else { ways.remove(way) } }
            Section {
                Button("Add") {
                    isAdding = true
                    Task {
                        let this = BomSubject.fact(about: "target:\(wanted)")
                        let words = [("kind", isMachine ? "machine" : "supplier")] + PartWay.all.filter(ways.contains).map { (partWayWord(way: $0), "yes") }
                        _ = await add(words.map { BomEdit(of: this, word: $0.0, value: $0.1) })
                        isAdding = false
                    }
                }
                .disabled(wanted.isEmpty || taken.contains(wanted) || ways.isEmpty || isAdding)
            } footer: { if !wanted.isEmpty, ways.isEmpty { Text("Say what it does, so that the parts it can make or sell can go there.").footnote() } }
        }
        .systemWords(on: .page)
        .page("New machine or supplier", isFirst: false)
        .onAppear { isNaming = true }
    }
}

private struct NewPurchase: View {
    /// The names that there are.
    let taken: [String]
    let add: ([BomEdit]) async -> Bool
    @State private var name = ""
    @State private var count = "1"
    @State private var unit = ""
    @State private var isAdding = false
    @FocusState private var isNaming: Bool

    private var wanted: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        let isTaken = taken.contains(wanted)
        List { // NATIVE
            Section {
                TextField("Name", text: $name, prompt: Text("Wood glue")).focused($isNaming)
                LabeledContent("How many") {
                    TextField("How many", text: $count).multilineTextAlignment(.trailing)
                        #if os(iOS)
                        .keyboardType(.numberPad)
                        #endif
                }
                LabeledContent("Of what") { TextField("Of what", text: $unit, prompt: Text("bottles, metres")).multilineTextAlignment(.trailing) }
            } footer: { if isTaken { Text("There is one of that name already.").footnote() } }
            Section {
                Button("Add") {
                    isAdding = true
                    Task {
                        let words = [("count", count), ("unit", unit)].filter { !$0.1.trimmingCharacters(in: .whitespaces).isEmpty }
                        _ = await add(words.map { BomEdit(of: .fact(about: "extra:\(wanted)"), word: $0.0, value: $0.1) })
                        isAdding = false
                    }
                }
                .disabled(wanted.isEmpty || isTaken || count.trimmingCharacters(in: .whitespaces).isEmpty || isAdding)
            }
        }
        .systemWords(on: .page)
        .page("Something else to buy", isFirst: false)
        .onAppear { isNaming = true }
    }
}
