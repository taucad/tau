import SwiftUI

/// Every kind of check that Rev0 has, and how near each comes to an answer that is known.
struct KnownAnswersPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List { // NATIVE
                ForEach(KnownAnswer.groups) { group in
                    Section(group.name) { ForEach(group.answers, content: row) }
                }
                if !KnownAnswer.waiting.isEmpty {
                    Section("Not in Rev0 yet") {
                        ForEach(KnownAnswer.waiting) { Text($0.name).styled(.name, .back).listRowBackground(Theme.card) }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Known answers")
            .navigationBarTitleDisplayMode(.inline)
            .closes { dismiss() }
        }
    }

    /// A tap opens the model that shows it.
    private func row(_ answer: KnownAnswer) -> some View {
        let example = answer.example.flatMap(Example.with(id:))
        return Button { if let example { open(example) } } label: {
            HStack(spacing: Theme.gap) {
                KnownAnswerPicture(file: example?.picture)
                VStack(alignment: .leading, spacing: 1) {
                    Text(answer.name).styled(.name)
                    if let comparison = answer.comparison { Text(comparison).monospacedDigit().styled(.detail) }
                    Text("At most \(answer.band.formatted(.percent)) off. \(answer.source)").styled(.detail)
                }
                // A button would centre the lines.
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
        }
        .disabled(example == nil)
        .accessibilityElement(children: .combine)
        .accessibilityHint(example.map { "Opens \($0.name)" } ?? "")
        .buttonStyle(.borderless)
        .listRowBackground(Theme.card)
    }

    private func open(_ example: Example) {
        dismiss()
        Task { do { try await app.open(example) } catch { app.problem = message(for: error) } }
    }
}

private struct KnownAnswerPicture: View {
    let file: URL?
    @State private var image: UIImage?

    var body: some View {
        ZStack { if let image { Image(uiImage: image).resizable().scaledToFit() } }
            .frame(width: Theme.picture, height: Theme.picture)
            .clipShape(.rect(cornerRadius: Theme.pictureRadius))
            .accessibilityHidden(true)
            .task { if let file { image = await Stills.image(in: file) } }
    }
}
