import RevZeroCore
import SwiftUI

/// What stands in the scene, when that is more than the model the project starts with. A tap shows the sizes of a thing.
struct ThingRows: View {
    let document: ModelDocument
    #if DEBUG
    @State private var opened = Demo.openedThing
    #else
    @State private var opened: String?
    #endif
    @State private var controls: [Parameter] = []
    @State private var renamed: SceneItem?
    @State private var name = ""

    var body: some View {
        if document.items.count > 1 {
            Section {
                ForEach(document.items, id: \.item) { item in
                    row(item)
                    if opened == item.item { sizes(of: item) }
                }
            } header: {
                HStack {
                    Text("In the scene")
                    Spacer()
                    AddThing(document: document).styled(.action).textCase(nil).frame(minHeight: Theme.target)
                }
            }
            // The text of its model can change while it is open.
            .task(id: [opened ?? "", document.version]) {
                guard let item = document.items.first(where: { $0.item == opened }), opened != document.items.first?.item else { return controls = [] }
                let new = await document.controls(of: item)
                if !Task.isCancelled { controls = new }
            }
            .alert("Rename", isPresented: Binding(get: { renamed != nil }, set: { if !$0 { renamed = nil } }), presenting: renamed) { item in
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Rename") {
                    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !name.isEmpty { change(item, .name(name: name)) }
                }
            }
        }
    }

    private func row(_ item: SceneItem) -> some View {
        let title = document.title(of: item), isFirst = item == document.items.first
        let paint = Paint.all.first { $0.finish == item.finish }
        let isOpen = opened == item.item
        return HStack(spacing: Theme.gap) {
            Button { withAnimation(Theme.quick) { (opened, controls) = (isOpen ? nil : item.item, []) } } label: {
                HStack(spacing: Theme.gap) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(title).styled(.name)
                        if document.older.contains(item.item) {
                            // A label in a list keeps a column free for its sign.
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: "exclamationmark.triangle").warningSign(beside: .detail).accessibilityHidden(true)
                                Text("Shows an older shape").styled(.detail)
                            }
                        } else {
                            Text(item.finish == nil ? "Its own colours" : paint?.name ?? "A colour of its own").styled(.detail)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").mark(beside: .name).rotationEffect(.degrees(isOpen ? 90 : 0))
                }
                .frame(minHeight: Theme.target)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(isOpen ? "Hides its sizes" : "Shows its sizes")
            Menu("Change \(title)", systemImage: "ellipsis") { // NATIVE
                Menu("Colour", systemImage: "paintpalette") {
                    Button("Its own colours") { change(item, .finish(finish: nil)) }
                    ForEach(Paint.all, id: \.name) { paint in
                        Button { change(item, .finish(finish: paint.finish)) } label: { Label { Text(paint.name) } icon: { Image(uiImage: paint.swatch) } }
                    }
                }
                // The first goes by the project's name, until another took its place.
                if !isFirst || item.name != nil {
                    Button("Rename", systemImage: "pencil") {
                        name = title
                        renamed = item
                    }
                }
                Button("Take away", systemImage: "trash", role: .destructive) { change(item, .there(is: false)) }
            }
            .labelStyle(.iconOnly)
            .frame(minWidth: Theme.target, minHeight: Theme.target)
        }
        .listRowBackground(Color.clear)
    }

    /// The first thing's are the parameters of the project.
    @ViewBuilder private func sizes(of item: SceneItem) -> some View {
        if item == document.items.first {
            ForEach(document.parameters, id: \.name) { ParameterRow(document: document, parameter: $0) }.listRowBackground(Color.clear)
        } else {
            ForEach(controls, id: \.name) { parameter in
                ValueControl(
                    title: parameter.title ?? parameterTitle(name: parameter.name), detail: parameter.summary, control: parameter.control,
                    literal: document.literal(of: parameter, in: item), original: parameter.literal,
                    set: { document.set(parameter, to: $0, of: item, gesture: "thing \(item.item) \(parameter.name)") }, end: document.endGesture
                )
            }
            .listRowBackground(Color.clear)
        }
    }

    private func change(_ item: SceneItem, _ trait: SceneTrait) {
        Task { await document.change(item, [trait]) }
    }
}

/// The same button at the end of a list of parts, while the model stands alone and there is no list of things to hold it.
struct AddThingRow: View {
    let document: ModelDocument

    var body: some View {
        if document.items.count == 1, !document.isEmpty {
            AddThing(document: document, title: "Add another thing").styled(.action).frame(minHeight: Theme.target).listRowBackground(Color.clear)
        }
    }
}

/// Puts another thing into the scene: one more of what is there, a part of the catalogue, a real thing at its own size, a file of the project, or the
/// model of another project.
struct AddThing: View {
    let document: ModelDocument
    var title = "Add"
    @Environment(AppModel.self) private var app
    @State private var isAdding = false

    var body: some View {
        Menu(title, systemImage: "plus") { // NATIVE
            Section("Another one") {
                ForEach(others, id: \.item) { item in Button(document.title(of: item)) { add { await document.add(another: item) } } }
            }
            Button(Act.catalogue.title, systemImage: "shippingbox") { app.showsCatalogue = true }
            Button("Real thing", systemImage: "iphone.gen3") { app.showsThings = true }
            if !files.isEmpty {
                Menu("From this project", systemImage: "doc") {
                    ForEach(files, id: \.self) { path in Button(path) { add { await document.add(file: path) } } }
                }
            }
            if !projects.isEmpty {
                Menu("From another project", systemImage: "square.grid.2x2") {
                    ForEach(projects) { project in Button(project.name) { add { await document.add(project) } } }
                }
            }
        }
        .disabled(isAdding || document.isFixed)
    }

    /// Each model once.
    private var others: [SceneItem] {
        var models: Set<String> = []
        return document.items.filter { models.insert($0.model).inserted }.prefix(6).map(\.self)
    }

    private var files: [String] {
        let shown = Set(document.items.map(\.model))
        return document.files.keys.filter { !shown.contains($0) }.sorted().prefix(12).map(\.self)
    }

    private var projects: [Project] { app.projects.filter { $0.id != document.id }.prefix(12).map(\.self) }

    private func add(_ thing: @escaping () async -> String?) {
        isAdding = true
        Task {
            if let problem = await thing() { app.problem = problem }
            isAdding = false
        }
    }
}

/// A finish to pick by name. The assistant can give any other.
private struct Paint {
    let name: String
    let finish: SceneFinish

    private static let shades: [(name: String, colour: Int, metalness: Double, roughness: Double)] = [
        ("White", 0xF2F2EF, 0, 0.5), ("Black", 0x1E1E20, 0, 0.5), ("Red", 0xC8372D, 0, 0.5), ("Yellow", 0xEFC02F, 0, 0.5),
        ("Green", 0x3F8F5B, 0, 0.5), ("Blue", 0x2F6FB5, 0, 0.5), ("Wood", 0x9C6B3F, 0, 0.7), ("Brass", 0xC9A24B, 1, 0.3), ("Steel", 0xB4B8BD, 1, 0.35),
    ]
    static let all = shades.map { Paint(name: $0.name, finish: SceneFinish(colour: $0.colour, metalness: $0.metalness, roughness: $0.roughness)) }

    /// A menu draws a symbol in its own colour, and a picture as it is.
    var swatch: UIImage {
        let parts = finish.colour.map { CGFloat($0) }
        let colour = UIColor(red: parts[0], green: parts[1], blue: parts[2], alpha: 1)
        #if os(iOS)
        return UIImage(systemName: "circle.fill")?.withTintColor(colour, renderingMode: .alwaysOriginal) ?? UIImage()
        #else
        return NSImage(systemSymbolName: "circle.fill", accessibilityDescription: nil)?.withSymbolConfiguration(.init(paletteColors: [colour])) ?? NSImage()
        #endif
    }
}
