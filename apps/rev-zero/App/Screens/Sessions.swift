import PhotosUI
import RevZeroCore
import SwiftUI

/// The sessions that a request was shared out to, under the answer to it, each with those it started one step further in.
/// A tap opens one.
struct SessionBranches: View {
    let team: Team
    let sessions: [TeamMember]
    @Environment(AppModel.self) private var app
    /// What the person folded or unfolded. The others are open while anything in them goes on.
    @State private var isOpen: [ObjectIdentifier: Bool] = [:]

    private struct Row: Identifiable {
        var session: TeamMember
        /// For each step in, whether the line beside it goes on below.
        var lines: [Bool]
        var isLast: Bool
        var inside: Int
        var id: ObjectIdentifier { ObjectIdentifier(session) }
    }

    var body: some View {
        let rows = rows(of: sessions, beside: [])
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { row in
                HStack(spacing: 0) {
                    Button { app.open(row.session) } label: { label(row) }
                        .buttonStyle(.plain)
                        .accessibilityHint("Opens the \(team.word.one)")
                    if row.inside > 0 { fold(row) }
                }
                .background(alignment: .leading) { lines(row) }
            }
        }
        .animation(Theme.quick, value: rows.map(\.id))
    }

    private func label(_ row: Row) -> some View {
        HStack(spacing: 8) {
            SessionSymbol(team: team, session: row.session)
            VStack(alignment: .leading, spacing: 1) {
                Text(row.session.title).font(.subheadline.weight(.medium))
                Text(team.line(about: row.session)).font(.footnote).foregroundStyle(.secondary).contentTransition(.opacity)
            }
            .lineLimit(1)
            Spacer(minLength: 0)
            if row.inside == 0 { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary) }
        }
        .padding(.vertical, 6)
        .frame(minHeight: Theme.target)
        .padding(.leading, CGFloat(row.lines.count) * Branch.step + Branch.width + 6)
        .contentShape(.rect)
        .background {
            // The tree and the open session are side by side on a wide screen, so the tree says which one it is.
            if app.session === row.session {
                Color.primary.opacity(0.07)
                    .clipShape(.rect(cornerRadius: 10, style: .continuous))
                    .padding(.leading, CGFloat(row.lines.count) * Branch.step + Branch.width)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(app.session === row.session ? .isSelected : [])
    }

    private func fold(_ row: Row) -> some View {
        let isOpen = isUnfolded(row.session)
        return Button { self.isOpen[row.id] = !isOpen } label: {
            HStack(spacing: 4) {
                Text(row.inside, format: .number).monospacedDigit()
                Image(systemName: "chevron.down").rotationEffect(.degrees(isOpen ? 0 : -90))
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.leading, 12)
            .frame(minWidth: Theme.target, minHeight: Theme.target, alignment: .trailing)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(team.word.count(row.inside)) inside \(row.session.title)")
        .accessibilityValue(isOpen ? "Shown" : "Hidden")
    }

    private func lines(_ row: Row) -> some View {
        ZStack(alignment: .leading) {
            ForEach(Array(row.lines.enumerated()), id: \.offset) { place, goesOn in
                if goesOn {
                    Color.primary.opacity(0.25).frame(width: 1.5).offset(x: CGFloat(place) * Branch.step + Branch.left - 0.75)
                }
            }
            Branch(goesOn: !row.isLast)
                .stroke(Color.primary.opacity(0.25), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                .frame(width: Branch.width)
                .offset(x: CGFloat(row.lines.count) * Branch.step)
        }
        .accessibilityHidden(true)
    }

    private func isUnfolded(_ session: TeamMember) -> Bool { isOpen[ObjectIdentifier(session)] ?? team.isLive(session) }

    private func rows(of sessions: [TeamMember], beside lines: [Bool]) -> [Row] {
        sessions.enumerated().flatMap { place, session in
            let (inside, isLast) = (team.sessions(of: session.id), place == sessions.count - 1)
            return [Row(session: session, lines: lines, isLast: isLast, inside: inside.count)]
                + (isUnfolded(session) ? rows(of: inside, beside: lines + [!isLast]) : [])
        }
    }
}

/// A line that comes down from the words above and turns to a session at the right.
// CUSTOM: the system draws no line between a message and what came of it.
private struct Branch: Shape {
    /// Where the line comes down: past the round corner of the bubble above.
    static let left: CGFloat = 20
    static let width: CGFloat = 38
    /// How much further in those stand that a session started.
    static let step: CGFloat = 26
    /// Another session follows below, beside this one.
    let goesOn: Bool

    nonisolated func path(in area: CGRect) -> Path {
        let (left, middle, turn) = (area.minX + Self.left, area.midY, min(14, area.midY - area.minY))
        return Path { path in
            path.move(to: CGPoint(x: left, y: area.minY))
            path.addLine(to: CGPoint(x: left, y: middle - turn))
            path.addQuadCurve(to: CGPoint(x: left + turn, y: middle), control: CGPoint(x: left, y: middle))
            path.addLine(to: CGPoint(x: area.maxX, y: middle))
            guard goesOn else { return }
            path.move(to: CGPoint(x: left, y: middle - turn))
            path.addLine(to: CGPoint(x: left, y: area.maxY))
        }
    }
}

/// Moving dots while a session is at work, and where it stands otherwise.
struct SessionSymbol: View {
    let team: Team
    let session: TeamMember
    @Environment(\.accessibilityReduceMotion) private var isStill
    @ScaledMetric(relativeTo: .body) private var width = 24

    var body: some View {
        let state = team.state(of: session)
        Image(systemName: state.symbol)
            .symbolEffect(.variableColor.iterative, options: .repeating, isActive: team.isMoving(session) && !isStill) // NATIVE
            .foregroundStyle(state == .waitingOnYou ? Theme.warning : state == .resolved ? .secondary : .primary)
            .frame(width: width)
            .accessibilityLabel(state.title)
    }
}

/// Every session of a project, each under the one that started it.
struct SessionsList: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        let sessions = team.sessions(of: 0)
        List { // NATIVE
            Section {
                VStack(alignment: .leading, spacing: 0) {
                    main
                    if !sessions.isEmpty { SessionBranches(team: team, sessions: sessions) }
                }
                .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
            } footer: {
                if sessions.isEmpty {
                    Text("Rev0 works alone here so far. With Workers or Threads as its team, it gives parts of the work to other \(team.word.many), and they appear here while they work.")
                }
            }
            if !team.memory.isEmpty {
                Section {
                    ForEach(team.memory.reversed()) { entry in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(entry.title)
                            Text(entry.text).font(.footnote).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                        .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { team.forget(entry) } }
                    }
                } header: {
                    Text("Project memory")
                } footer: {
                    Text("What the \(team.word.many) of this project remember. Swipe to delete something.")
                }
            }
        }
        .scrollContentBackground(.hidden)
    }

    /// The project's own conversation, which all others come from.
    private var main: some View {
        Button {
            app.closeSessions()
            app.panel = .conversation
        } label: {
            HStack(spacing: 8) {
                Image(systemName: app.agent.isWorking ? "ellipsis" : "text.bubble").frame(width: 24)
                VStack(alignment: .leading, spacing: 1) {
                    Text(app.document?.project.name ?? "").font(.subheadline.weight(.semibold))
                    Text(app.agent.activity?.words ?? "The main conversation").font(.footnote).foregroundStyle(.secondary).contentTransition(.opacity)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.leading, 8)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}

/// One session: what it was asked, what it did and said, and those it started. The person can write to a thread. A worker has
/// one task, and is written to by the one that gave it.
struct SessionPage: View {
    let team: Team
    let session: TeamMember
    @Environment(AppModel.self) private var app
    @Environment(\.isPanelBeside) private var isPanelBeside
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var photos: [PhotosPickerItem] = []
    @Environment(\.isLow) private var isLow
    @FocusState private var isTyping: Bool

    var body: some View {
        Talk(parts: parts, team: team) {
            LiveWork(log: session.log) {
                Marked {
                    SessionSymbol(team: team, session: session).font(.callout)
                } words: {
                    Text(team.status(of: session)).font(.callout).foregroundStyle(.secondary).contentTransition(.opacity)
                    if let start = session.log?.start, team.isMoving(session) {
                        Text(start, style: .timer).font(.callout).monospacedDigit().foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .background(Theme.canvas)
        .safeAreaBar(edge: .bottom) { // NATIVE: blurs the messages that scroll beneath
            VStack(spacing: 8) {
                // Beside the model the assistant's own bar says it.
                if !isPanelBeside, let problem = app.agent.problem {
                    AgentNote(content: .init(text: problem, isProblem: true), dismiss: app.agent.dismiss)
                        .background(Theme.card, in: .rect(cornerRadius: Theme.target / 2))
                }
                if app.agent.isPaused {
                    PausedRow()
                        .background(Theme.card, in: .capsule)
                        .overlay { Capsule().strokeBorder(Theme.line) }
                } else if session.role == .thread {
                    if team.state(of: session) == .resolved { closed }
                    composer
                } else {
                    worker
                }
            }
            .padding(.horizontal, 8)
            .bottomRow()
            .frame(maxWidth: Theme.barWidth)
        }
        .opensSessions(of: team, in: app)
        .modifier(SessionDrawers(isInFront: app.session === session))
        .onChange(of: app.agent.needsPermission) {
            // The question is asked on the screen beneath.
            if $1, !isPanelBeside { app.closeSessions() }
        }
    }

    private var parts: [TalkPart] {
        let unnamed = team.unnamed(in: session.chat, and: session.log, of: session.id)
        let heard = team.heard(in: session.chat)
        var parts: [TalkPart] = []
        if session.starter != 0 {
            let path = [app.document?.project.name ?? ""] + team.path(to: session).map(\.title)
            parts.append(TalkPart(id: .init(message: TalkPart.start, place: .note), content: .note(path.joined(separator: " › "))))
        }
        parts += session.chat.flatMap { [TalkPart].message($0, in: team, place: session.id, unnamed: unnamed[$0.id], heard: heard[$0.id], tasks: $0.id == session.tasksPlace ? session.tasks : []) }
        // They belong to the question, which is the last thing that was said.
        if team.state(of: session) == .waitingOnYou, let last = session.chat.last, let choices = last.choices {
            parts.append(TalkPart(id: .init(message: last.id, place: .choices), content: .choices(choices, session.id)))
        }
        if let resolver { parts.append(TalkPart(id: .init(message: TalkPart.end, place: .note), content: .note(resolver))) }
        if team.isAtWork(session.id) {
            // The list of tasks moves down here with the first change in this turn.
            parts.add(team.traffic(session.log?.passed, of: session.id), answer: "", isWorking: true, tasks: session.tasksPlace == nil ? session.tasks : [], isMoving: team.isMoving(session))
        }
        return parts.joined
    }

    /// Who said that it is done with.
    private var resolver: String? {
        guard session.role == .thread, let aside = session.aside, aside.isResolved else { return nil }
        return aside.isByPerson == true ? "You resolved this \(team.word.one)" : "\(starter) resolved this \(team.word.one)"
    }

    /// The name of the one that started it.
    private var starter: String { session.starter == 0 ? app.document?.project.name ?? "the main conversation" : team.title(of: session.starter) }

    private var closed: some View {
        // Beside large words the button would break its own.
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.gap)) : AnyLayout(HStackLayout(spacing: Theme.gap))
        return layout {
            HStack(spacing: Theme.gap) {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.secondary).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("This \(team.word.one) is resolved").font(.subheadline.weight(.semibold))
                    Text("Send a message to reopen it.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Reopen") { team.reopen(session) }
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .foregroundStyle(.primary)
        }
        .padding(.horizontal, Theme.pad).padding(.vertical, 10)
        .background(Theme.assistantBubble, in: .rect(cornerRadius: 20))
    }

    private var worker: some View {
        HStack(spacing: Theme.gap) {
            Text(team.isAtWork(session.id) ? "\(starter) gives this \(team.word.one) its work. Write there to change it." : "This \(team.word.one) has finished. Write in \(starter) to go on from here.")
                .font(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            if team.isAtWork(session.id) {
                Button { team.stop(session.id) } label: { Chip(symbol: "stop.fill", isMain: true) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop this \(team.word.one)")
            }
        }
        .padding(.leading, Theme.pad).padding(.trailing, 4).padding(.vertical, 4)
        .frame(minHeight: Theme.target)
        .background(Theme.assistantBubble, in: .rect(cornerRadius: Theme.cardRadius))
    }

    private var composer: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.cardRadius)
        return VStack(alignment: .leading, spacing: 0) {
            if !session.draft.pictures.isEmpty, !isLow { PictureStrip(pictures: Bindable(session).draft.pictures) }
            HStack(alignment: .bottom, spacing: 0) {
                PhotosPicker(selection: $photos, maxSelectionCount: max(1, room), selectionBehavior: .ordered, matching: .images) { Chip(symbol: "plus") } // NATIVE
                    .buttonStyle(.plain)
                    .disabled(room == 0)
                    .accessibilityLabel("Add pictures")
                if !session.draft.pictures.isEmpty, isLow { SmallPictureStrip(pictures: Bindable(session).draft.pictures) }
                TextField("Reply in \(session.title)", text: Bindable(session).draft.words, axis: .vertical)
                    .lineLimit(1...(isLow ? 2 : 5))
                    .font(.callout)
                    .focused($isTyping)
                    .padding(.leading, 8).padding(.vertical, 12)
                if team.isAtWork(session.id), !isReady {
                    Button { team.stop(session.id) } label: { Chip(symbol: "stop.fill", isMain: true) }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Stop this \(team.word.one)")
                } else {
                    Button(action: send) { Chip(symbol: "arrow.up", isMain: true).opacity(isReady ? 1 : 0.3) }
                        .buttonStyle(.plain)
                        .disabled(!isReady)
                        .accessibilityLabel("Send")
                }
            }
            .padding(4)
        }
        .contentShape(.rect)
        .onTapGesture { isTyping = true }
        // CUSTOM: paper and a hairline, as the assistant's own bar.
        .background(Theme.card, in: shape)
        .overlay { shape.strokeBorder(Theme.line) }
        .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
        .animation(Theme.quick, value: session.draft.pictures)
        .onChange(of: photos) { addPhotos() }
    }

    private var isReady: Bool { !session.draft.pictures.isEmpty || !session.draft.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var room: Int { max(0, Attachment.limit - session.draft.pictures.count) }

    private func addPhotos() {
        let chosen = photos
        guard !chosen.isEmpty else { return }
        // The next time it opens with nothing chosen.
        photos = []
        Task {
            for item in chosen {
                var picture: Attachment?
                if let data = try? await item.loadTransferable(type: Data.self) { picture = await Attachment.make(from: data) }
                if let picture { if room > 0 { session.draft.pictures.append(picture) } } else { app.problem = "That picture could not be read." }
            }
            isTyping = true
        }
    }

    private func send() {
        guard isReady else { return }
        let words = session.draft.words.trimmingCharacters(in: .whitespacesAndNewlines)
        team.say(words.isEmpty ? "Use this picture." : words, pictures: session.draft.pictures, to: session.id)
        session.draft = Draft()
        isTyping = false
    }
}

/// Answers to a question, to be tapped. The composer stays for any other.
struct Choices: View {
    let choices: [ChatEntry.Choice]
    let answer: (String) -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: Theme.talk.within) {
            ForEach(choices, id: \.title) { choice in
                Button { answer(choice.title) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(choice.title).font(.callout.weight(.medium))
                        if let detail = choice.detail, !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                    }
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, Theme.talk.bubbleTop)
                    .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                    .contentShape(.rect)
                    // CUSTOM: paper and a hairline, as the composer.
                    .background(Theme.card, in: .rect(cornerRadius: Theme.talk.bubbleRadius))
                    .overlay { RoundedRectangle(cornerRadius: Theme.talk.bubbleRadius).strokeBorder(Theme.line) }
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
            }
        }
        .disabled(app.agent.isPaused)
    }
}

/// Where a session stands, its name and how far its tasks are, in one pill. A tap shows the tasks.
private struct SessionTitle: View {
    let team: Team
    let session: TeamMember
    @Environment(AppModel.self) private var app

    var body: some View {
        if session.tasks.isEmpty {
            face
        } else {
            Button { app.drawer = .tasks(session) } label: { face }
                .buttonStyle(.plain)
                .accessibilityHint("Shows its tasks")
        }
    }

    private var face: some View {
        HStack(spacing: 6) {
            SessionSymbol(team: team, session: session)
            Text(session.title).styled(.title).lineLimit(1)
            if !session.tasks.isEmpty {
                Text("\(session.tasks.count { $0.state == .done })/\(session.tasks.count)").styled(.count)
            }
        }
        .surface(.bar)
        .padding(.horizontal, 12)
        .frame(minHeight: Theme.target)
        .contentShape(.capsule)
        .glassEffect(.regular.interactive(!session.tasks.isEmpty), in: .capsule) // NATIVE
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// What else can be done with a session.
private struct SessionMenu: View {
    let team: Team
    let session: TeamMember
    @Environment(AppModel.self) private var app
    @State private var isRenaming = false
    @State private var name = ""

    var body: some View {
        let state = team.state(of: session)
        Menu("More", systemImage: "ellipsis") { // NATIVE
            Section(session.title) {
                if !session.tasks.isEmpty {
                    Button { app.drawer = .tasks(session) } label: {
                        Label("Tasks", systemImage: "list.bullet.clipboard")
                        Text("\(session.tasks.count { $0.state == .done }) of \(session.tasks.count) done")
                    }
                }
                Button("All \(team.word.many)", systemImage: "checklist") { app.drawer = .sessions }
            }
            Section {
                Button("Rename", systemImage: "pencil") {
                    name = session.title
                    isRenaming = true
                }
                if session.role == .thread, state == .idle || state == .waitingOnYou {
                    Button("Mark as resolved", systemImage: "checkmark") { team.resolve(session.id) }
                }
            }
            if team.isAtWork(session.id) {
                Button("Stop", systemImage: "stop", role: .destructive) { team.stop(session.id) }
            }
        }
        .alert("Rename \(team.word.one)", isPresented: $isRenaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { team.rename(session, to: name) }
        }
    }
}

/// The tree at the left of a wide screen, while one of its sessions is open at the right and the model between them.
struct SessionsSide: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        SessionsList(team: team)
            .safeAreaBar(edge: .top) { // NATIVE: blurs the rows that scroll beneath
                HStack {
                    Text(team.word.titles).font(.headline).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    RoundButton("Back to projects", symbol: "xmark", action: app.closeSessions)
                }
                .topRow()
                .padding(.horizontal, Theme.pad)
            }
    }
}

/// The sessions beside the model on a wide screen, in the place of the other panels.
struct SessionsColumn: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if let session = app.session {
                    RoundButton(app.path.count > 1 ? "Back" : "All \(team.word.many)", symbol: "chevron.left") {
                        app.path.removeLast()
                        if app.path.isEmpty { app.showsSessions = true }
                    }
                    SessionTitle(team: team, session: session)
                } else {
                    Text(team.word.titles).font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                }
                Spacer(minLength: 0)
                if let session = app.session {
                    SessionMenu(team: team, session: session)
                        .labelStyle(.iconOnly)
                        .foregroundStyle(.primary)
                        .frame(width: Theme.target, height: Theme.target)
                        .glassEffect(.regular.interactive(), in: .circle) // NATIVE: Liquid Glass
                }
                RoundButton("Close", symbol: "xmark", action: app.closeSessions)
            }
            .padding(.horizontal, Theme.pad).padding(.top, 8).padding(.bottom, Theme.gap)
            if let session = app.session {
                SessionPage(team: team, session: session).id(ObjectIdentifier(session))
            } else {
                SessionsList(team: team)
            }
        }
    }
}

/// The same as screens of their own, where there is no room beside the model. A session that another one started lies on top
/// of that one, so the way back leads up.
struct SessionScreens: ViewModifier {
    /// How many sessions lie beneath.
    var depth = 0
    @Environment(AppModel.self) private var app
    @Environment(\.isPanelBeside) private var isPanelBeside

    func body(content: Content) -> some View {
        content.navigationDestination(isPresented: isOpen) { // NATIVE
            if let team = app.agent.team, app.path.indices.contains(depth) {
                let session = app.path[depth]
                // The core lets nobody go deeper than this: a worker starts no one.
                AnyView(SessionPage(team: team, session: session).modifier(SessionScreens(depth: depth + 1)))
                    .navigationTitle(session.title)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .principal) { SessionTitle(team: team, session: session).environment(app) }
                        ToolbarItem(placement: .topBarTrailing) { SessionMenu(team: team, session: session).environment(app) }
                    }
            }
        }
    }

    private var isOpen: Binding<Bool> {
        Binding(
            get: { !isPanelBeside && app.path.count > depth },
            set: { if !$0, !isPanelBeside, app.path.count > depth { app.path.removeSubrange(depth...) } }
        )
    }
}
