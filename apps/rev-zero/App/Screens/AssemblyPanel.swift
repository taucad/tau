import RevZeroCore
import SwiftUI

/// The parts an assembly is put together from, each turning by itself as the models in the project list do. A tap shows where it is.
struct AssemblyPanel: View {
    let document: ModelDocument

    private struct Item: Identifiable {
        let id: String
        let title: String
        let place: String
        var pieces: [Instance]
    }

    var body: some View {
        List(items) { item in // NATIVE
            HStack(spacing: Theme.gap) {
                if let scene = document.scene { TurningPart(name: item.id, pieces: item.pieces, scene: scene, selected: document.part) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.title)
                    if !item.place.isEmpty { Text(item.place).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
            .onTapGesture { document.part = document.part == item.id ? nil : item.id }
            .listRowBackground(document.part == item.id ? Theme.accent.opacity(0.08) : Color.clear)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(document.part == item.id ? [.isButton, .isSelected] : .isButton)
        }
        .listStyle(.plain)
    }

    /// One row for each part, although a part can be drawn in several pieces.
    private var items: [Item] {
        var places: [String: Int] = [:]
        var items: [Item] = []
        for instance in document.scene?.build.instances ?? [] {
            guard let name = instance.name else { continue }
            if let place = places[name] {
                items[place].pieces.append(instance)
            } else {
                places[name] = items.count
                let (title, place) = Naming.part(name)
                items.append(Item(id: name, title: title ?? document.project.name, place: place, pieces: [instance]))
            }
        }
        return items
    }
}
