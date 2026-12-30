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
                        Text(group.name).styled(.heading).accessibilityAddTraits(.isHeader)
                        Text(group.detail).styled(.detail)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 6)
                    .padding(.top, group.id == Example.groups.first?.id ? 0 : Theme.pad)
                }
            }
        }
        .navigationTitle("Examples")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Known answers", systemImage: "checkmark.seal") { app.showsKnownAnswers = true }
                    .accessibilityHint("Shows how near each kind of check comes to an answer that is known")
            }
        }
        .sheet(isPresented: Bindable(app).showsKnownAnswers) { KnownAnswersPage().environment(app) }
        .onDisappear { app.showsKnownAnswers = false }
        .onAppear { app.stills.expect(Example.all.compactMap { app.still(of: .example($0.id)) }) }
    }
}
