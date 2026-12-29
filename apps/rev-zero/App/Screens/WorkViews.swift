import RevZeroCore
import SwiftUI

/// Words with a mark before them. Every list of what is done, goes on or waits uses this, so that the words of all rows
/// begin at one line whatever stands before them.
struct Marked<Mark: View, Words: View>: View {
    @ViewBuilder let mark: () -> Mark
    @ViewBuilder let words: () -> Words
    /// As high as a line of the words, so that the mark stands beside the first one.
    @ScaledMetric(relativeTo: .callout) private var side = Theme.talk.mark

    var body: some View {
        HStack(alignment: .top, spacing: Theme.talk.markWords) {
            mark().frame(width: side, height: side)
            words()
            Spacer(minLength: 0)
        }
    }
}

/// What was done before an answer, in one line. A tap opens all of it.
struct WorkLine: View {
    let log: WorkLog
    @Environment(AppModel.self) private var app

    var body: some View {
        Button { app.drawer = .work(log) } label: {
            HStack(spacing: 4) {
                Text(log.title + (log.steps.count == 1 ? ", 1 step" : ", \(log.steps.count) steps"))
                Image(systemName: "chevron.right").mark(beside: .detail)
                Spacer(minLength: 0)
            }
            .quietLine()
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows every step")
    }
}

/// The work that goes on: the last steps, and what is done now.
struct LiveWork<Now: View>: View {
    let log: WorkLog?
    @ViewBuilder let now: () -> Now
    @Environment(AppModel.self) private var app

    /// More would push what was said off the screen.
    private static var most: Int { 4 }

    var body: some View {
        // The one that goes on is what `now` says.
        let steps = log?.steps.filter { $0.end != nil } ?? []
        if let log, !steps.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                if steps.count > Self.most {
                    Button { app.drawer = .work(log) } label: {
                        Marked { Color.clear } words: {
                            HStack(spacing: 4) {
                                Text(steps.count == Self.most + 1 ? "1 earlier step" : "\(steps.count - Self.most) earlier steps")
                                Image(systemName: "chevron.right").mark(beside: .detail)
                            }
                        }
                        .styled(.detail)
                        // Room for the finger, without moving the rows apart: 44 with the line of 20.
                        .contentShape(Rectangle().inset(by: -12))
                    }
                    .buttonStyle(.plain)
                    // Small words are nearer to the edge and to the steps they belong to than one step is to the next.
                    .padding(.top, -4)
                    .padding(.bottom, -6)
                }
                let shown = steps.suffix(Self.most)
                let seen = shown.last { $0.picture != nil }?.id
                ForEach(shown) { StepRow(step: $0, showsPicture: $0.id == seen) }
                now()
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: .rect(cornerRadius: Theme.talk.bubbleRadius))
            .overlay { RoundedRectangle(cornerRadius: Theme.talk.bubbleRadius).strokeBorder(Theme.line) }
            .animation(Theme.quick, value: steps.count)
        } else {
            now()
        }
    }
}

/// One step: what was done, and what was seen. In the drawer a tap on it leads on: to the session it is about, or to what
/// exactly was said, saved or written, which nobody has to read past to see the next step.
private struct StepRow: View {
    let step: WorkStep
    let showsPicture: Bool
    var leadsOn = false
    @Environment(AppModel.self) private var app
    @State private var isOpen = false

    var body: some View {
        let session = leadsOn ? session : nil
        let more = leadsOn ? step.more : nil
        Marked {
            Image(systemName: step.failed == true ? "exclamationmark.triangle" : step.end == nil ? "ellipsis" : "checkmark")
                .styled(.detail, step.failed == true ? .problem : .usual)
                .accessibilityLabel(step.failed == true ? "Did not work" : step.end == nil ? "At work on it" : "Done")
        } words: {
            VStack(alignment: .leading, spacing: 6) {
                if more != nil {
                    Button { withAnimation(Theme.quick) { isOpen.toggle() } } label: { title("chevron.right", turned: isOpen) }
                        .buttonStyle(.plain)
                        .accessibilityValue(isOpen ? "Open" : "Closed")
                } else if let session {
                    Button { app.open(session) } label: { title("chevron.right") }
                        .buttonStyle(.plain)
                        .accessibilityHint("Opens it")
                } else {
                    title(nil)
                }
                if isOpen, let more { detail(more, session) }
                if showsPicture, let picture = step.picture { StepPicture(name: picture, sight: step.sight) }
            }
        }
        .surface(.talk)
    }

    private func title(_ symbol: String?, turned: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(step.title).styled(.words).multilineTextAlignment(.leading)
            if let symbol { Image(systemName: symbol).mark(beside: .words).rotationEffect(.degrees(turned ? 90 : 0)).accessibilityHidden(true) }
        }
        // Room for the finger, without moving the rows apart.
        .contentShape(Rectangle().inset(by: -12))
    }

    private func detail(_ more: String, _ session: TeamMember?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if step.isCode == true {
                Text(more).monospaced().styled(.detail)
            } else {
                Text(more.withoutSessionLinks).styled(.detail)
            }
            if let session {
                Button("Open \(session.title)") { app.open(session) }
                    .buttonStyle(.plain)
                    .styled(.action)
                    .frame(minHeight: Theme.target)
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .transition(.opacity)
    }

    /// Steps from before the app wrote down whom they are about have only its name.
    private var session: TeamMember? {
        guard let team = app.agent.team, step.failed != true else { return nil }
        if let id = step.session { return team.session(numbered: id) }
        return team.members.first { !$0.title.isEmpty && step.title.hasSuffix("“\($0.title)”") && step.more == nil }
    }
}

/// What the agent saw. An old one may be gone. A tap shows the model as it was then, from the same side.
private struct StepPicture: View {
    let name: UUID
    let sight: Vantage?
    @Environment(AppModel.self) private var app
    @State private var picture: UIImage?
    @State private var isGone = false

    var body: some View {
        Group {
            if let picture {
                let image = Image(uiImage: picture).resizable().scaledToFit().clipShape(.rect(cornerRadius: Theme.pictureRadius))
                // While the assistant works the screen stays with what it works on.
                if let sight, !app.agent.isAtWork {
                    Button { app.look(like: sight) } label: { image }.buttonStyle(.plain).accessibilityHint("Shows the model as it was, from the same side")
                } else {
                    image
                }
            } else if !isGone {
                // Room for it, so that nothing jumps when it comes.
                RoundedRectangle(cornerRadius: Theme.pictureRadius).fill(Theme.fill).aspectRatio(4 / 3, contentMode: .fit)
            }
        }
        .frame(maxWidth: 220, alignment: .leading)
        .accessibilityLabel("What it saw")
        .task(id: name) {
            guard let project = app.document?.id else { return }
            picture = await app.store.picture(name, of: project).flatMap(UIImage.init(data:))
            isGone = picture == nil
        }
    }
}

extension WorkLog {
    /// How long it took.
    var title: String {
        let time = Duration.seconds(max(1, (end ?? .now).timeIntervalSince(start)))
        return "Worked for \(time.formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow)))"
    }
}

// MARK: - Drawers

/// A part of a session that is looked at for a moment, over what stays where it was.
enum SessionDrawer: Identifiable {
    case tasks(TeamMember)
    case work(WorkLog)
    /// The sessions that one answer went to or came from.
    case passed([Passed])
    /// What passed between sessions.
    case messages([Passed])

    var id: String {
        switch self {
        case .tasks(let member): "tasks \(member.id)"
        case .work(let log): "work \(log.start.timeIntervalSince1970)"
        case .passed(let passed): "passed \(passed.first?.id.uuidString ?? "")"
        case .messages(let passed): "messages \(passed.first?.id.uuidString ?? "")"
        }
    }
}

/// Shows the drawer that was asked for. Only the screen in front does, because one beneath cannot.
struct SessionDrawers: ViewModifier {
    let isInFront: Bool
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.sheet(item: Binding(get: { isInFront ? app.drawer : nil }, set: { if $0 == nil, isInFront { app.drawer = nil } })) { drawer in // NATIVE
            DrawerContent(drawer: drawer).environment(app)
        }
    }

}

private struct DrawerContent: View {
    let drawer: SessionDrawer
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                switch drawer {
                case .tasks(let member): TasksList(tasks: member.tasks)
                case .work(let log): steps(log)
                case .passed(let passed): if let team = app.agent.team { PassedList(team: team, passed: passed) }
                case .messages(let passed): if let team = app.agent.team { MessagesList(team: team, passed: passed) }
                }
            }
            .background(Theme.canvas)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .closes { dismiss() }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var word: TeamWord { app.agent.team?.word ?? .session }

    private var title: String {
        switch drawer {
        case .tasks(let member): "\(member.tasks.count { $0.state == .done })/\(member.tasks.count) tasks"
        case .work(let log): log.title
        case .passed(let passed): word.count(passed.count)
        case .messages(let passed): passed.count == 1 ? "1 message" : "\(passed.count) messages"
        }
    }

    private func steps(_ log: WorkLog) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                ForEach(log.steps) { StepRow(step: $0, showsPicture: true, leadsOn: true) }
            }
            .padding(Theme.pad)
        }
    }
}

/// What a session has done and has yet to do, in its own words, as Claude shows it.
private struct TasksList: View {
    let tasks: [SessionTask]
    /// As high as a line of the words, so that a mark stands beside the first one.
    @ScaledMetric(relativeTo: .subheadline) private var mark = 20

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(tasks.enumerated()), id: \.offset) { place, task in
                    HStack(alignment: .top, spacing: 12) {
                        TaskMark(state: task.state).frame(width: mark, height: mark)
                        Text(task.title)
                            .strikethrough(task.state == .done)
                            // The colour alone tells the one that goes on, so no line breaks elsewhere when its turn comes.
                            .styled(.words, task.state == .doing ? .usual : .back)
                        Spacer(minLength: 0)
                    }
                    .padding(.bottom, place < tasks.count - 1 ? 20 : 0)
                    // CUSTOM: a line from one mark to the next, as they are done in turn. It has the colour of what is done.
                    .background(alignment: .leading) {
                        if place < tasks.count - 1 {
                            (task.state == .done ? Theme.taskMark.opacity(0.35) : Theme.line)
                                .frame(width: 1.5)
                                .padding(.top, mark + 3).padding(.bottom, 3)
                                .frame(width: mark)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(task.state.words)
                }
            }
            .surface(.rows)
            .padding(.horizontal, 20).padding(.vertical, Theme.pad)
            .animation(Theme.quick, value: tasks.map(\.state))
        }
        .background(Theme.card)
    }
}

/// The same list in the conversation, where it was last changed. There is one, which moves with each change.
struct TasksCard: View {
    let tasks: [SessionTask]
    /// The session is at work, so the task that goes on turns.
    var isMoving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(tasks.enumerated()), id: \.offset) { _, task in
                Marked {
                    Group {
                        switch task.state {
                        case .done: TaskMark(state: .done)
                        case .doing where isMoving: ProgressView().controlSize(.small) // NATIVE
                        case .doing: Image(systemName: "pause.circle").styled(.words, .back)
                        case .open: Image(systemName: "circle.dotted").styled(.words, .back)
                        }
                    }
                    .accessibilityHidden(true)
                } words: {
                    Text(task.title)
                        .strikethrough(task.state == .done)
                        .styled(.words, task.state == .done ? .back : .usual)
                }
                .accessibilityElement(children: .combine)
                .accessibilityValue(task.state.words)
            }
        }
        .bubble(Theme.assistantBubble)
        .animation(Theme.quick, value: tasks)
    }
}

private extension SessionTask.State {
    var words: String {
        switch self {
        case .done: "Done"
        case .doing: "At work on it"
        case .open: "To do"
        }
    }
}

/// A tick on a disc for what is done, dots for what goes on, and a ring for what waits.
private struct TaskMark: View {
    let state: SessionTask.State

    var body: some View {
        ZStack {
            if state == .open {
                Circle().strokeBorder(Theme.branch, lineWidth: 1.5)
            } else {
                Circle().fill(Theme.taskMarkFill)
                Image(systemName: state == .done ? "checkmark" : "ellipsis")
                    .foregroundStyle(Theme.taskMark)
                    .mark(beside: .detail)
            }
        }
        .accessibilityHidden(true)
    }
}
