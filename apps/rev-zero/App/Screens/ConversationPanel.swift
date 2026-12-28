import SwiftUI

/// What was asked and what changed. Words only; the model shows the rest.
///
/// It lies over the whole model, which stays in sight and keeps changing behind the words.
struct ConversationPanel: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        ScrollViewReader { list in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Theme.gap) {
                    let unnamed = team?.unnamed(in: document.project.chat, and: app.agent.log, of: 0) ?? [:]
                    ForEach(document.project.chat) { entry in
                        ChatLine(entry: entry, team: team, unnamed: unnamed[entry.id])
                    }
                    // What goes on now, in the order it will stand in once it is over.
                    let traffic = team?.traffic(app.agent.isWorking ? app.agent.log?.passed : nil, of: 0) ?? Traffic()
                    if isAnswering || !traffic.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            if let team, !traffic.from.isEmpty { ArcRow(team: team, passed: traffic.from, side: .above) }
                            if isAnswering { Text(LocalizedStringKey(app.agent.reply)).bubble(Theme.assistantBubble) }
                            if let team, !traffic.to.isEmpty { ArcRow(team: team, passed: traffic.to, side: .below) }
                        }
                    }
                    if let activity = app.activity(in: document.id) {
                        LiveWork(log: app.agent.log) { ActivityRow(activity: activity) }
                    }
                    ForEach(app.agent.waiting) { WaitingMessage(message: $0) }
                }
                .padding(Theme.pad)
                // A line of words stays short enough to read on an iPad.
                .frame(maxWidth: Theme.barWidth)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            // CUSTOM: a veil of the canvas, not glass, which would blur the model away. It leaves the words a contrast of at
            // least 4.5 to 1 over a black part in light and over a white one in dark.
            .background { Theme.canvas.opacity(isOpaque ? 0.96 : 0.6).ignoresSafeArea() }
            .safeAreaBar(edge: .top, alignment: .trailing, spacing: 0) { // NATIVE: blurs the messages that scroll beneath
                // Alone, the assistant has no sessions to show.
                if let team, !document.project.chat.isEmpty, !team.sessions(of: 0).isEmpty {
                    HStack(spacing: 8) {
                        // While the assistant works, its own bar has a stop for everything.
                        if team.isMoving, !app.agent.isWorking {
                            Button(action: app.agent.stop) { Label("Stop all", systemImage: "stop.fill").modifier(SmallLabel()) }
                                .buttonStyle(.glass) // NATIVE
                                .accessibilityShowsLargeContentViewer()
                        }
                        SessionsButton(team: team)
                    }
                    .padding(.horizontal, Theme.pad).padding(.top, 4)
                    // Larger than this they would cover what was said; a long hold shows them large.
                    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                }
            }
            .task(id: app.messageToShow) {
                // A long message is read from its start.
                guard let message = app.messageToShow else { return }
                list.scrollTo(message, anchor: .top)
                app.messageToShow = nil
            }
            .opensSessions(of: team, in: app)
            .modifier(SessionDrawers(isInFront: app.path.isEmpty))
            .overlay {
                if isUntouched {
                    ContentUnavailableView("No conversation yet", systemImage: "text.bubble", description: Text("Tap the microphone and say what to change."))
                }
            }
        }
    }

    /// Nothing was said, and nothing goes on that the list shows.
    private var isUntouched: Bool {
        document.project.chat.isEmpty && !isAnswering && app.agent.waiting.isEmpty && app.activity(in: document.id) == nil
    }
    private var isAnswering: Bool { app.agent.isWorking && !app.agent.reply.isEmpty }
    private var team: Team? { app.agent.team.flatMap { $0.project == document.id ? $0 : nil } }
}

/// The way to all sessions, with how many of them wait for the person.
private struct SessionsButton: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        let waiting = team.members.count { team.state(of: $0) == .waitingOnYou }
        Button {
            app.path = []
            app.showsSessions = true
        } label: {
            Label(waiting > 0 ? "\(waiting) waiting on you" : "Sessions", systemImage: waiting > 0 ? "questionmark.bubble" : "list.bullet.indent")
                .modifier(SmallLabel())
        }
        .buttonStyle(.glass) // NATIVE
        .accessibilityShowsLargeContentViewer()
        .accessibilityLabel(waiting > 0 ? "Sessions, \(waiting) waiting on you" : "Sessions")
    }
}

/// The words on a small button over the conversation.
private struct SmallLabel: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.footnote.weight(.medium))
            .lineLimit(1)
            .padding(.horizontal, 6)
            .frame(minHeight: 28)
    }
}

/// One thing that was said, by the person, the assistant or the app.
struct ChatLine: View {
    let entry: ChatEntry
    var team: Team?
    /// The session it is said in. `0` is the project's own conversation.
    var place: UInt32 = 0
    /// Sessions of this answer that nothing was written down of.
    var unnamed: [Passed]?
    /// The tasks of the session, when they last changed in this turn.
    var tasks: [SessionTask] = []

    var body: some View {
        let traffic = team?.traffic((entry.work?.passed ?? []) + (unnamed ?? []), of: place) ?? Traffic()
        VStack(alignment: .leading, spacing: 6) {
            if entry.role != .person {
                work
                if !tasks.isEmpty { TasksCard(tasks: tasks) }
            }
            VStack(alignment: .leading, spacing: 0) {
                // Under what the person asked, when nothing was said to it.
                if let team, !traffic.from.isEmpty, entry.role != .person { ArcRow(team: team, passed: traffic.from, side: .above) }
                if entry.role == .assistant { Answer(entry: entry) } else { bubble }
                if let team, entry.role != .person, !traffic.to.isEmpty { ArcRow(team: team, passed: traffic.to, side: .below) }
            }
            if let count = entry.pictures {
                Label(count == 1 ? "1 picture" : "\(count) pictures", systemImage: "photo")
                    .font(.caption).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
            if entry.role == .person {
                work
                if let team, case let all = traffic.from + traffic.to, !all.isEmpty { ArcRow(team: team, passed: all, side: .below) }
                if !tasks.isEmpty { TasksCard(tasks: tasks) }
            }
            if let team, !traffic.beside.isEmpty { TrafficLine(team: team, passed: traffic.beside) }
        }
    }

    @ViewBuilder private var work: some View {
        if let work = entry.work, !work.steps.isEmpty { WorkLine(log: work) }
    }

    @ViewBuilder private var bubble: some View {
        if entry.role == .person {
            Text(entry.text)
                .filled(Theme.personBubble)
                .contextMenu { // NATIVE
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = entry.text }
                }
                .placed(at: .trailing)
        } else {
            Label { Text(entry.text) } icon: { Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.warning) }
                .font(.callout)
                .bubble(Theme.assistantBubble)
        }
    }
}

extension View {
    /// The shape behind everything that is said. The person's stands at the right, all others at the left.
    // CUSTOM: the system has no message bubble.
    fileprivate func bubble(_ colour: Color) -> some View { filled(colour).placed(at: .leading) }

    /// The bubble alone, without the empty room beside it. A menu goes on this, so that a long hold lifts the bubble itself.
    fileprivate func filled(_ colour: Color) -> some View {
        padding(.horizontal, 14).padding(.vertical, 10)
            .background(colour, in: .rect(cornerRadius: 20))
            .contentShape([.interaction, .contextMenuPreview], .rect(cornerRadius: 20))
    }

    fileprivate func placed(at side: Alignment) -> some View {
        frame(maxWidth: .infinity, alignment: side)
            .padding(side == .trailing ? .leading : .trailing, side == .trailing ? 48 : 16)
    }
}

/// A finished answer. A long hold on it says what wrote it, and copies or reports it.
private struct Answer: View {
    let entry: ChatEntry
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    var body: some View {
        Text(LocalizedStringKey(entry.text))
            .filled(Theme.assistantBubble)
            .contextMenu { // NATIVE
                Section(author) {
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = entry.text.withoutSessionLinks }
                    if let version = entry.version, app.agent.document?.project.chat.contains(where: { $0.id == entry.id }) == true {
                        Button("Show the model as it was", systemImage: Panel.history.symbol) { app.look(at: version) }.disabled(app.agent.isAtWork)
                    }
                    Button("Report", systemImage: "flag", action: report)
                }
            }
            .placed(at: .leading)
    }

    /// Tells Tau about an answer that is wrong or offensive, in a mail the person reads and sends. App Review asks for a
    /// way to do this (1.2).
    private func report() {
        guard let mail = AboutPage.mail(
            subject: AboutPage.report, body: "What is wrong with it?\n\n\n\n\(author). The answer:\n\(entry.text.prefix(4000))"
        ) else { return }
        openURL(mail) { isOpened in
            if !isOpened { app.problem = "No mail app is set up here. Write to \(AboutPage.address)." }
        }
    }

    private var author: String {
        switch entry.author {
        case nil: "Model not recorded"
        case ChatEntry.app: "Answered by Rev0 itself"
        case ChatEntry.voice: "Spoken by \(Sending.voiceRecipient)’s voice model"
        case let model?: "Answered by \(app.models.name(of: model))"
        }
    }
}
