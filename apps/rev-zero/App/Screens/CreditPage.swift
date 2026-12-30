import RevZeroCore
import StoreKit
import SwiftUI

/// How much credit is left, and more of it to buy.
struct CreditPage: View {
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
                    Text("Credit is kept with your Tau account.").styled(.words, .back)
                    SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                }
            }
        }
        .task(id: app.account.isSignedIn) { await credit.load() }
        .onAppear { app.showsCredit = true }
        .onDisappear { app.showsCredit = false }
    }

    private var balance: some View {
        Section("Credits left") {
            Text(app.credit.left.map(Text.credits) ?? "Tau cannot say just now")
                .styled(app.credit.left == nil ? .words : .figure)
                .contentTransition(.numericText())
            if app.credit.owed > 0 { LabeledContent("Owed", value: Text.credits(app.credit.owed)) }
            if let added = app.credit.added { Label("\(Text.credits(added)) credits added", systemImage: "checkmark.circle") }
        }
    }

    private var packs: some View {
        Section {
            if app.credit.packs.isEmpty {
                Text(app.credit.problem ?? "There is nothing to buy just now.").styled(.words, .back)
                Button("Try again") { Task { await app.credit.load() } }
            } else {
                ForEach(app.credit.packs) { pack in row(pack) }
                if let problem = app.credit.problem ?? app.credit.notice { Text(problem).styled(.words, .back) }
            }
        } header: {
            Text("Add credit")
        } footer: {
            Text("Each answer of the assistant uses some credit. A stronger model or more effort uses more. Bought credit does not expire while your account is open.").footnote()
        }
    }

    // CUSTOM: StoreKit's own row takes its words from the store, and cannot show how much credit Tau gives for it.
    private func row(_ pack: CreditStore.Pack) -> some View {
        let name = Text("\(Text.credits(pack.credits)) credits").monospacedDigit()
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
                Text(pack.price).monospacedDigit().styled(.action).opacity(app.credit.buying == pack.id ? 0 : 1)
                if app.credit.buying == pack.id { ProgressView() }
            }
            .frame(minHeight: 32)
        }
        .buttonStyle(.bordered) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(app.credit.buying != nil)
        .accessibilityLabel("Buy \(Text.credits(pack.credits)) credits for \(pack.price)")
    }

    private var waiting: some View {
        Section {
            Text("Apple has taken a payment that Tau has not added yet. It is not lost: the app keeps it and tries again.")
            Button("Try now") { Task { await app.credit.offerOpen() } }
            if let help = AboutPage.mail(subject: "A purchase in Rev0", body: "") { Link("Write to Tau", destination: help) }
        }
    }
}

extension Text {
    /// An amount of credit.
    static func credits(_ atoms: Int64) -> String {
        switch creditShown(atoms: atoms) {
        case .little: "Less than 1"
        case .whole(let credits): credits.formatted()
        }
    }
}
