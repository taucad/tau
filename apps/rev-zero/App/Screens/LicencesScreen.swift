import RevZeroCore
import SwiftUI

/// The work of others inside the app and on this device, and the terms it comes under. The first list is made by `scripts/licences.sh`.
struct LicencesScreen: View {
    @Environment(AppModel.self) private var app
    @State private var licences: [Licence] = []
    @State private var problem: String?

    var body: some View {
        Filled(
            pageFill(rows: UInt32(clamping: licences.count + app.deviceModels.installed.count), isLooking: problem == nil),
            or: Vacancy(problem ?? "", symbol: "doc.text")
        ) { rows }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Licences")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do {
                licences = try await Licence.all()
            } catch {
                problem = "The licences could not be read"
            }
        }
    }

    private var rows: some View {
        List { // NATIVE
            if let problem { Text(problem).styled(.words, .problem) }
            ForEach(licences) { licence in
                NavigationLink {
                    LicenceText(licence: licence)
                } label: {
                    // Without a version it would be a row that VoiceOver has no name for.
                    Group { if licence.version.isEmpty { Text(licence.name) } else { LabeledContent(licence.name, value: licence.version) } }.systemWords(on: .page)
                }
            }
            if !app.deviceModels.installed.isEmpty {
                Section("Downloaded models") {
                    ForEach(app.deviceModels.installed) { entry in
                        NavigationLink(entry.name) { ModelLicence(entry: entry) }.systemWords(on: .page)
                    }
                }
            }
        }
    }
}

private struct LicenceText: View {
    let licence: Licence

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if !licence.licence.isEmpty { Text(licence.licence).styled(.heading) }
                if let address = URL(string: licence.address), address.scheme == "https" {
                    Link(licence.address, destination: address).styled(.detail) // NATIVE
                }
                Text(licence.text).styled(.detail).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .background(Theme.canvas)
        .navigationTitle(licence.name)
        .navigationBarTitleDisplayMode(.inline)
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
