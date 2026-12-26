import SwiftUI

/// Reads what was used, and keeps it when a later reading fails.
@Observable
final class UsageReader {
    private(set) var usage: Usage?
    private(set) var problem: String?
    private(set) var needsSignIn = false

    func read(of project: UUID?, for account: Account) async {
        problem = nil
        do {
            usage = try await Usage.read(of: project, for: account)
            needsSignIn = false
        } catch AccountError.signedOut {
            (usage, needsSignIn) = (nil, true)
        } catch {
            if !Task.isCancelled { problem = message(for: error) }
        }
    }
}

struct UsagePage: View {
    @Environment(AppModel.self) private var app
    @State private var reader = UsageReader()

    var body: some View {
        Form { UsageSections(project: nil, reader: reader) } // NATIVE
            .task(id: app.account.isSignedIn) { await reader.read(of: nil, for: app.account) }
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
                Text("What the assistant uses is kept with your Tau account.").foregroundStyle(.secondary)
                SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
            }
        } else if let usage = reader.usage {
            if let balance = usage.balance { left(balance, plan: usage.plan) }
            spent(usage)
        } else if reader.problem == nil {
            Section { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Reading your usage") }
        }
        if let problem = reader.problem {
            Section {
                Text(problem).foregroundStyle(.secondary)
                Button("Try again") { Task { await reader.read(of: project, for: app.account) } }
            }
        }
    }

    private func left(_ balance: Usage.Balance, plan: String?) -> some View {
        Section("Credits left") {
            VStack(alignment: .leading, spacing: 2) {
                Text(Usage.words(balance.left)).font(.title.weight(.semibold)).monospacedDigit()
                if let plan { Text("\(plan) plan").font(.footnote).foregroundStyle(.secondary) }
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
                    Text("\(Usage.words(used)) credits").font(.title.weight(.semibold)).monospacedDigit()
                    Text(usage.requests == 1 ? "In 1 step of the assistant" : "In \(usage.requests.formatted()) steps of the assistant")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                ForEach(usage.models) { model in
                    bar(model.name ?? app.models.name(of: model.id), model.credits, of: used)
                }
            } else {
                Text("Tau cannot say just now. Nothing is lost.").foregroundStyle(.secondary)
            }
        } header: {
            Text(project == nil ? "Used in the last 30 days" : "Used by this project")
        } footer: {
            if project != nil, usage.used != nil { Text("A request that starts a new project is counted for the account only, until the project is there.") }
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
