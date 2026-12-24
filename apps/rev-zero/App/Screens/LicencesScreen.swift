import SwiftUI

/// The work of others inside the app, and the terms it comes under. The list is made by `scripts/licences.sh`.
struct LicencesScreen: View {
    @State private var licences: [Licence] = []
    @State private var problem: String?

    var body: some View {
        List(licences) { licence in // NATIVE
            NavigationLink {
                LicenceText(licence: licence)
            } label: {
                LabeledContent(licence.name, value: licence.version)
            }
        }
        .overlay {
            if let problem { ContentUnavailableView(problem, systemImage: "doc.text") } // NATIVE
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Licences")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { AgentBar() }
        .task {
            do {
                licences = try await Licence.all()
            } catch {
                problem = "The licences could not be read"
            }
        }
    }
}

private struct LicenceText: View {
    let licence: Licence

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if !licence.licence.isEmpty { Text(licence.licence).font(.headline) }
                if let address = URL(string: licence.address), address.scheme == "https" {
                    Link(licence.address, destination: address).font(.footnote) // NATIVE
                }
                Text(licence.text).font(.footnote).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .background(Theme.canvas)
        .navigationTitle(licence.name)
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { AgentBar() }
    }
}

nonisolated struct Licence: Decodable, Identifiable, Sendable {
    let name: String
    let version: String
    let licence: String
    /// Where its source is.
    let address: String
    let text: String

    var id: String { "\(name) \(version)" }

    @concurrent static func all() async throws -> [Licence] {
        guard let file = Bundle.main.url(forResource: "Licences", withExtension: "json") else { throw CocoaError(.fileNoSuchFile) }
        return try JSONDecoder().decode([Licence].self, from: Data(contentsOf: file))
    }
}
