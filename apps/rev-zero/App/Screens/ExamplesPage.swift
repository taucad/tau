import SwiftUI

/// Finished models to open, change and take apart, on a page like that of the projects. Opening one makes a copy.
struct ExamplesPage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        PiecePage {
            ForEach(Example.groups) { group in
                Section {
                    ForEach(group.examples) { PieceTile(.example($0)) }
                } header: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.name).font(.headline).accessibilityAddTraits(.isHeader)
                        Text(group.detail).font(.subheadline).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 6)
                    .padding(.top, group.id == Example.groups.first?.id ? 0 : Theme.pad)
                }
            }
        }
        .navigationTitle("Examples")
        .task { await app.findExampleTiles() }
    }
}
