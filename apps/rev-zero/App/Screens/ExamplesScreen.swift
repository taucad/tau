import SwiftUI

/// Finished models to open, change and take apart. Opening one makes a copy.
struct ExamplesScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var opening: String?

    var body: some View {
        NavigationStack {
            List { // NATIVE
                ForEach(Example.groups) { group in
                    Section {
                        ForEach(group.examples) { row($0) }
                    } header: {
                        Text(group.name)
                    } footer: {
                        Text(group.detail)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Examples")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .safeAreaBar(edge: .bottom) { AgentBar(placeholder: "What do you want to make?") }
        }
    }

    private func row(_ example: Example) -> some View {
        Button { open(example) } label: {
            HStack(spacing: Theme.gap) {
                Label {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(example.name)
                        Text(example.detail).font(.caption).foregroundStyle(.secondary)
                    }
                } icon: {
                    Image(systemName: example.symbol)
                }
                Spacer(minLength: 0)
                if opening == example.id { ProgressView() }
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(opening != nil)
    }

    private func open(_ example: Example) {
        opening = example.id
        Task {
            defer { opening = nil }
            do {
                try await app.open(example)
                dismiss()
            } catch {
                dismiss()
                app.problem = message(for: error)
            }
        }
    }
}
