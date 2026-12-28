import SwiftUI

/// What was asked and what changed. Words only; the model shows the rest.
///
/// It lies over the whole model, which stays in sight and keeps changing behind the words.
struct ConversationPanel: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        Talk(parts: parts, team: team, message: Bindable(app).messageToShow) {
            if let activity = app.activity(in: document.id) { LiveWork(log: app.agent.log) { ActivityRow(activity: activity) } }
        }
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
        .opensSessions(of: team, in: app)
        .modifier(SessionDrawers(isInFront: app.path.isEmpty))
        .overlay {
            // Nothing was said, and nothing goes on that the list shows.
            if parts.isEmpty {
                ContentUnavailableView("No conversation yet", systemImage: "text.bubble", description: Text("Tap the microphone and say what to change."))
            }
        }
    }

    /// Everything that was said, and what goes on now in the order it will stand in once it is over.
    private var parts: [TalkPart] {
        let (chat, agent) = (document.project.chat, app.agent)
        let unnamed = team?.unnamed(in: chat, and: agent.log, of: 0) ?? [:]
        let heard = team?.heard(in: chat) ?? [:]
        var parts = chat.flatMap { [TalkPart].message($0, in: team, place: 0, unnamed: unnamed[$0.id], heard: heard[$0.id]) }
        let (passed, answer) = agent.isWorking ? (agent.log?.passed, agent.reply) : (nil, "")
        parts.add(
            (answer.isEmpty ? team?.traffic(passed, of: 0) : team?.traffic(passed, of: 0, saying: answer, after: heard[TalkPart.live] ?? [])) ?? Traffic(),
            answer: answer,
            isWorking: app.activity(in: document.id) != nil
        )
        parts += agent.waiting.map { TalkPart(id: .init(message: $0.id, place: .words), content: .waiting($0), isPersons: true) }
        return parts.joined
    }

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
            Label(waiting > 0 ? "\(waiting) waiting on you" : team.word.titles, systemImage: waiting > 0 ? "questionmark.bubble" : "list.bullet.indent")
                .modifier(SmallLabel())
        }
        .buttonStyle(.glass) // NATIVE
        .accessibilityShowsLargeContentViewer()
        .accessibilityLabel(waiting > 0 ? "\(team.word.titles), \(waiting) waiting on you" : team.word.titles)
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
