import RevZeroCore
import SwiftUI

/// The person's GitHub accounts and their repositories.
struct GitHubPage: View {
    @Environment(AppModel.self) private var app
    @State private var words = ""
    @State private var leaving: GitHub.Connection?

    var body: some View {
        let gitHub = app.gitHub
        @Bindable var projects = app.gitHubProjects
        Form { // NATIVE
            if gitHub.needsSignIn {
                Section {
                    Text("Your GitHub connection is kept with your Tau account.").styled(.words, .back)
                    SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                }
            } else if !gitHub.isLoaded, gitHub.problem == nil {
                Section { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Reading your repositories") }
            } else if gitHub.connections.isEmpty, gitHub.isLoaded {
                connect
            } else {
                repositories
                if !gitHub.connections.isEmpty { accounts }
            }
            if let problem = projects.problem, projects.choice == nil { Section { Text(problem).styled(.words, .back) } }
            if let problem = gitHub.problem {
                Section {
                    Text(problem).styled(.words, .back)
                    Button("Try again") { Task { await gitHub.read() } }.disabled(gitHub.isBusy)
                }
            }
        }
        .refreshable { await gitHub.read() }
        .sheet(item: $projects.choice) { ModelsInRepository(choice: $0).environment(app) } // NATIVE
        .modifier(Searches(words: $words, isOn: gitHub.repositories.count > 8))
        .task(id: app.account.isSignedIn) { await gitHub.read() }
        .task(id: gitHub.connections) {
            guard app.flags.contains(.signatures) else { return }
            for connection in gitHub.connections { await app.gitHubKeys.settle(connection) }
        }
        .confirmationDialog("Disconnect \(leaving?.login ?? "GitHub")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }), titleVisibility: .visible, presenting: leaving) { connection in // NATIVE
            Button("Disconnect", role: .destructive) { Task { await gitHub.disconnect(connection) } }
        } message: { _ in
            Text("Tau forgets the account, here and on Tau’s website, and takes its signing keys off GitHub. Your repositories stay as they are.")
        }
    }

    private var connect: some View {
        Section {
            Text("Connect GitHub to see your repositories here.").styled(.words, .back)
            Button { Task { await app.gitHub.connect() } } label: {
                Text("Connect GitHub").styled(.action, .filled).frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.borderedProminent) // NATIVE
            .buttonBorderShape(.capsule)
            .disabled(app.gitHub.isBusy)
            .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                Text("You choose on GitHub which repositories Tau may see.").footnote()
                if app.flags.contains(.signatures) {
                    Text("Tau also adds a signing key for each of your devices, so GitHub marks your changes as Verified.").footnote()
                }
            }
        }
    }

    // MARK: - Repositories

    @ViewBuilder private var repositories: some View {
        let gitHub = app.gitHub
        let wanted = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = gitHub.repositories.filter { wanted.isEmpty || $0.name.localizedStandardContains(wanted) || $0.owner.localizedStandardContains(wanted) }
        let owners = Dictionary(grouping: found, by: \.owner).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
        ForEach(owners, id: \.key) { owner, repositories in
            Section(owner) {
                ForEach(repositories.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) { RepositoryRow(repository: $0) }
            }
        }
        if gitHub.isReading {
            Section { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Reading more repositories") }
        } else if found.isEmpty, gitHub.problem == nil, gitHub.connections.contains(where: { !$0.hasEnded }) {
            Section { Text(wanted.isEmpty ? "Tau may not see any of your repositories yet." : "No repository is called that.").styled(.words, .back) }
        }
        if gitHub.connections.contains(where: { !$0.hasEnded }) {
            Section {
                Button("Choose repositories") { Task { await gitHub.choose() } }.disabled(gitHub.isBusy)
            } footer: {
                Text("Opens GitHub, where you say which of them Tau may see.").footnote()
            }
        }
    }

    private var accounts: some View {
        Section("Accounts") {
            ForEach(app.gitHub.connections) { connection in
                VStack(alignment: .leading, spacing: 2) {
                    LabeledContent(connection.login) {
                        Button("Disconnect") { leaving = connection }.disabled(app.gitHub.isBusy)
                            .accessibilityLabel("Disconnect \(connection.login)")
                    }
                    if connection.hasEnded {
                        Text("GitHub has ended this connection. Connect it again.").styled(.detail)
                    } else if let mark = app.gitHubKeys.marks[connection.id] {
                        MarkLine(connection: connection, mark: mark)
                    }
                }
            }
            Button(app.gitHub.connections.contains(where: \.hasEnded) ? "Connect again" : "Add an account") { Task { await app.gitHub.connect() } }
                .disabled(app.gitHub.isBusy)
        }
    }
}

/// How GitHub shows what is sent to an account, and what the person can do about it.
private struct MarkLine: View {
    let connection: GitHub.Connection
    let mark: GitHubKeys.Mark
    @Environment(AppModel.self) private var app

    var body: some View {
        switch mark {
        case .on:
            Text("Your changes show as Verified on GitHub.").styled(.detail)
        case .permission, .deleted:
            Text("Changes are sent without the Verified mark.").styled(.detail)
            MarkButton(connection: connection, mark: mark)
        case .address:
            Text("To show changes as Verified, turn on “Keep my email address private” on GitHub.").styled(.detail)
            Link("Open GitHub", destination: Self.addresses)
        }
    }

    private static let addresses = URL(string: "https://github.com/settings/emails") ?? Configuration.web
}

/// Lets Tau add the key, or puts back one that the person deleted.
struct MarkButton: View {
    let connection: GitHub.Connection
    let mark: GitHubKeys.Mark
    @Environment(AppModel.self) private var app

    var body: some View {
        Button("Turn on") {
            Task {
                // GitHub shows its page once more, with what is new on it.
                if mark == .permission { await app.gitHub.connect() }
                await app.gitHubKeys.settle(connection, again: true)
                app.gitHubKeys.decline(connection.id)
            }
        }
        .disabled(app.gitHub.isBusy)
        .accessibilityLabel("Turn on the Verified mark for \(connection.login)")
    }
}

/// The models of a repository that has several.
private struct ModelsInRepository: View {
    let choice: GitHubProjects.Choice
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var words = ""
    /// The one that was tapped.
    @State private var picked: RepositoryModel?

    var body: some View {
        let projects = app.gitHubProjects
        let wanted = words.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = choice.models.filter { wanted.isEmpty || $0.title(in: choice.repository.name).localizedStandardContains(wanted) || $0.folder.localizedStandardContains(wanted) }
        NavigationStack {
            List { // NATIVE
                if let problem = projects.problem { Section { Text(problem).styled(.words, .back) } }
                Section {
                    ForEach(found, id: \.self) { model in
                        Button {
                            picked = model
                            Task { await projects.open(model, from: choice, in: app) }
                        } label: {
                            HStack(spacing: Theme.gap) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(model.title(in: choice.repository.name))
                                    if !model.folder.isEmpty { Text(model.folder).styled(.detail).lineLimit(2).truncationMode(.middle) }
                                }
                                Spacer(minLength: 0)
                                if picked == model, projects.opening != nil { ProgressView().accessibilityLabel("Opening") }
                            }
                            .systemWords(on: .page)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                    }
                    if found.isEmpty { Text("No model is called that.").styled(.words, .back) }
                } header: {
                    Text("Pick a model to open")
                }
            }
            .disabled(projects.opening != nil)
            .modifier(Searches(words: $words, isOn: choice.models.count > 8, prompt: "Search models"))
            .page(choice.repository.name)
            .closes { dismiss() }
        }
    }
}

/// A tap opens the model in it.
private struct RepositoryRow: View {
    let repository: GitHub.Repository
    @Environment(AppModel.self) private var app

    var body: some View {
        let projects = app.gitHubProjects
        Button { Task { await projects.open(repository, in: app) } } label: { label.contentShape(.rect) }
            .buttonStyle(.plain)
            .disabled(repository.offer == .nothing || projects.opening != nil)
    }

    private var label: some View {
        HStack(spacing: Theme.gap) {
            Image(systemName: repository.isPrivate ? "lock" : "book.closed").frame(width: 28).accessibilityLabel(repository.isPrivate ? "Private" : "Public")
            VStack(alignment: .leading, spacing: 2) {
                Text(repository.name)
                if let detail = repository.detail { Text(detail).styled(.detail).lineLimit(2) }
                if let limit { Text(limit).styled(.detail) }
            }
            Spacer(minLength: 0)
            if app.gitHubProjects.opening == repository.id { ProgressView().accessibilityLabel("Opening") }
        }
        .accessibilityElement(children: .combine)
    }

    private var limit: String? {
        switch repository.offer {
        case .change: nil
        case .look: "You can open it, but not send changes back"
        case .nothing: "GitHub does not let Tau open it"
        }
    }
}

/// A field to search in once there is something to search.
private struct Searches: ViewModifier {
    @Binding var words: String
    let isOn: Bool
    var prompt = "Search repositories"

    func body(content: Content) -> some View {
        if isOn { content.searchable(text: $words, prompt: prompt) } else { content } // NATIVE
    }
}
