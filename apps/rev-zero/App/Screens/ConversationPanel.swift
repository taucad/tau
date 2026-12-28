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

/// The way to all sessions. A dot says that one of them waits for the person.
struct SessionsButton: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        let waiting = team.members.count { team.state(of: $0) == .waitingOnYou }
        Button {
            app.path = []
            app.showsSessions = true
        } label: {
            Label {
                Text(team.word.titles)
            } icon: {
                Image(systemName: "checklist")
                    // CUSTOM: the system's badge is red and has a number, and nothing is wrong here.
                    .overlay(alignment: .topTrailing) {
                        if waiting > 0 { Circle().fill(Theme.warning).frame(width: 8, height: 8).offset(x: 3, y: -3) }
                    }
            }
        }
        .accessibilityLabel(team.word.titles)
        .accessibilityValue(waiting > 0 ? "\(waiting) waiting on you" : "")
    }
}
