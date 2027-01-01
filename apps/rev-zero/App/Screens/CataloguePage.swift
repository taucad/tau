import os
import RevZeroCore
import SwiftUI

/// The catalogue: every part that is bought or follows a standard, to put beside a model. Typed words find one with its size, and
/// the plus puts it there at once. A tap on the part itself shows what else it comes in.
struct CataloguePage: View {
    let document: ModelDocument
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var kinds: [PartsKind]?
    @State private var words: String
    /// `nil` until the words were looked up.
    @State private var found: (words: String, parts: [PartsTile])?
    @State private var path: [Place]
    /// The one that is being built.
    @State private var coming: PartsPick?
    @State private var problem: String?
    @FocusState private var isTyping: Bool
    private let wantsWords: Bool

    enum Place: Hashable {
        case variety(String)
        case part(PartsPick)
        /// Where else there are parts, and what one of these places has.
        case others
        case other(PartsOrigin)
    }

    /// Whoever comes here mostly knows what they want, so the field to type it in is ready.
    init(document: ModelDocument) {
        self.document = document
        #if DEBUG
        let shown = Demo.catalogue
        _words = State(initialValue: shown?.words ?? "")
        _path = State(initialValue: shown?.path ?? [])
        wantsWords = shown == nil
        #else
        _words = State(initialValue: "")
        _path = State(initialValue: [])
        wantsWords = true
        #endif
    }

    var body: some View {
        NavigationStack(path: $path) {
            List { // NATIVE
                #if os(macOS)
                // The system puts its own field into the bar of the window, and a sheet on a Mac has none.
                Section { TextField("Search", text: $words, prompt: Text(Self.prompt)).focused($isTyping).listRowBackground(Theme.card) }
                #endif
                if wanted.isEmpty { all } else { answers }
            }
            .page("Catalogue")
            .scrollDismissesKeyboard(.immediately)
            .closes { dismiss() }
            .navigationDestination(for: Place.self) { place in
                switch place {
                case .variety(let id): variety(id)
                case .part(let pick): PartSheet(document: document, pick: pick) { dismiss() }
                case .others: OtherPartsPage(document: document) { path.append(.other($0)) }
                case .other(let origin): TheirPartsPage(document: document, origin: origin) { dismiss() }
                }
            }
            .alert("Not added", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {} message: { Text(problem ?? "") }
            #if os(iOS)
            .searchable(text: $words, prompt: Self.prompt) // NATIVE
            .searchFocused($isTyping)
            // The way out stays in sight while they type.
            .searchPresentationToolbarBehavior(.avoidHidingContent)
            .autocorrectionDisabled()
            #endif
        }
        // A Mac gives a sheet no more room than its content asks for, and a list asks for none.
        .frame(minWidth: ThisDevice.isMac ? 460 : nil, minHeight: ThisDevice.isMac ? 540 : nil)
        .task {
            kinds = await PartsCatalogue.kinds()
            if wantsWords, path.isEmpty { isTyping = true }
        }
        .task(id: wanted) {
            guard !wanted.isEmpty else { return found = nil }
            let parts = await PartsCatalogue.find(wanted)
            if !Task.isCancelled { found = (wanted, parts) }
        }
    }

    private static let prompt = "M3 screw 12"

    private var wanted: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    // MARK: - All of them

    @ViewBuilder private var all: some View {
        Section {
            NavigationLink(value: Place.others) {
                HStack(spacing: Theme.gap) {
                    Image(systemName: "square.grid.2x2").placeholder(in: Theme.picture).frame(width: Theme.picture, height: Theme.picture).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("From your projects").styled(.name)
                        Text("Parts that you made, or those at a link").styled(.detail)
                    }
                }
            }
            .listRowBackground(Theme.card)
        }
        // The row above is always there, so this is a row as well and no page of its own.
        if kinds?.isEmpty == true {
            Text("The catalogue is not in this app. Install the app again to get it.").styled(.words, .back).listRowBackground(Color.clear)
        }
        ForEach(kinds ?? [], id: \.id) { kind in
            Section {
                ForEach(kind.varieties, id: \.id) { variety in
                    // With one part in it there is nothing to choose from.
                    if let part = variety.parts.first, variety.parts.count == 1 {
                        row(part)
                    } else {
                        NavigationLink(value: Place.variety(variety.id)) {
                            HStack(spacing: Theme.gap) {
                                if let first = variety.parts.first { PartPicture(part: first.part, kind: kind.id) }
                                Text(variety.title).styled(.name)
                                Spacer(minLength: 0)
                                Text("\(variety.parts.count)").styled(.count).accessibilityLabel("\(variety.parts.count) parts")
                            }
                        }
                        .listRowBackground(Theme.card)
                    }
                }
            } header: { Text(kind.title).systemWords(on: .page, as: .detail) }
        }
    }

    private func variety(_ id: String) -> some View {
        let variety = kinds?.lazy.flatMap(\.varieties).first { $0.id == id }
        return List { // NATIVE
            ForEach(variety?.parts ?? [], id: \.part, content: row)
        }
        .page(variety?.title ?? "", isFirst: false)
    }

    // MARK: - What was typed

    @ViewBuilder private var answers: some View {
        if let found {
            if found.parts.isEmpty {
                Section { Text("Nothing here is called “\(found.words)”. Try its kind and its size, or ask the assistant to make it.").styled(.words, .back).listRowBackground(Color.clear) }
            } else {
                Section { ForEach(found.parts, id: \.part, content: row) }
            }
        }
    }

    // MARK: - One part

    /// A tap on it shows what it comes in, and the plus adds it as the row says.
    private func row(_ tile: PartsTile) -> some View {
        let pick = PartsPick(tile)
        return HStack(spacing: Theme.gap) {
            Button { path.append(.part(pick)) } label: {
                HStack(spacing: Theme.gap) {
                    PartPicture(part: tile.part, kind: tile.kind)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(tile.title).styled(.name)
                        Text(tile.detail).styled(.detail).lineLimit(textSize.isAccessibilitySize ? nil : 2)
                    }
                    // A button would centre the lines.
                    .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint("Shows what it comes in")
            Button { bring(pick) } label: {
                ZStack {
                    if coming == pick { Wheel() } else { Image(systemName: "plus.circle.fill").mark(beside: .heading) }
                }
                .frame(width: Theme.target, height: Theme.target)
                .contentShape(.rect)
            }
            .disabled(coming != nil)
            .accessibilityLabel("Add \(tile.title)")
            .accessibilityValue(tile.values.isEmpty ? "" : tile.detail)
        }
        // Each of the two answers to its own tap, where a list would give the row's to both.
        .buttonStyle(.borderless)
        .listRowBackground(Theme.card)
    }

    private func bring(_ pick: PartsPick) {
        coming = pick
        Task {
            problem = await document.add(pick)
            coming = nil
            if problem == nil { dismiss() }
        }
    }
}

/// How a part looks, or what its kind is where nobody drew it yet.
struct PartPicture: View {
    let part: String
    let kind: String
    var side = Theme.picture
    @State private var image: UIImage?

    var body: some View {
        let picture = PartsCatalogue.picture(of: part)
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else if picture == nil {
                Image(systemName: PartsCatalogue.symbol(of: kind)).placeholder(in: side)
            }
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
        .task(id: part) { if let picture { image = await Stills.image(in: picture) } }
    }
}

// MARK: - What the app has

/// A part as it is added: which one, and what was chosen for it.
nonisolated struct PartsPick: Hashable, Sendable {
    let part: String
    let kind: String
    let title: String
    var values: [ParameterOverride] = []

    init(_ tile: PartsTile) { (part, kind, title, values) = (tile.part, tile.kind, tile.title, tile.values) }
    init(_ sheet: PartsSheet) { (part, kind, title, values) = (sheet.part, sheet.kind, sheet.title, sheet.values) }
    init(part: String, kind: String, title: String, values: [ParameterOverride]) { (self.part, self.kind, self.title, self.values) = (part, kind, title, values) }
}

/// The parts that come with the app, in `content/parts`: screws, bearings, boards and what else is bought or follows a standard.
/// What there is, what words mean and what fits is the core's (`PartsPage`). It is read once, when somebody looks.
nonisolated enum PartsCatalogue {
    static let log = Logger(subsystem: "com.taucad.revzero", category: "parts")
    private static let folder = Bundle.main.url(forResource: "parts", withExtension: nil)
    private static let pictures = Bundle.main.url(forResource: "parts-pictures", withExtension: nil)

    /// What a project takes its parts from: the text of the index, and where the packages lie.
    static let shelf: (index: String, folder: String)? = {
        guard let folder, let index = try? String(contentsOf: folder.appending(path: "library.json"), encoding: .utf8) else {
            log.error("The app has no catalogue.")
            return nil
        }
        return (index, folder.path(percentEncoded: false))
    }()

    private static let opening = Task.detached(priority: .userInitiated) { () -> PartsPage? in
        guard let shelf, let folder else { return nil }
        do {
            return try PartsPage.open(index: shelf.index, categories: String(contentsOf: folder.appending(path: "categories.json"), encoding: .utf8), folder: shelf.folder)
        } catch {
            log.error("Not opened: \(error, privacy: .public)")
            return nil
        }
    }

    @concurrent static func kinds() async -> [PartsKind] { await opening.value?.kinds() ?? [] }

    @concurrent static func find(_ words: String) async -> [PartsTile] { await opening.value?.find(query: words) ?? [] }

    @concurrent static func sheet(of part: String, with values: [ParameterOverride]) async -> PartsSheet? { await opening.value?.sheet(part: part, values: values) }

    /// The same after one of its values was set to something else, or why it does not come so.
    @concurrent static func choose(_ literal: String, for name: String, of part: String, with values: [ParameterOverride]) async -> PartsSheet? {
        await opening.value?.choose(part: part, values: values, name: name, literal: literal)
    }

    /// `nil` where none was drawn yet. A symbol of its kind stands there then.
    static func picture(of part: String) -> URL? {
        // One of another project can have the same name as one of these.
        guard part.hasPrefix("rev0/"), let id = part.split(separator: "/").last, let file = pictures?.appending(path: "\(id).png") else { return nil }
        return FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) ? file : nil
    }

    /// What stands for a kind.
    static func symbol(of kind: String) -> String {
        switch kind {
        case "fasteners": "screwdriver"
        case "spacers": "arrow.up.and.down"
        case "bearings": "circle.circle"
        case "motion": "arrow.left.and.right"
        case "transmission": "gearshape.2"
        case "actuators": "fanblades"
        case "structure": "square.split.bottomrightquarter"
        case "hardware": "door.left.hand.closed"
        case "springs": "water.waves"
        case "seals": "circle"
        case "electronics": "cpu"
        case "power": "battery.100percent"
        case "thermal": "fan"
        case "enclosure": "shippingbox"
        case "storage": "tray"
        default: "cube"
        }
    }
}
