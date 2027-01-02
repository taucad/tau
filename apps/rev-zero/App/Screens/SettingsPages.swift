import RevZeroCore
import SwiftUI

struct AccountPage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        let account = app.account
        Form { // NATIVE
            if account.isSignedIn {
                Section {
                    LabeledContent("Name", value: account.name ?? "Tau")
                    if let email = account.email { LabeledContent("Email", value: email) }
                }
                Section { Button("Sign out") { Task { await account.signOut() } } }
                Section {
                    // Tau's own page confirms the deletion and says what goes with it.
                    Link("Delete account", destination: Self.deletion)
                } footer: {
                    Text("Opens Tau’s website, which asks once more. Your projects stay on this device.").footnote()
                }
            } else {
                Section {
                    Text("Tau’s models need a Tau account. \(app.showsDeviceModels ? "Models on this device, and everything else, work" : "Everything else works") without one. With one, your projects are the same on all your devices.").styled(.words, .back)
                    SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                }
            }
        }
        // Those who signed in before the app kept the address.
        .task { if account.isSignedIn, account.email == nil { await account.loadName() } }
    }

    private static let deletion = Configuration.web.appending(queryItems: [
        URLQueryItem(name: "settings", value: "data-controls"), URLQueryItem(name: "setting", value: "close-account"),
    ])
}

/// What new projects begin with, and what the assistant keeps in mind in all of them.
struct AssistantPage: View {
    @Environment(AppModel.self) private var app
    @State private var isChoosing = false

    var body: some View {
        @Bindable var app = app
        let model = app.models.choice(app.content.pack, in: nil)
        Form { // NATIVE
            Section {
                Button { isChoosing = true } label: {
                    LabeledContent("Model") {
                        HStack(spacing: 6) {
                            Text(model.map(app.models.name(of:)) ?? "Auto")
                            // Auto also picks how hard to think, for each request.
                            if let model, !app.models.levels(of: model).isEmpty { Text(app.models.effort(in: app.content.pack, for: model, of: nil).title) }
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            } header: {
                Text("New projects begin with")
            } footer: {
                Text("This and the design, the team and the variants below are for new projects. Those you have keep their own, in their settings.").footnote()
            }
            Section {
                Picker("Kernel for new models", selection: $app.kernel) { ForEach(Kernel.allCases) { Text($0.title).tag($0) } }
            } footer: {
                Text("\(app.kernel.detail). A project keeps the kernel it is made with.").footnote()
            }
            Section {
                Picker("Kernel for exact shapes", selection: $app.exactMaker) { ForEach(Maker.all, id: \.self) { Text($0.title).tag($0) } }
            } footer: {
                Text("\(app.exactMaker.detail). You can also name a kernel when you ask for a model.")
            }
            Section {
                Picker("Design for", selection: $app.usualDesign) { ForEach(DesignGoal.allCases) { Text($0.title).tag($0) } }
            } footer: {
                Text("\(app.usualDesign.detail).").footnote()
            }
            Section {
                NavigationLink {
                    TeamPage(choice: $app.usualTeam) {}
                } label: {
                    LabeledContent("Team") { Text(app.usualTeam.title) }
                }
            } footer: {
                Text("\(app.usualTeam.detail).").footnote()
            }
            Section {
                Toggle("Variants", isOn: $app.usualVariants).tint(Theme.switchOn)
            } footer: {
                Text(variantsDetail(app.usualVariants)).footnote()
            }
            Section {
                InstructionsField(hint: "For example: my printer has a 0.4 mm nozzle, and I use M3 screws", words: app.instructions) { app.instructions = $0 }
            } header: {
                Text("Instructions for every project")
            } footer: {
                Text("The assistant reads them with every request.").footnote()
            }
        }
        .sheet(isPresented: $isChoosing) { ModelChooser(project: nil) { isChoosing = false }.environment(app) } // NATIVE
    }
}

/// What the choice about variants means, in the settings and in a project's.
func variantsDetail(_ isOn: Bool) -> String {
    isOn ? "When you ask for several versions, or say yes to an offer, the assistant makes each beside your model. You compare them and keep one."
        : "The assistant works on one model and makes no versions beside it. Those you have stay, to compare and to keep."
}

/// Words the assistant keeps in mind. They are saved while they are typed.
struct InstructionsField: View {
    let hint: String
    /// As they are saved.
    let words: String
    let save: (String) -> Void
    @State private var draft: String?
    /// What this field saved last, to tell it from a change by the assistant.
    @State private var saved: String?

    var body: some View {
        TextField(hint, text: Binding(get: { draft ?? words }, set: { draft = String($0.prefix(AppModel.longestInstructions)) }), axis: .vertical)
            .lineLimit(4...16)
            .accessibilityLabel("Instructions")
            .task(id: draft) {
                // Not at every letter.
                guard draft != nil, (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
                keep()
            }
            .onChange(of: words) { if words != saved { draft = nil } }
            .onDisappear(perform: keep)
    }

    private func keep() {
        guard let draft, draft != words, draft != saved else { return }
        saved = draft
        save(draft)
    }
}

struct AppearancePage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app
        Form { // NATIVE
            Section {
                Picker("Appearance", selection: $app.appearance) { ForEach(Appearance.allCases) { Text($0.title).tag($0) } }
                    .pickerStyle(.inline)
                    .labelsHidden()
            }
            Section("Around the model") {
                Toggle("Lines on edges", isOn: $app.showsLines)
                Toggle("Grid", isOn: $app.showsGrid)
            }
            .tint(Theme.switchOn)
        }
    }
}

/// Whether the app tells the person of its work while they are elsewhere, and how far the system lets it.
struct NotificationsPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL

    var body: some View {
        @Bindable var notices = app.notices
        Form { // NATIVE
            Section {
                Toggle("Tell me while I am away", isOn: $notices.isOn).tint(Theme.switchOn)
            } footer: {
                Text("When the work in a project is done, when it stands still, and when a question waits for you. They are made on this \(ThisDevice.name) and go nowhere else.").footnote()
            }
            if notices.isOn {
                switch notices.reach {
                case .full: EmptyView()
                case .quiet, .unknown:
                    Section { Button("Show them on the Lock Screen") { Task { await notices.askForMore() } } } footer: {
                        Text("Now they come without a sound and wait in Notification Center.").footnote()
                    }
                case .none:
                    Section { Button("Open Settings") { if let settings = URL(string: Host.notificationSettings) { openURL(settings) } } } footer: {
                        Text("Notifications from Rev0 are off in the settings of this \(ThisDevice.name).").footnote()
                    }
                }
            }
        }
        // They may come back from the system's settings.
        .task(id: phase) { if phase == .active { await notices.look() } }
    }
}

struct PrivacyPage: View {
    @Environment(AppModel.self) private var app

    /// With those of a list that has changed since they were allowed.
    private var companies: [String] { app.models.allowed.union(app.models.recipients + [voiceRecipient()]).sorted() }

    var body: some View {
        Form { // NATIVE
            Section("On this device") {
                Text("Your conversations are kept here and nowhere else. So are your projects while you are signed out. If you delete the app, they go with it.")
                Text("What you dictate is turned into words on the device. A change to a size is made here too when Rev0 is sure of it, and then nothing is sent.")
                if app.showsDeviceModels { Text("When you pick a model on this device, all of a request stays here. If you pick one of Tau’s models later, it gets the model you made, but not what you said.") }
            }
            Section("In Tau Cloud") {
                Text("While you are signed in, every project you open is kept in your Tau account too, with its reports and its picture. So it is the same on all your devices. What you said in it stays on the device.")
            }
            Section("With a request to Tau’s models") {
                Text(requestWords(companies: companies))
                Text(voiceWords())
            }
            Section("May receive it") {
                ForEach(companies, id: \.self) { company in
                    Toggle(company, isOn: Binding(
                        get: { app.models.allowed.contains(company) },
                        set: { if $0 { app.models.allowed.insert(company) } else { app.models.allowed.remove(company) } }
                    ))
                    .tint(Theme.switchOn)
                }
            }
            Section {
                Link("Privacy policy", destination: Configuration.web.appending(path: "legal/privacy"))
                Link("Terms of service", destination: Configuration.web.appending(path: "legal/terms"))
            }
        }
    }
}

struct AboutPage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Form { // NATIVE
            Section {
                Wordmark(height: 64).frame(maxWidth: .infinity)
            }
            .listRowBackground(Color.clear)
            Section {
                LabeledContent("Version", value: Self.version)
                LabeledContent("Assistant", value: "\(app.content.pack.version)")
                if TauService.current == .staging { LabeledContent("Service", value: "Tau staging") }
            } footer: {
                Text("The assistant updates by itself.").footnote()
            }
            if let mail = Self.mail(subject: "Rev0 \(Self.version)", body: "") {
                Section {
                    Link("Write to Tau", destination: mail)
                    if let report = Self.mail(subject: Self.report, body: "What did it say, and what is wrong with it?\n\n") {
                        Link("Report an answer", destination: report)
                    }
                } footer: {
                    Text("Both write to \(Self.address). \(ThisDevice.hold) an answer in the conversation to report it with its words filled in.").footnote()
                }
            }
            Section { NavigationLink("Licences") { LicencesScreen() } }
        }
    }

    static let address = "help@tau.new"
    /// The subject of every mail about an answer.
    static let report = "Report an answer in Rev0"

    static func mail(subject: String, body: String) -> URL? {
        var mail = URLComponents()
        (mail.scheme, mail.path) = ("mailto", address)
        mail.queryItems = [URLQueryItem(name: "subject", value: subject)] + (body.isEmpty ? [] : [URLQueryItem(name: "body", value: body)])
        // Left alone, a plus would be read as a space by some mail apps.
        mail.percentEncodedQuery = mail.percentEncodedQuery?.replacing("+", with: "%2B")
        return mail.url
    }

    static var version: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
    }
}
