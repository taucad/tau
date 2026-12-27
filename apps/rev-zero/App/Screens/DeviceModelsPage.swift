import SwiftUI

/// The models that run on this device: Apple's, and those Tau offers for download. One page for the settings and for the
/// model chooser, which bring the bar at the top.
struct DeviceModelsPage: View {
    /// The model to begin at.
    var focus: String?
    @Environment(AppModel.self) private var app
    @State private var doomed: DeviceModels.Row?
    @State private var licence: DeviceModelEntry?

    /// What they are for, and what is true of all of them.
    static let about = """
    These run on this \(ThisDevice.name) and cost nothing. What you ask them stays here. If you pick one of Tau’s models \
    later, it gets the model you made, but not what you said. They are smaller than Tau’s models: good for simple shapes \
    and for changing sizes.
    """

    var body: some View {
        ScrollViewReader { page in
            Form { // NATIVE
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(app.models.name(of: AppleProvider.id))
                        Text(app.providers.apple.trouble(with: AppleProvider.id) ?? "Built into this \(ThisDevice.name). For simple shapes and changing sizes.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                } header: {
                    Text(Self.about).font(.footnote).textCase(nil).padding(.bottom, 8)
                }
                ForEach(rows) { row in
                    DeviceModelSection(row: row, delete: { doomed = row }, showLicence: { licence = row.entry })
                }
                if rows.isEmpty, !app.deviceModels.hasList {
                    Section { Text("Models to download appear when you are online.").foregroundStyle(.secondary) }
                }
            }
            .task {
                if let focus { page.scrollTo(focus, anchor: .top) }
                await app.deviceModels.refresh()
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Models on this device")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog( // NATIVE
            "Delete \(doomed?.entry.name ?? "")?", isPresented: Binding(get: { doomed != nil }, set: { if !$0 { doomed = nil } }),
            titleVisibility: .visible, presenting: doomed
        ) { row in
            Button("Delete", role: .destructive) { app.deviceModels.perform(.delete, on: row.id) }
            Button("Keep", role: .cancel) {}
        } message: { row in
            Text("This frees \(row.isReady ? DeviceModels.size(row.entry.bytes) : "what has arrived so far"). You can download it again.")
        }
        .sheet(item: $licence) { entry in
            NavigationStack {
                ModelLicence(entry: entry)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { licence = nil } } }
            }
            .environment(app)
        }
    }

    /// A model without a profile in the content pack cannot be asked, so it is not offered. One that is here can still go.
    private var rows: [DeviceModels.Row] {
        let installed = Set(app.deviceModels.installed.map(\.id))
        return app.deviceModels.offered.compactMap { entry in
            let profile = app.content.pack.profile(for: entry.id)
            return profile != nil || installed.contains(entry.id) ? app.deviceModels.row(of: entry.id, about: profile?.description) : nil
        }
    }
}

/// One model to download: its state, and what can be done about it.
private struct DeviceModelSection: View {
    let row: DeviceModels.Row
    let delete: () -> Void
    let showLicence: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(row.entry.name)
                    Text(row.words)
                        .font(.footnote).foregroundStyle(.secondary)
                        .monospacedDigit().contentTransition(.numericText())
                    if row.isReady, let trouble = app.deviceModels.trouble(with: row.id) {
                        Text(trouble).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
                if let share = row.share { ProgressView(value: share).accessibilityLabel("Downloaded") } // NATIVE
                if !row.actions.isEmpty {
                    // Beside each other where there is room.
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: Theme.gap) { buttons }
                        VStack(alignment: .leading, spacing: 8) { buttons }
                    }
                }
            }
            .padding(.vertical, 4)
            .id(row.id)
            .animation(Theme.quick, value: row.actions)
            Button(action: showLicence) {
                LabeledContent("Licence", value: row.entry.licence.name).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows its text")
        } footer: {
            if row.share != nil {
                Text("It keeps downloading while you use other apps. If you close Rev0 from the app switcher, it pauses.")
            }
        }
    }

    private var buttons: some View {
        ForEach(row.actions) { action in
            Button(role: action == .delete ? .destructive : nil) {
                if action == .delete { delete() } else { app.deviceModels.perform(action, on: row.id) }
            } label: {
                Text(action.rawValue).fixedSize().frame(minHeight: 30)
            }
            // Bordered, so that each button in the row answers for itself.
            .buttonStyle(.bordered) // NATIVE
            .buttonBorderShape(.capsule)
            .accessibilityLabel("\(action.rawValue), \(row.entry.name)")
        }
    }
}

/// The terms a downloaded model comes under.
struct ModelLicence: View {
    let entry: DeviceModelEntry
    @Environment(AppModel.self) private var app
    @State private var text: String?
    @State private var isMissing = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(entry.licence.name).font(.headline)
                Text(entry.licence.notice).font(.footnote)
                // The list writes the version behind the address.
                if let address = entry.source?.split(separator: " ").first.flatMap({ URL(string: String($0)) }), address.scheme == "https" {
                    Link(address.absoluteString, destination: address).font(.footnote).multilineTextAlignment(.leading) // NATIVE
                }
                if let text { Text(text).font(.footnote).textSelection(.enabled) }
                if isMissing { Text("The whole text appears when you are online.").font(.footnote).foregroundStyle(.secondary) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
        .background(Theme.canvas)
        .navigationTitle(entry.name)
        .navigationBarTitleDisplayMode(.inline)
        .task {
            text = await app.deviceModels.licence(of: entry)
            isMissing = text == nil
        }
    }
}
