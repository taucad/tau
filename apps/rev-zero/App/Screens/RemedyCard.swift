import RevZeroCore
import SwiftUI

/// What went wrong, or that work stands still.
struct Matter {
    let words: String
    let trouble: Trouble
    /// The person put it away over the model.
    var isRead = false
    /// What there is to say about the credit that it waits for. `nil` while none has come.
    var topUp: TopUpWords?

    var isPause: Bool { trouble.cause == .paused }
    /// All that is said when there is room for a line or two.
    var headline: String {
        if let topUp { return topUp.heading }
        return isPause ? "Paused" : trouble.isCleared ? "You are signed in now." : words
    }
    /// The sentences under a heading, or what stands alone.
    var body: String {
        if let topUp { return topUp.detail + (trouble.isCleared && trouble.waits ? " Resume, and the work goes on where it stopped." : "") }
        return trouble.isCleared ? "You are signed in now." + (trouble.waits ? " Resume to go on." : "") : words
    }
    var whole: String { hasHeading ? "\(headline). \(body)" : body }
    var hasHeading: Bool { isPause || topUp != nil }
    var sign: MatterSign {
        if let topUp { return topUp.sign }
        return isPause ? .paused : trouble.isCleared ? .done : .problem
    }
    var remedy: Remedy { RevZeroCore.remedy(trouble: trouble) }

    /// Only to be read.
    static func told(_ words: String) -> Matter {
        Matter(words: words, trouble: Trouble(cause: .told, waits: false, isShared: false, isCleared: false, isComing: false, hasOther: false))
    }

    /// What keeps the assistant, or the project's agents, from going on.
    static func agent(of app: AppModel) -> Matter? {
        app.agent.trouble.map { Matter(words: app.agent.problem ?? "Work stands still here. What was done so far is kept.", trouble: $0, isRead: app.agent.isPutAway,
            topUp: app.agent.needsCredit ? TopUpWords(app.credit) : nil
        ) }
    }
}

/// What a matter is, at a glance.
enum MatterSign {
    case problem, paused, waiting, coming, done

    @ViewBuilder func mark(beside role: TextRole) -> some View {
        switch self {
        case .problem: Image(systemName: "exclamationmark.triangle.fill").warningSign(beside: role).accessibilityLabel("Problem")
        case .paused: Image(systemName: "pause.fill").mark(beside: role).accessibilityHidden(true)
        case .waiting: Image(systemName: "clock").mark(beside: role).accessibilityHidden(true)
        case .coming: ProgressView().controlSize(.small).accessibilityHidden(true) // NATIVE
        case .done: Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.taskMark).styled(role).accessibilityHidden(true)
        }
    }
}

/// How far the credit is that a refused request waits for, in words. The core says which it is (`top_up`, D581).
struct TopUpWords {
    let heading: String
    let detail: String
    let sign: MatterSign

    /// `nil` while nothing has come.
    init?(_ credit: CreditStore) {
        guard let refusal = credit.refusal else { return nil }
        let has = refusal.left.map { "You have \(Text.credits($0).lowercased()) credits now." }
        switch credit.topUp {
        case .missing: return nil
        case .asked:
            (heading, sign) = ("Your top-up waits for approval", .waiting)
            detail = "It shows here when it was approved and the credit has arrived."
        case .coming:
            (heading, sign) = ("Your top-up is on its way", .coming)
            detail = "Apple has taken the payment, and Tau is adding the credit. It shows here when it has arrived."
        case .short:
            (heading, sign) = ("Your top-up is not enough yet", .problem)
            detail = credit.owed > 0 ? "\(Text.credits(credit.owed)) credits are still owed."
                : [has, refusal.needs.map { "To go on, \(Text.credits($0)) are needed." }].compactMap(\.self).joined(separator: " ")
        case .enough:
            (heading, sign) = (refusal.added > 0 ? "\(Text.credits(refusal.added)) credits added" : "You have enough credit again", .done)
            detail = has ?? "Tau has added them to your account."
        }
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
                        .disabled(first == .signIn && app.account.isSigningIn || first == .checkCredit && app.credit.isLooking)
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
        .sensoryFeedback(.success, trigger: matter.trouble.isCleared) { !$0 && $1 }
        .onChange(of: matter.headline) { if matter.topUp != nil { AccessibilityNotification.Announcement(matter.whole).post() } }
        // It was opened to add credit for this, and the card says what came of it.
        .onChange(of: app.credit.topUp) { if app.credit.topUp == .enough { isAddingCredit = false } }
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
            matter.sign.mark(beside: .words)
            VStack(alignment: .leading, spacing: 2) {
                if matter.hasHeading { Text(matter.headline).styled(.heading) }
                Text(matter.body).styled(matter.hasHeading ? .detail : .words).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func face(_ step: RemedyStep, isMain: Bool = false) -> some View {
        Text(title(of: step)).styled(.action, isMain ? .filled : .usual).frame(maxWidth: .infinity, minHeight: 32)
    }

    private func title(of step: RemedyStep) -> String {
        switch step {
        case .signIn: "Sign in"
        case .addCredit: "Add credit"
        case .checkCredit: "Check again"
        case .otherModel: "Try \(app.agent.alternative.map(app.models.name(of:)) ?? "another model")"
        case .mend: "Fix it"
        case .resume: "Resume"
        }
    }

    private func take(_ step: RemedyStep) {
        switch step {
        case .signIn: Task { await app.signIn() }
        case .addCredit: isAddingCredit = true
        case .checkCredit: Task { await app.credit.check() }
        case .otherModel: app.agent.retry()
        case .mend: app.agent.send("The model does not build. Put it right, and keep everything else as it is.")
        case .resume: app.agent.goOn()
        }
    }
}
