import StoreKit
import SwiftUI

/// How much credit is left, and more of it to buy.
struct CreditScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.purchase) private var purchase

    var body: some View {
        let credit = app.credit
        Form { // NATIVE
            if credit.isLoaded {
                balance
                if !credit.waiting.isEmpty { waiting }
                packs
            } else if app.account.isSignedIn {
                Section { ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Reading your credit") }
            } else {
                Section {
                    Text("Credit is kept with your Tau account.").foregroundStyle(.secondary)
                    SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .navigationTitle("Credit")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: app.account.isSignedIn) { await credit.load() }
        .onAppear { app.showsCredit = true }
        .onDisappear { app.showsCredit = false }
    }

    private var balance: some View {
        Section("Credits left") {
            Text(app.credit.left.map(CreditStore.words) ?? "Tau cannot say just now")
                .font(app.credit.left == nil ? .body : .title.weight(.semibold))
                .monospacedDigit()
                .contentTransition(.numericText())
            if app.credit.owed > 0 { LabeledContent("Owed after a refund", value: CreditStore.words(app.credit.owed)) }
            if let added = app.credit.added { Label("\(CreditStore.words(added)) credits added", systemImage: "checkmark.circle") }
        }
    }

    private var packs: some View {
        Section {
            if app.credit.packs.isEmpty {
                Text(app.credit.problem ?? "There is nothing to buy just now.").foregroundStyle(.secondary)
                Button("Try again") { Task { await app.credit.load() } }
            } else {
                ForEach(app.credit.packs) { pack in row(pack) }
                if let problem = app.credit.problem ?? app.credit.notice { Text(problem).foregroundStyle(.secondary) }
            }
        } header: {
            Text("Add credit")
        } footer: {
            Text("Each answer of the assistant uses some credit. A stronger model or more effort uses more. Bought credit does not expire while your account is open.")
        }
    }

    // CUSTOM: StoreKit's own row takes its words from the store, and cannot show how much credit Tau gives for it.
    private func row(_ pack: CreditStore.Pack) -> some View {
        let name = Text("\(CreditStore.words(pack.credits)) credits").monospacedDigit()
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: Theme.gap) {
                name
                Spacer(minLength: 0)
                price(pack)
            }
            VStack(alignment: .leading, spacing: Theme.gap) {
                name
                price(pack)
            }
        }
    }

    private func price(_ pack: CreditStore.Pack) -> some View {
        Button {
            Task { await app.credit.buy(pack) { try await purchase($0, options: $1) } }
        } label: {
            ZStack {
                Text(pack.price).fontWeight(.semibold).monospacedDigit().opacity(app.credit.buying == pack.id ? 0 : 1)
                if app.credit.buying == pack.id { ProgressView() }
            }
            .frame(minHeight: 32)
        }
        .buttonStyle(.bordered) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(app.credit.buying != nil)
        .accessibilityLabel("Buy \(CreditStore.words(pack.credits)) credits for \(pack.price)")
    }

    private var waiting: some View {
        Section {
            Text("Apple has taken a payment that Tau has not added yet. It is not lost: the app keeps it and tries again.")
            Button("Try now") { Task { await app.credit.offerOpen() } }
            if let help = URL(string: "mailto:help@tau.new") { Link("Write to Tau", destination: help) }
        }
    }
}

/// Under a request that there was no credit for: first a way to add some, then a way to ask again.
struct CreditButton: View {
    @Environment(AppModel.self) private var app
    @State private var isOpen = false

    var body: some View {
        // A stack, because the page must stay open when the button under it changes.
        VStack {
            if app.credit.added == nil {
                Button("Add credit") { isOpen = true }
            } else {
                Button("Ask again") { app.agent.askAgain() }
            }
        }
        .buttonStyle(.bordered) // NATIVE
        .buttonBorderShape(.capsule)
        .sheet(isPresented: $isOpen) {
            NavigationStack {
                CreditScreen().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { isOpen = false } } }
            }
        }
    }
}
