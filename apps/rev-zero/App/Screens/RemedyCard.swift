import RevZeroCore
import SwiftUI

/// What went wrong, or that the app left work in the middle.
struct Matter {
    let words: String
    let trouble: Trouble
    /// The thread whose own matter it is. `nil` for what the main conversation or the whole project has.
    var thread: TeamMember?
    /// The person put it away over the model.
    var isRead = false
    /// It left its place over the bar and stands in the conversation.
    var isFolded = false
    /// What there is to say about the credit that it waits for. `nil` while none has come.
    var topUp: TopUpWords?

    /// All that is said when there is room for a line or two.
    var headline: String {
        if let topUp { return topUp.heading }
        return trouble.isCleared ? "You are signed in now." : words
    }
    /// The sentences under a heading, or what stands alone.
    var body: String {
        if let topUp { return topUp.detail + (trouble.isCleared && trouble.waits ? " Resume, and the work goes on from there." : "") }
        return trouble.isCleared ? "You are signed in now." + (trouble.waits ? " Resume to go on." : "") : words
    }
    var whole: String { hasHeading ? "\(headline). \(body)" : body }
    var hasHeading: Bool { topUp != nil }
    /// `nil` for the offer to go on, where nothing is wrong.
    var sign: MatterSign? {
        if let topUp { return topUp.sign }
        return trouble.cause == .paused ? nil : trouble.isCleared ? .done : .problem
    }
    var remedy: Remedy { RevZeroCore.remedy(trouble: trouble) }

    /// Only to be read.
    static func told(_ words: String) -> Matter {
        Matter(words: words, trouble: Trouble(cause: .told, waits: false, isShared: false, isCleared: false, isComing: false, hasOther: false))
    }

    /// What keeps the assistant, or the project's agents, from going on.
    static func agent(of app: AppModel) -> Matter? {
        app.agent.trouble.map { Matter(words: app.agent.problem ?? "Work stands still here. What was done so far is kept.", trouble: $0, isRead: app.agent.isPutAway,
            isFolded: app.agent.isFolded, topUp: app.agent.needsCredit ? TopUpWords(app.credit) : nil
        ) }
    }

    /// What there is to say in a thread: first what holds the whole project, then why its own work failed.
    static func thread(_ member: TeamMember, of team: Team, in app: AppModel) -> Matter? {
        // The offer to go on with everything stands in the main conversation alone.
        if let all = agent(of: app), all.trouble.cause != .paused, all.trouble.isShared || [.signedOut, .noCredit].contains(all.trouble.cause) { return all }
        guard let failure = member.trouble, failure.waits != true || team.standing(of: member) == .open(status: .failed), !team.isAtWork(member.id) else { return nil }
        let (isCleared, isComing) = switch failure.reason {
        case .signedOut: (app.account.isSignedIn, false)
        case .noCredit: (app.credit.topUp == .enough, app.credit.topUp == .coming)
        default: (false, false)
        }
        return Matter(words: failure.words, trouble: failure.trouble(isCleared: isCleared, isComing: isComing), thread: member, isFolded: member.isFolded)
    }

    /// The person has put it away.
    func putAway(in app: AppModel) {
        guard let thread else { return app.agent.fold() }
        app.agent.team?.fold(thread)
    }
}

/// What a matter is, at a glance.
enum MatterSign {
    case problem, waiting, coming, done

    @ViewBuilder func mark(beside role: TextRole) -> some View {
        switch self {
        case .problem: Image(systemName: "exclamationmark.triangle.fill").warningSign(beside: role).accessibilityLabel("Problem")
        case .waiting: Image(systemName: "clock").mark(beside: role).accessibilityHidden(true)
        case .coming: Wheel(size: .small, role: role).accessibilityHidden(true)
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
            (heading, sign) = ("Top-up waits for approval", .waiting)
            detail = "It shows here when it was approved and the credit has arrived."
        case .coming:
            (heading, sign) = ("Top-up on its way", .coming)
            detail = "Apple has taken the payment, and Tau is adding the credit. It shows here when it has arrived."
        case .short:
            (heading, sign) = ("Not enough credit yet", .problem)
            detail = credit.owed > 0 ? "\(Text.credits(credit.owed)) credits are still owed."
                : [has, refusal.needs.map { "To go on, \(Text.credits($0)) are needed." }].compactMap(\.self).joined(separator: " ")
        case .enough:
            (heading, sign) = (refusal.added > 0 ? "\(Text.credits(refusal.added)) credits added" : "Enough credit", .done)
            detail = has ?? ""
        }
    }
}

/// All of what went wrong, with the buttons that put it right. It stands over the bar in the conversation and in a thread,
/// and over the bar of a page that has no conversation yet, so no problem ever opens an alert (D545).
struct RemedyCard: View {
    let matter: Matter
    /// `nil` where it stands in the conversation and cannot be put away any further.
    let dismiss: (() -> Void)?
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var isAddingCredit = false
    @State private var isChoosing = false

    var body: some View {
        let remedy = matter.remedy
        NoticeCard(dismiss: remedy.isDismissible ? dismiss : nil) {
            said
        } below: {
            if let first = remedy.first {
                // The words of a button never break, so where they have no room beside each other they stand one over the other.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.gap) { buttons(first, remedy.second, isBeside: true) }
                    VStack(spacing: Theme.gap) { buttons(first, remedy.second) }
                }
                .buttonBorderShape(.capsule)
            }
            if matter.thread == nil, matter.trouble.waits, let model = app.agent.standIn {
                Button { app.agent.askHere() } label: {
                    Text("Ask \(app.models.name(of: model)) on this \(ThisDevice.name)").styled(.action).frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
            }
        }
        .surface(.talk)
        .sensoryFeedback(.success, trigger: matter.trouble.isCleared) { !$0 && $1 }
        .onChange(of: matter.headline) { if matter.topUp != nil { AccessibilityNotification.Announcement(matter.whole).post() } }
        // It was opened to add credit for this, and the card says what came of it.
        .onChange(of: app.credit.topUp) { if app.credit.topUp == .enough { isAddingCredit = false } }
        .sheet(isPresented: $isAddingCredit) { // NATIVE
            NavigationStack {
                CreditPage().page("Credit").closes { isAddingCredit = false }
            }
            .environment(app)
        }
        .sheet(isPresented: $isChoosing) { // NATIVE
            ModelChooser(project: app.document?.id, recipient: recipient, scope: scope, picked: goOn) { isChoosing = false }.environment(app)
        }
    }

    @ViewBuilder private func buttons(_ first: RemedyStep, _ second: RemedyStep?, isBeside: Bool = false) -> some View {
        if let second { Button { take(second) } label: { face(second, isBeside: isBeside) }.buttonStyle(.bordered) } // NATIVE
        Button { take(first) } label: { face(first, isMain: true, isBeside: isBeside) }
            .buttonStyle(.borderedProminent) // NATIVE
            .disabled(first == .signIn && app.account.isSigningIn || first == .checkCredit && app.credit.isLooking)
    }

    /// Whom another model is chosen for: whoever this one follows.
    private var scope: SwitchScope {
        app.agent.team?.modelNow(of: matter.thread).remedy ?? choiceNow(project: app.models.choices(app.content.pack, in: app.document?.about), thread: threadChoiceInitial()).remedy
    }
    private var recipient: AgentBar.Recipient? {
        guard scope == .one, let thread = matter.thread, let team = app.agent.team else { return nil }
        return .init(team: team, session: thread)
    }

    /// The work of this conversation goes on, and after another model was picked also that of the threads which wait for one.
    private func goOn() {
        resume()
        app.agent.team?.goOnElsewhere(but: matter.thread)
    }

    private func resume() { if let thread = matter.thread { app.agent.team?.say("Go on.", to: thread.id) } else { app.agent.goOn() } }

    private var said: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            matter.sign?.mark(beside: .words)
            VStack(alignment: .leading, spacing: 2) {
                if matter.hasHeading { Text(matter.headline).styled(.heading) }
                Text(matter.body).styled(matter.hasHeading ? .detail : .words).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// Beside another one the longer words take more than half of the row, and are not cut short.
    private func face(_ step: RemedyStep, isMain: Bool = false, isBeside: Bool) -> some View {
        Text(title(of: step)).styled(.action, isMain ? .filled : .usual).lineLimit(1).fixedSize(horizontal: isBeside, vertical: false).frame(maxWidth: .infinity, minHeight: 32)
    }

    private func title(of step: RemedyStep) -> String {
        switch step {
        case .signIn: "Sign in"
        case .addCredit: "Add credit"
        case .checkCredit: "Check again"
        case .otherModel: "Change model" + whom
        case .mend: "Fix it"
        case .resume: matter.trouble.cause == .paused ? "Go on" : "Resume"
        }
    }

    /// Nothing where there is only one to choose for.
    private var whom: String {
        guard let team = app.agent.team, !team.threads.isEmpty else { return "" }
        return switch scope {
        case .one: ""
        // A card stands for one that has failed, which no new thread has.
        case .started: " for new \(team.word.many)"
        case .project: " for the coordinator"
        case .all: " for all \(team.word.many)"
        }
    }

    private func take(_ step: RemedyStep) {
        switch step {
        case .signIn: Task { await app.signIn() }
        case .addCredit: isAddingCredit = true
        case .checkCredit: Task { await app.credit.check() }
        case .otherModel: isChoosing = true
        case .mend: app.agent.send("The model does not build. Put it right, and keep everything else as it is.")
        case .resume: resume()
        }
    }
}
