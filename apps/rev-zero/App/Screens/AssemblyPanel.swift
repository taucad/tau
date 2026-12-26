import RevZeroCore
import SwiftUI

/// The parts an assembly is put together from, with the colour each has on screen. A tap shows where it is.
struct AssemblyPanel: View {
    let document: ModelDocument

    private struct Item: Identifiable {
        let id: String
        let title: String
        let place: String
        let color: Color
    }

    var body: some View {
        List(items) { item in // NATIVE
            HStack(spacing: Theme.gap) {
                Circle().fill(item.color).strokeBorder(.quaternary).frame(width: 20, height: 20)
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
        var seen: Set<String> = []
        return (document.scene?.build.instances ?? []).compactMap { instance in
            guard let name = instance.name, seen.insert(name).inserted else { return nil }
            let (title, place) = Naming.part(name)
            let shade = instance.color.map { Color(red: Double($0[0]), green: Double($0[1]), blue: Double($0[2])) }
            return Item(id: name, title: title ?? document.project.name, place: place, color: shade ?? Theme.card)
        }
    }
}
