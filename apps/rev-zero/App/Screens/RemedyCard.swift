import RevZeroCore
import SwiftUI

/// What went wrong, or that work stands still.
struct Matter {
    let words: String
    let trouble: Trouble
    /// The person put it away over the model.
    var isRead = false

    var isPause: Bool { trouble.cause == .paused }
    var remedy: Remedy { RevZeroCore.remedy(trouble: trouble) }

    /// Only to be read.
    static func told(_ words: String) -> Matter {
        Matter(words: words, trouble: Trouble(cause: .told, waits: false, isShared: false, isCleared: false, hasOther: false))
    }

    /// What keeps the assistant, or the project's agents, from going on.
    static func agent(of app: AppModel) -> Matter? {
        app.agent.trouble.map { Matter(words: app.agent.problem ?? "Work stands still here. What was done so far is kept.", trouble: $0, isRead: app.agent.isPutAway) }
    }
}

/// All of what went wrong, with the buttons that put it right. It stands over the bar in the conversation and in a thread,
/// and over the bar of a page that has no conversation yet, so no problem ever opens an alert (D545).
struct RemedyCard: View {
    let matter: Matter
    let dismiss: () -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var isAddingCredit = false

    var body: some View {
        let remedy = matter.remedy
        VStack(alignment: .leading, spacing: Theme.gap) {
            HStack(alignment: .top, spacing: 0) {
                said.padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                if remedy.isDismissible {
                    Button(action: dismiss) { Chip(symbol: "xmark", isQuiet: true) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Dismiss")
                        .accessibilityShowsLargeContentViewer { Label("Dismiss", systemImage: "xmark") }
                }
            }
            .padding(.trailing, remedy.isDismissible ? 4 - Theme.pad : 0)
            if let first = remedy.first {
                // Beside each other the words of two buttons would break in large text.
                let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: Theme.gap)) : AnyLayout(HStackLayout(spacing: Theme.gap))
                layout {
                    if let second = remedy.second {
                        Button { take(second) } label: { face(second) }.buttonStyle(.bordered) // NATIVE
                    }
                    Button { take(first) } label: { face(first, isMain: true) }
                        .buttonStyle(.borderedProminent) // NATIVE
                        .disabled(first == .signIn && app.account.isSigningIn)
                }
                .buttonBorderShape(.capsule)
                .padding(.bottom, 12)
            }
            if matter.trouble.waits, let model = app.agent.standIn {
                Button { app.agent.askHere() } label: {
                    Text("Ask \(app.models.name(of: model)) on this \(ThisDevice.name)").styled(.action).frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .padding(.bottom, 12)
            }
        }
        .surface(.talk)
        .padding(.horizontal, Theme.pad)
        .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
        .overlay { RoundedRectangle(cornerRadius: Theme.cardRadius).strokeBorder(Theme.line) }
        .accessibilityElement(children: .contain)
        .sheet(isPresented: $isAddingCredit) { // NATIVE
            NavigationStack {
                CreditPage().page("Credit").closes { isAddingCredit = false }
            }
            .environment(app)
        }
    }

    private var said: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if matter.isPause {
                Image(systemName: "pause.fill").mark(beside: .words).accessibilityHidden(true)
            } else if !matter.trouble.isCleared {
                Image(systemName: "exclamationmark.triangle.fill").warningSign(beside: .words).accessibilityLabel("Problem")
            }
            VStack(alignment: .leading, spacing: 2) {
                if matter.isPause { Text("Paused").styled(.heading) }
                Text(words).styled(matter.isPause ? .detail : .words).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var words: String {
        guard matter.trouble.isCleared else { return matter.words }
        let next = matter.trouble.waits ? " Resume to go on." : ""
        return (matter.trouble.cause == .noCredit ? "Credit was added." : "You are signed in now.") + next
    }

    private func face(_ step: RemedyStep, isMain: Bool = false) -> some View {
        Text(title(of: step)).styled(.action, isMain ? .filled : .usual).frame(maxWidth: .infinity, minHeight: 32)
    }

    private func title(of step: RemedyStep) -> String {
        switch step {
        case .signIn: "Sign in"
        case .addCredit: "Add credit"
        case .otherModel: "Try \(app.agent.alternative.map(app.models.name(of:)) ?? "another model")"
        case .mend: "Fix it"
        case .resume: "Resume"
        }
    }

    private func take(_ step: RemedyStep) {
        switch step {
        case .signIn: Task { await app.signIn() }
        case .addCredit: isAddingCredit = true
        case .otherModel: app.agent.retry()
        case .mend: app.agent.send("The model does not build. Put it right, and keep everything else as it is.")
        case .resume: app.agent.goOn()
        }
    }
}
