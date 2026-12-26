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
                        // Tau's own page confirms the deletion and says what goes with it.
                        Link("Delete account", destination: Self.accountDeletion)
                    } else {
                        Text("Tau’s models need a Tau account. Models on this device, and everything else, work without one.")
                            .foregroundStyle(.secondary)
                        SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                    }
                }
                Section { NavigationLink("Models on this device") { DeviceModelsPage() } }
                Section {
                    Picker("Appearance", selection: $app.appearance) {
                        ForEach(Appearance.allCases) { Text($0.rawValue.capitalized).tag($0) }
                    }
                }
                Section {
                    Link("Privacy policy", destination: Configuration.web.appending(path: "legal/privacy"))
                    Link("Terms of service", destination: Configuration.web.appending(path: "legal/terms"))
                }
                Section {
                    LabeledContent("Version", value: Self.version)
                    LabeledContent("Assistant", value: "\(app.content.pack.version)")
                    if TauService.current == .staging { LabeledContent("Service", value: "Tau staging") }
                    NavigationLink("Speed") { SpeedPage() }
                    NavigationLink("Licences") { LicencesScreen() }
                } footer: {
                    Text("Projects stay on this device. The assistant updates by itself.")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private static let accountDeletion = Configuration.web.appending(queryItems: [
        URLQueryItem(name: "settings", value: "data-controls"), URLQueryItem(name: "setting", value: "close-account"),
    ])

    private static var version: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
    }
}
