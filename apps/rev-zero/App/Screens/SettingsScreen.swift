import SwiftUI

struct SettingsScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var app = app
        NavigationStack {
            Form { // NATIVE
                Section("Account") {
                    if app.account.isSignedIn {
                        LabeledContent("Signed in", value: app.account.name ?? "Tau")
                        Button("Sign out", role: .destructive) { Task { await app.account.signOut() } }
                    } else {
                        Text("The assistant needs a Tau account. Everything else works without one.")
                            .foregroundStyle(.secondary)
                        SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                    }
                }
                Section {
                    Picker("Appearance", selection: $app.appearance) {
                        ForEach(Appearance.allCases) { Text($0.rawValue.capitalized).tag($0) }
                    }
                }
                Section {
                    LabeledContent("Version", value: Self.version)
                    LabeledContent("Assistant", value: "\(app.content.pack.version)")
                    NavigationLink("Licences") { LicencesScreen() }
                } footer: {
                    Text("Projects stay on this device. The assistant updates by itself; new versions arrive through TestFlight.")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .safeAreaBar(edge: .bottom) { AgentBar() }
        }
    }

    private static var version: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
    }
}
