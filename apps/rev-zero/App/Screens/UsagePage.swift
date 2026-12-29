import SwiftUI

/// Reads what was used, and keeps it when a later reading fails.
@Observable
final class UsageReader {
    /// Of the whole account.
    private(set) var usage: Usage?
    /// Of one project. Its tokens may still be on their way.
    private(set) var project: ProjectUse?
    private(set) var sessions: UseBySession?
    private(set) var problem: String?
    private(set) var needsSignIn = false

    func read(of id: UUID?, in app: AppModel) async {
        problem = nil
        do {
            if let id {
                let use = try await ProjectUse.read(of: id, for: app.account) { credits in
                    if project == nil { project = ProjectUse() }
                    project?.credits = credits
                }
                sessions = UseBySession(use, among: await app.members(of: id))
                project = use
            } else {
                usage = try await Usage.read(for: app.account)
            }
            needsSignIn = false
        } catch AccountError.signedOut {
            (usage, project, sessions, needsSignIn) = (nil, nil, nil, true)
        } catch {
            if !Task.isCancelled { problem = message(for: error) }
        }
    }
}

extension AppModel {
    /// A project's agents, whether it is open or not.
    fileprivate func members(of project: UUID) async -> [TeamRecord.Member] {
        if let team = session(of: project)?.team, team.project == project { return team.members.map(\.record) }
        return await store.team(of: project)?.members ?? []
    }
}

struct UsagePage: View {
    @Environment(AppModel.self) private var app
    @State private var reader = UsageReader()

    var body: some View {
        Form { UsageSections(project: nil, reader: reader) } // NATIVE
            .task(id: app.account.isSignedIn) { await reader.read(of: nil, in: app) }
    }
}

/// What the assistant has used, for the account or for one project, as rows of a form.
struct UsageSections: View {
    /// `nil` for the whole account.
    let project: UUID?
    let reader: UsageReader
    @Environment(AppModel.self) private var app

    var body: some View {
        if reader.needsSignIn {
            Section {
                Text("What the assistant uses is kept with your Tau account.").styled(.words, .back)
                SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
            }
        } else if let usage = reader.usage {
            if let balance = usage.balance { left(balance, plan: usage.plan) }
            spent(usage)
        } else if let project, let use = reader.project {
            ProjectUseSections(id: project, use: use, sessions: reader.sessions, isCounting: reader.problem == nil)
        } else if reader.problem == nil {
            Section { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Reading your usage") }
        }
        if let problem = reader.problem {
            Section {
                Text(problem).styled(.words, .back)
                Button("Try again") { Task { await reader.read(of: project, in: app) } }
            }
        }
    }

    private func left(_ balance: Usage.Balance, plan: String?) -> some View {
        Section("Credits left") {
            VStack(alignment: .leading, spacing: 2) {
                Text(Usage.words(balance.left)).styled(.figure)
                if let plan { Text("\(plan) plan").styled(.detail) }
            }
            .accessibilityElement(children: .combine)
            if balance.monthly > 0 { row("From your plan", balance.monthly) }
            if balance.bought > 0 { row("Bought", balance.bought) }
            if balance.given > 0 { row("Given by Tau", balance.given) }
            if balance.owed > 0 { row("Owed", balance.owed) }
            Button("Add credit") { app.settingsPage = .credit }
        }
    }

    private func row(_ title: String, _ credits: Decimal) -> some View {
        LabeledContent(title) { Text(Usage.words(credits)).monospacedDigit() }
    }

    @ViewBuilder private func spent(_ usage: Usage) -> some View {
        Section {
            if let used = usage.used {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(Usage.words(used)) credits").styled(.figure)
                    Text(usage.requests == 1 ? "In 1 step of the assistant" : "In \(usage.requests.formatted()) steps of the assistant")
                        .styled(.detail)
                }
                .accessibilityElement(children: .combine)
                ForEach(usage.models) { model in
                    bar(model.name ?? app.models.name(of: model.id), model.credits, of: used)
                }
            } else {
                Text("Tau cannot say just now. Nothing is lost.").styled(.words, .back)
            }
        } header: {
            Text("Used in the last 30 days")
        }
    }

    /// How much of the whole one model took.
    private func bar(_ name: String, _ credits: Decimal, of whole: Decimal) -> some View {
        let share = whole > 0 ? min(1, NSDecimalNumber(decimal: credits / whole).doubleValue) : 0
        return VStack(alignment: .leading, spacing: 8) {
            LabeledContent(name) { Text(Usage.words(credits)).monospacedDigit() }
            ProgressView(value: share).tint(Theme.accent).accessibilityHidden(true) // NATIVE
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
