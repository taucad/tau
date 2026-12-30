import SwiftUI

/// `content/analyses.json`, which `core/examples/analyses` measures and writes, in the order in which it is shown.
nonisolated struct KnownAnswers: Decodable, Sendable {
    struct Group: Decodable, Identifiable, Sendable {
        let name: String
        let analyses: [KnownAnswer]
        var id: String { name }
    }

    struct Missing: Decodable, Identifiable, Sendable {
        let id: String
        let name: String
    }

    let groups: [Group]
    /// What Rev0 cannot do yet.
    let waiting: [Missing]

    static let shipped = Bundle.main.url(forResource: "analyses", withExtension: "json")
        .flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(Self.self, from: $0) }
    static var ready: [KnownAnswer] { shipped?.groups.flatMap(\.analyses) ?? [] }
}

/// A kind of analysis, and how near it comes to an answer that is known.
nonisolated struct KnownAnswer: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    /// The model that shows it.
    let example: String?
    /// Where the known answer is from.
    let source: String
    /// How far off it may be, as a share.
    let band: Double
    let measured: Double
    let known: Double
    let unit: String
}

/// Every kind of check that Rev0 has, and how near each comes to an answer that is known.
struct KnownAnswersPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List { // NATIVE
                ForEach(KnownAnswers.shipped?.groups ?? []) { group in
                    Section(group.name) { ForEach(group.analyses, content: row) }
                }
                if let waiting = KnownAnswers.shipped?.waiting, !waiting.isEmpty {
                    Section("Not in Rev0 yet") {
                        ForEach(waiting) { Text($0.name).styled(.name, .back).listRowBackground(Theme.card) }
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
        let digits = FloatingPointFormatStyle<Double>.number.precision(.significantDigits(4))
        return Button { if let example { open(example) } } label: {
            HStack(spacing: Theme.gap) {
                KnownAnswerPicture(file: example?.picture)
                VStack(alignment: .leading, spacing: 1) {
                    Text(answer.name).styled(.name)
                    Text("Worked out \(answer.measured.formatted(digits)) \(answer.unit), known \(answer.known.formatted(digits)) \(answer.unit)")
                        .monospacedDigit().styled(.detail)
                    Text("May be \(answer.band.formatted(.percent)) off. \(answer.source)").styled(.detail)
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
