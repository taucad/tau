import RevZeroCore
import SwiftUI

/// What stands in the scene, when that is more than the model the project starts with.
struct ThingRows: View {
    let document: ModelDocument
    @State private var renamed: SceneItem?
    @State private var name = ""

    var body: some View {
        if document.items.count > 1 {
            Section("In the scene") {
                ForEach(document.items, id: \.item, content: row)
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
        return HStack(spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).styled(.name)
                Text(item.finish == nil ? "Its own colours" : paint?.name ?? "A colour of its own").styled(.detail)
            }
            Spacer(minLength: 0)
            Menu("Change \(title)", systemImage: "ellipsis") { // NATIVE
                Menu("Colour", systemImage: "paintpalette") {
                    Button("Its own colours") { change(item, .finish(finish: nil)) }
                    ForEach(Paint.all, id: \.name) { paint in
                        Button { change(item, .finish(finish: paint.finish)) } label: { Label { Text(paint.name) } icon: { Image(uiImage: paint.swatch) } }
                    }
                }
                // The first goes by the project's name, and the project starts with it.
                if !isFirst {
                    Button("Rename", systemImage: "pencil") {
                        name = title
                        renamed = item
                    }
                    Button("Take away", systemImage: "trash", role: .destructive) { change(item, .there(is: false)) }
                }
            }
            .labelStyle(.iconOnly)
            .frame(minWidth: Theme.target, minHeight: Theme.target)
        }
        .listRowBackground(Color.clear)
    }

    private func change(_ item: SceneItem, _ trait: SceneTrait) {
        Task { await document.change(item, [trait]) }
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
