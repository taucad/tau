import SwiftUI

/// The keys this device signs with, and the person's other devices.
struct SignaturesPage: View {
    @Environment(AppModel.self) private var app
    @State private var leaving: SigningDevices.Device?

    var body: some View {
        let devices = app.signingDevices
        Form { // NATIVE
            Section {
                if let keys = devices.keys {
                    LabeledContent("Kept in", value: keys.isInChip ? "Secure Enclave" : "Keychain")
                    if let trial = devices.trial {
                        LabeledContent("Signs a version in", value: Self.words(trial.version))
                        LabeledContent("Seals a project in", value: Self.words(trial.seal))
                    }
                } else if devices.problem == nil {
                    ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Making the keys")
                }
            } header: {
                Text("This \(ThisDevice.name)")
            } footer: {
                Text("With its keys Rev0 can sign the versions of your projects, so that a change by anyone else shows. A project is also sealed in a way that quantum computers can’t forge. The keys never leave this \(ThisDevice.name).").footnote()
            }
            others
            if !app.account.isSignedIn {
                Section {
                    Text("Sign in, and your other devices know this one.").styled(.words, .back)
                    SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                }
            }
            if let problem = devices.problem {
                Section {
                    Text(problem).styled(.words, .back)
                    Button("Try again") { Task { await devices.refresh() } }
                }
            }
        }
        .task(id: app.account.id) { await devices.refresh() }
        .confirmationDialog( // NATIVE
            "Remove \(leaving?.name ?? "this device")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }), titleVisibility: .visible, presenting: leaving
        ) { device in
            Button("Remove", role: .destructive) { Task { await devices.remove(device) } }
        } message: { _ in
            Text("What it signs from now on no longer counts as yours. This can’t be undone.")
        }
    }

    @ViewBuilder private var others: some View {
        let devices = app.signingDevices
        if !devices.others.isEmpty {
            Section {
                ForEach(devices.others) { device in
                    HStack(spacing: Theme.gap) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(device.name)
                            if let added = device.added {
                                Text("Added \(added.formatted(date: .abbreviated, time: .omitted))").styled(.detail)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        Spacer(minLength: 0)
                        Button("Remove") { leaving = device }
                            .buttonStyle(.borderless)
                            .frame(minHeight: Theme.target)
                            .accessibilityLabel("Remove \(device.name)")
                    }
                }
            } header: {
                Text("Your other devices")
            } footer: {
                Text("Remove one that you lost or gave away.").footnote()
            }
        }
    }

    private static func words(_ time: Duration) -> String {
        time.formatted(.units(allowed: [.milliseconds], width: .abbreviated, fractionalPart: .show(length: 1)))
    }
}
