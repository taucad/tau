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
    /// Counts the lists that came, so that what was chosen gives way to what the list has of it.
    let round: Int
    let place: NeededPlace
    @Binding var path: [NeededPlace]
    @Environment(AppModel.self) private var app
    /// What the thing of this page was called since it was opened, the newest last. The page stays while a name is changed.
    @State private var names: [String] = []
    /// The list that was there when it got its last name here.
    @State private var renamedIn: Int?
    /// The list that is there now, also for what began before it came.
    @State private var shown = 0
    /// Nothing more is said of what was taken away.
    @State private var isRemoved = false

    var body: some View {
        content.environment(\.neededRound, round)
            .onChange(of: round, initial: true) { shown = round }
    }

    @ViewBuilder private var content: some View {
        switch place {
        case .part(let pieces):
            if let entry = list.entries.first(where: { !Set($0.pieces).isDisjoint(with: pieces) }) { part(entry, pieces) } else { gone }
        case .material(let about):
            if let one = list.stock.first(where: { $0.about == about }) { material(one) } else { gone }
        case .purchase(let about):
            if let one = named(about, in: list.extras, by: \.about) { purchase(one) } else { gone }
        case .newPurchase: NewPurchase(taken: list.extras.map(\.name)) { edits in await add(edits) }
        case .makers: makers
        case .maker(let about):
            if let one = named(about, in: list.makers, by: \.about) { maker(one) } else { gone }
        case .newMaker: NewMaker(taken: list.makers.map(\.name)) { edits in await add(edits) }
        }
    }

    /// The one that was opened, by the newest name that the list knows already.
    private func named<One>(_ about: String, in all: [One], by name: (One) -> String) -> One? {
        ([about] + names).reversed().compactMap { known in all.first { name($0) == known } }.first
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
                    Chosen(entry.way, save: { way in await say(these, "way", way.map { partWayWord(way: $0) }) }) { way in
                        Picker("How it is made", selection: way) {
                            Text(entry.way == nil ? "Not said" : "As designed").tag(PartWay?.none)
                            ForEach(PartWay.all, id: \.self) { Text($0.title).tag(PartWay?.some($0)) }
                        }
                    }
                    .disabled(document.isFixed)
                }
                // Nobody fits a part until it is known how it is made.
                if entry.way != nil || entry.isOwn { goes(these, entry.to, entry.placed, isOwn: entry.isOwn, way: entry.way) }
            } footer: {
                if entry.way == nil {
                    Text("Say how it is made first. Then it can go to a machine or a supplier.").footnote()
                } else if let trouble = entry.placed.trouble(with: entry.to) {
                    Text("\(trouble). Choose another, or change it under Machines and suppliers.").footnote()
                }
            }
            ordering(order, sku: entry.sku, url: entry.url, pack: entry.line == .make ? nil : (entry.pack, entry.packs))
            note(these, entry.note)
        }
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
            Section { goes(this, one.to, one.placed, isOwn: true, way: .bought) } footer: { trouble(one.placed, one.to) }
            ordering(this, sku: one.sku, url: one.url, pack: nil)
            note(this, one.note)
        }
        .systemWords(on: .page)
        .page(one.title, isFirst: false)
    }

    private func purchase(_ one: BomExtra) -> some View {
        let this = subject(one.about)
        return List { // NATIVE
            Section {
                field("Name", one.name) { await rename(one.about, to: $0, kind: "extra:") }
                field("How many", one.count.map(String.init), isNumber: true) { await change([stillThere(this, one.about), BomEdit(of: this, word: "count", value: $0)]) }
                field("Of what", one.unit, prompt: "bottles, metres") { await say(this, "unit", $0) }
            }
            Section { goes(this, one.to, one.placed, isOwn: true, way: .bought) } footer: { trouble(one.placed, one.to) }
            ordering(this, sku: one.sku, url: one.url, pack: nil)
            note(this, one.note)
            removal(one.about)
        }
        .systemWords(on: .page)
        .page(one.name, isFirst: false)
    }

    @ViewBuilder private func trouble(_ placed: BomPlaced, _ name: String?) -> some View {
        if let trouble = placed.trouble(with: name) { Text("\(trouble). Choose another, or change it under Machines and suppliers.").footnote() }
    }

    private func fact(_ title: String, _ value: String) -> some View { LabeledContent(title) { Text(value).textSelection(.enabled) } }

    /// Who makes or sells it.
    private func goes(_ subject: BomSubject, _ to: String?, _ placed: BomPlaced, isOwn: Bool, way: PartWay?) -> some View {
        // What is made of and what no model shows goes nowhere as usual.
        let usual = subject.isOfParts ? way.flatMap { way in list.makers.first { $0.usual.contains(way) }?.name } : nil
        let fit = list.makers.filter { one in way.map(one.does) == true }.map(\.name)
        let now = isOwn ? placed == .nobody ? PartFacts.nobody : to : nil
        return Group {
            Chosen(now, save: { await say(subject, "to", $0) }) { chosen in
                Picker("Goes to", selection: chosen) {
                    Text(usual.map { "As usual: \($0)" } ?? "Not said").tag(String?.none)
                    ForEach(fit, id: \.self) { Text($0).tag(String?.some($0)) }
                    if let now, now != PartFacts.nobody, !fit.contains(now) { Text(now).tag(String?.some(now)) }
                    Text("Nobody").tag(String?.some(PartFacts.nobody))
                }
            }
            .disabled(document.isFixed)
            if fit.isEmpty, way != nil, !document.isFixed { NavigationLink("New machine or supplier", value: NeededPlace.newMaker) }
        }
    }

    private func ordering(_ subject: BomSubject, sku: String?, url: String?, pack: (size: UInt32?, count: UInt32?)?) -> some View {
        Section {
            field("Order number", sku) { await say(subject, "sku", $0) }
            field("Link", url, prompt: "https://", isLink: true) { await say(subject, "url", $0) }
            if let link = url.flatMap(URL.init(string:)) { Link("Open the link", destination: link) }
            if let pack { field("In a pack", pack.size.map(String.init), isNumber: true) { await say(subject, "pack", $0) } }
        } header: { Text("On the order").footnote() } footer: {
            if let count = pack?.count, let size = pack?.size { Text("That makes \(count) \(count == 1 ? "pack" : "packs") of \(size).").footnote() }
        }
    }

    private func note(_ subject: BomSubject, _ note: String?) -> some View {
        Section { field("Note", note, isLong: true) { await say(subject, "note", $0) } } header: { Text("Note").footnote() }
    }

    @ViewBuilder private func removal(_ about: String) -> some View {
        if !document.isFixed {
            Section {
                Button("Remove", role: .destructive) {
                    isRemoved = true
                    Task {
                        isRemoved = await change([BomEdit(of: subject(about), word: nil, value: nil)])
                        if isRemoved { leave() }
                    }
                }
                .disabled(isRemoved)
            }
        }
    }

    /// Back to the page before, unless the person went there already.
    private func leave() { if path.last == place { path.removeLast() } }

    // MARK: - Who makes and sells

    private var makers: some View {
        List { // NATIVE
            Section {
                ForEach(list.makers, id: \.about) { one in
                    NavigationLink(value: NeededPlace.maker(one.about)) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(one.name).styled(.name)
                            Text("\(one.isMachine ? "Machine" : "Supplier"): \(one.ways.map(\.inWords).formatted(.list(type: .and)))").styled(.detail)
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
        let this = subject(one.about)
        return List { // NATIVE
            Section {
                field("Name", one.name) { await rename(one.about, to: $0, kind: "target:") }
                Chosen(one.isMachine, save: { await change([stillThere(this, one.about), BomEdit(of: this, word: "kind", value: $0 ? "machine" : "supplier")] + ($0 ? without(.bought, one, this) : [])) }) { isMachine in
                    Picker("What it is", selection: isMachine) {
                        Text("Machine").tag(true)
                        Text("Supplier").tag(false)
                    }
                }
                .disabled(document.isFixed)
                field("Link", one.url, prompt: "https://", isLink: true) { await say(this, "url", $0) }
                if let link = one.url.flatMap(URL.init(string:)) { Link("Open the link", destination: link) }
            }
            WayToggles(title: "What it does", ways: PartWay.done(byMachine: one.isMachine), isOn: one.does) { way, isOn in
                await change(isOn ? [BomEdit(of: this, word: partWayWord(way: way), value: "yes")] : without(way, one, this))
            }
            .disabled(document.isFixed)
            let does = one.ways.filter(one.does)
            if !does.isEmpty {
                WayToggles(title: "Goes here unless a part says otherwise", ways: does, isOn: { one.usual.contains($0) }) { way, isOn in
                    await say(.fact(about: "way:\(partWayWord(way: way))"), "to", isOn ? newestName(of: one.about) : nil)
                }
                .disabled(document.isFixed)
            }
            removal(one.about)
        }
        .systemWords(on: .page)
        .page(one.name, isFirst: false)
    }

    // MARK: - Saying it

    /// What is said from here on is said of the newest name.
    private func subject(_ about: String) -> BomSubject { .fact(about: newest(about)) }

    /// Once the list has come, what it found is the newest, also where somebody took a new name back.
    private func newest(_ about: String) -> String { renamedIn == shown ? names.last ?? about : about }

    /// A count or a kind makes a new one. Before a word like that, this refuses when somebody took the one of this page away.
    private func stillThere(_ this: BomSubject, _ about: String) -> BomEdit { BomEdit(of: this, word: "name", value: newestName(of: about)) }

    private func newestName(of about: String) -> String { String(newest(about).drop { $0 != ":" }.dropFirst()) }

    /// It does not do this any more, so nothing goes there for it as usual.
    private func without(_ way: PartWay, _ one: BomMaker, _ this: BomSubject) -> [BomEdit] {
        let word = partWayWord(way: way)
        return [BomEdit(of: this, word: word, value: nil)] + (one.usual.contains(way) ? [BomEdit(of: .fact(about: "way:\(word)"), word: "to", value: nil)] : [])
    }

    private func field(_ title: String, _ value: String?, prompt: String? = nil, isNumber: Bool = false, isLink: Bool = false, isLong: Bool = false, save: @escaping (String?) async -> Bool) -> some View {
        SaidField(title, value, prompt: prompt, isNumber: isNumber, isLink: isLink, isLong: isLong, save: save).disabled(document.isFixed)
    }

    private func say(_ subject: BomSubject, _ word: String, _ value: String?) async -> Bool { await change([BomEdit(of: subject, word: word, value: value)]) }

    /// Whether it is so now. If not, the person was told why.
    private func change(_ edits: [BomEdit]) async -> Bool {
        // A field that is left because its thing was taken away has nothing to say any more.
        if isRemoved, edits.contains(where: { $0.word != nil }) { return true }
        guard let problem = await app.say(edits, in: document) else { return true }
        app.problem = problem
        return false
    }

    private func rename(_ about: String, to name: String?, kind: String) async -> Bool {
        if isRemoved { return true }
        guard let name else {
            app.problem = "It needs a name."
            return false
        }
        guard await change([BomEdit(of: subject(about), word: "name", value: name)]) else { return false }
        (names, renamedIn) = (names + [kind + name], shown)
        return true
    }

    /// Whether it was added. The page goes then.
    private func add(_ edits: [BomEdit]) async -> Bool {
        guard await change(edits) else { return false }
        leave()
        return true
    }
}

private extension EnvironmentValues {
    @Entry var neededRound = 0
}

private extension BomSubject {
    /// What is said of a part of the model itself, which also goes where its kind usually goes.
    var isOfParts: Bool { if case .pieces = self { true } else { false } }
}

private extension BomMaker {
    /// A machine sells nothing, whatever is written of it.
    func does(_ way: PartWay) -> Bool { ways.contains(way) && !(isMachine && way == .bought) }
}

private extension PartWay {
    static func done(byMachine isMachine: Bool) -> [PartWay] { all.filter { !isMachine || $0 != .bought } }
}

/// A choice that stands as the person made it, until the list has it or it could not be kept.
private struct Chosen<Value: Equatable, Content: View>: View {
    let value: Value
    let save: (Value) async -> Bool
    let content: (Binding<Value>) -> Content
    @State private var choice: Value?
    @Environment(\.neededRound) private var round

    init(_ value: Value, save: @escaping (Value) async -> Bool, @ViewBuilder content: @escaping (Binding<Value>) -> Content) {
        (self.value, self.save, self.content) = (value, save, content)
    }

    var body: some View {
        content(Binding(get: { choice ?? value }, set: { new in
            choice = new
            Task { if !(await save(new)) { choice = nil } }
        }))
        .onChange(of: round) { choice = nil }
    }
}

/// A word that is kept once the person has written it, and not at every letter.
private struct SaidField: View {
    let title: String
    let value: String
    let prompt: String?
    let isNumber: Bool, isLink: Bool, isLong: Bool
    /// Whether it was kept.
    let save: (String?) async -> Bool
    /// What the person wrote, until the list has it. What is refused stays, so that they can put it right.
    @State private var draft: String?
    /// What was given to be kept last.
    @State private var sent: String?
    @State private var isKept = false
    @FocusState private var isWriting: Bool
    @Environment(\.neededRound) private var round

    init(_ title: String, _ value: String?, prompt: String?, isNumber: Bool, isLink: Bool, isLong: Bool, save: @escaping (String?) async -> Bool) {
        (self.title, self.value, self.prompt, self.isNumber, self.isLink, self.isLong, self.save) = (title, value ?? "", prompt, isNumber, isLink, isLong, save)
    }

    var body: some View {
        if isLong { field.lineLimit(2...8) } else { LabeledContent(title) { field.multilineTextAlignment(.trailing) } }
    }

    private var field: some View {
        TextField(title, text: Binding(get: { draft ?? value }, set: { draft = $0 }), prompt: Text(prompt ?? (isLong ? "Anything to remember" : "Not said")), axis: isLong ? .vertical : .horizontal)
            .focused($isWriting)
            .submitLabel(.done)
            .onSubmit {
                if !isKept { sent = nil }
                keep()
            }
            .onChange(of: isWriting) { if !isWriting { keep() } }
            .onChange(of: round) {
                // While the person writes, only what is there letter by letter can go, or a space that they just wrote would.
                let now = isWriting ? draft : written
                if now == value || isKept && now == sent { (draft, sent) = (nil, nil) }
            }
            .onDisappear(perform: keep)
            .autocorrectionDisabled(isNumber || isLink)
            #if os(iOS)
            .keyboardType(isNumber ? .numberPad : isLink ? .URL : .default)
            .textInputAutocapitalization(isLink ? .never : .sentences)
            #endif
    }

    private var written: String? { draft?.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func keep() {
        guard let now = written, now != sent else { return }
        guard now != value || sent != nil else { return draft = nil }
        (sent, isKept) = (now, false)
        Task {
            let isDone = await save(now.isEmpty ? nil : now)
            if sent == now { isKept = isDone }
        }
    }
}

private struct WayToggles: View {
    let title: String
    let ways: [PartWay]
    let isOn: (PartWay) -> Bool
    let set: (PartWay, Bool) async -> Bool

    var body: some View {
        Section {
            ForEach(ways, id: \.self) { way in
                Chosen(isOn(way), save: { await set(way, $0) }) { isOn in
                    Toggle(way == .bought ? "Sells what is ready to use" : way.title, isOn: isOn).tint(Theme.switchOn)
                }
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
    private var isTaken: Bool { taken.contains(wanted) || wanted == PartFacts.nobody }
    private var does: [PartWay] { PartWay.done(byMachine: isMachine).filter(ways.contains) }

    var body: some View {
        List { // NATIVE
            Section {
                TextField("Name", text: $name, prompt: Text("Desk printer")).focused($isNaming)
                Picker("What it is", selection: $isMachine) {
                    Text("Machine").tag(true)
                    Text("Supplier").tag(false)
                }
            } footer: { if isTaken { Text(wanted == PartFacts.nobody ? "That word means that a part goes to nobody. Take another name." : "There is one of that name already.").footnote() } }
            WayToggles(title: "What it does", ways: PartWay.done(byMachine: isMachine), isOn: ways.contains) { way, isOn in
                if isOn { ways.insert(way) } else { ways.remove(way) }
                return true
            }
            Section {
                Button("Add") {
                    isAdding = true
                    Task {
                        let this = BomSubject.fact(about: "target:\(wanted)")
                        let words = [("kind", isMachine ? "machine" : "supplier")] + does.map { (partWayWord(way: $0), "yes") }
                        _ = await add(words.map { BomEdit(of: this, word: $0.0, value: $0.1) })
                        isAdding = false
                    }
                }
                .disabled(wanted.isEmpty || isTaken || does.isEmpty || isAdding)
            } footer: { if !wanted.isEmpty, does.isEmpty { Text("Say what it does, so that the parts it can make or sell can go there.").footnote() } }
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
