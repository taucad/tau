import RevZeroCore
import SwiftUI

/// What was asked and what changed. Words only; the model shows the rest.
///
/// It lies over the whole model, which stays in sight and keeps changing behind the words.
struct ConversationPanel: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.isPanelBeside) private var isPanelBeside
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        let parts = parts
        // What goes on now is a part of its own, so nothing is hidden by calling a conversation empty that has none.
        Filled(pageFill(rows: UInt32(clamping: parts.count), isLooking: false), or: vacancy) {
            Talk(parts: parts, team: team, isLed: isLed, message: Bindable(app).messageToShow) {
                if let activity = app.activity(in: document.id) { LiveWork(log: isLed ? nil : app.agent.log) { ActivityRow(activity: activity, form: lineForm(line: .now, isLed: isLed)) } }
            }
        }
        // CUSTOM: a veil of the canvas, not glass, which would blur the model away. It leaves the words a contrast of at
        // least 4.5 to 1 over a black part in light and over a white one in dark.
        .background { Theme.canvas.opacity(isOpaque ? 0.96 : 0.6).ignoresSafeArea() }
        .opensSessions(of: team, in: app)
        .modifier(SessionDrawers(isInFront: isPanelBeside ? app.session == nil : !app.isAtSessions))
    }

    /// The model stays in sight behind the conversation, so these words stand where the first message will and not over it.
    private var vacancy: Vacancy {
        Vacancy("No conversation yet", symbol: "text.bubble", words: "\(ThisDevice.tap) the microphone and say what to change.", isOverModel: document.hasModel)
    }

    /// Everything that was said, and what goes on now in the order it will stand in once it is over.
    private var parts: [TalkPart] {
        let (chat, agent) = (document.about.chat.withoutOldProblems, app.agent)
        let unnamed = team?.unnamed(in: chat, and: agent.log, of: 0) ?? [:]
        let heard = team?.heard(in: chat) ?? [:]
        var parts = chat.flatMap { [TalkPart].message($0, by: agent.pen, in: team, place: 0, unnamed: unnamed[$0.id], heard: heard[$0.id]) }
        parts.add(
            agent.isWorking ? agent.pen : Pen.idle, in: team, place: 0, passed: agent.isWorking ? agent.log?.passed : nil, heard: heard[TalkPart.live],
            isWorking: app.activity(in: document.id) != nil
        )
        parts += agent.waiting.map { TalkPart(id: .init(message: $0.id, place: .words), content: .waiting($0), isPersons: true) }
        if let waits = team?.updatesWait, waits > 0, !agent.isWorking {
            parts.append(TalkPart(id: .init(message: TalkPart.queue, place: .note), content: .state(waits == 1 ? "1 update waits" : "\(waits) updates wait")))
        }
        if let matter = Matter.agent(of: app), matter.isFolded { parts.append(TalkPart(id: .init(message: TalkPart.trouble, place: .note), content: .matter(matter))) }
        // The card over the bar says the last problem, with what can be done about it.
        if agent.trouble != nil, let last = chat.last, last.role == .problem, last.text == agent.problem { parts.removeAll { $0.id == .init(message: last.id, place: .words) } }
        return parts.rows(isLed: isLed)
    }

    /// Sessions share the work. Then only signs of them stand between the messages (`line_form`), and what the assistant did
    /// beside that is under a long hold on its answer. An assistant that works alone has nobody else to show.
    private var isLed: Bool { team?.sessions(of: 0).isEmpty == false }

    private var team: Team? { app.agent.team.flatMap { $0.project == document.id ? $0 : nil } }
}

/// The way to all sessions. A dot says that a thread needs the person or failed.
struct SessionsButton: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        let waiting = team.counted
        Button {
            app.showSessions()
        } label: {
            // CUSTOM: the system's badge is red and has a number, and nothing is wrong here. Not a `Label`, because a bar
            // draws only the symbol of one and leaves the dot out.
            ZStack(alignment: .topTrailing) {
                Image(systemName: "checklist")
                if waiting > 0 { Circle().fill(Theme.warning).frame(width: 8, height: 8).offset(x: 3, y: -3) }
            }
        }
        .accessibilityLabel(team.word.titles)
        .accessibilityValue(waiting > 0 ? waiting == 1 ? "1 needs you" : "\(waiting) need you" : "")
    }
}
