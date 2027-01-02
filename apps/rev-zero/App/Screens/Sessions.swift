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
                        .previews(row.session, of: team)
                    if row.inside > 0 { fold(row) }
                }
                .backgroundPreferenceValue(MarkMiddle.self) { middle in
                    GeometryReader { area in lines(row, turnsAt: middle.map { area[$0].y } ?? area.size.height / 2) }
                }
            }
        }
        .surface(.rows)
        .animation(Theme.quick, value: rows.map(\.id))
    }

    private func label(_ row: Row) -> some View {
        MarkedRow {
            SessionSymbol(team: team, session: row.session).anchorPreference(key: MarkMiddle.self, value: .center) { $0 }
        } words: {
            VStack(alignment: .leading, spacing: 1) {
                Text(team.name(of: row.session)).styled(.name)
                Text(team.line(about: row.session)).styled(.detail).contentTransition(.opacity)
            }
            .lineLimit(1)
        } end: {
            if row.inside == 0 { Image(systemName: "chevron.right").mark(beside: .name) }
        }
        .padding(.vertical, 6)
        .frame(minHeight: Theme.target)
        .padding(.leading, CGFloat(row.lines.count) * Branch.step + Branch.width + 6)
        .contentShape(.rect)
        .background {
            // The tree and the open session are side by side on a wide screen, so the tree says which one it is.
            if app.session === row.session {
                Theme.fill
                    .clipShape(.rect(cornerRadius: Theme.rowRadius, style: .continuous))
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
                Text(row.inside, format: .number).styled(.count)
                Image(systemName: "chevron.down").mark(beside: .count).rotationEffect(.degrees(isOpen ? 0 : -90))
            }
            .padding(.leading, 12)
            .frame(minWidth: Theme.target, minHeight: Theme.target, alignment: .trailing)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(team.word.count(row.inside)) inside \(row.session.title)")
        .accessibilityValue(isOpen ? "Shown" : "Hidden")
    }

    private func lines(_ row: Row, turnsAt middle: CGFloat) -> some View {
        ZStack(alignment: .leading) {
            ForEach(Array(row.lines.enumerated()), id: \.offset) { place, goesOn in
                if goesOn {
                    Theme.branch.frame(width: 1.5).offset(x: CGFloat(place) * Branch.step + Branch.left - 0.75)
                }
            }
            Branch(middle: middle, goesOn: !row.isLast)
                .drawnAsBranch(in: Theme.branch)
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

/// Where the mark of a row has its middle, for the line that leads to it.
nonisolated private struct MarkMiddle: PreferenceKey {
    static var defaultValue: Anchor<CGPoint>? { nil }
    static func reduce(value: inout Anchor<CGPoint>?, nextValue: () -> Anchor<CGPoint>?) { value = value ?? nextValue() }
}

/// A line that comes down from the words above and turns to a session at the right.
// CUSTOM: the system draws no line between a message and what came of it.
private struct Branch: Shape {
    /// Where the line comes down: past the round corner of the bubble above.
    static let left: CGFloat = 20
    static let width: CGFloat = 38
    /// How much further in those stand that a session started.
    static let step: CGFloat = 26
    /// How far down it turns: at the mark, which is level with the name and not in the middle of the row.
    let middle: CGFloat
    /// Another session follows below, beside this one.
    let goesOn: Bool

    nonisolated func path(in area: CGRect) -> Path {
        let (left, middle, turn) = (area.minX + Self.left, area.minY + middle, min(14, middle))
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

/// One session: what it was asked, what it did and said, and those it started. The person can write to a thread. A worker has
/// one task, and is written to by the one that gave it.
struct SessionPage: View {
    let team: Team
    let session: TeamMember
    /// No other screen lies on it. The same session can lie beneath as well.
    let isInFront: Bool
    @Environment(AppModel.self) private var app
    @Environment(\.isPanelBeside) private var isPanelBeside
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        SessionTalk(team: team, session: session)
            .background(Theme.canvas)
            .safeAreaBar(edge: .bottom) { // NATIVE: blurs the messages that scroll beneath
                VStack(spacing: 0) {
                    // Beside the model the assistant's own bar says it, and the card to write in brings its own.
                    if !isPanelBeside, !hasComposer, let matter = Matter.agent(of: app), !matter.isFolded {
                        RemedyCard(matter: matter, dismiss: app.agent.fold).padding(.horizontal, Theme.pad).padding(.top, Theme.gap)
                    }
                    if session.role == .thread, !app.agent.isPaused, team.standing(of: session) == .resolved {
                        Group { if let other = team.takenOver(session) { replaced(by: other) } else { closed } }.padding(.horizontal, Theme.pad).padding(.top, Theme.gap)
                    }
                    // The same card as everywhere. While the project is paused it says so, also to a worker.
                    if hasComposer {
                        AgentBar(placeholder: "Reply in \(session.title)", recipient: .init(team: team, session: session))
                    } else {
                        worker.padding(.horizontal, Theme.pad).bottomRow()
                    }
                }
                .frame(maxWidth: Theme.barWidth)
                .overPaper()
            }
            .modifier(SessionDrawers(isInFront: isInFront))
            .onAppear { team.saw(session) }
            .onDisappear { team.saw(session) }
            .onChange(of: session.chat.count) { if app.session === session { team.saw(session) } }
            .onChange(of: app.agent.needsPermission) {
                // The question is asked on the screen beneath.
                if $1, !isPanelBeside { app.closeSessions() }
            }
    }

    private var starter: String { team.starter(of: session, in: app) }

    /// The person decides whether their words go to the thread that took over, or whether this one goes on.
    private func replaced(by other: TeamMember) -> some View {
        let (name, hasWords) = (team.name(of: other), !session.draft.isEmpty)
        return VStack(alignment: .leading, spacing: Theme.gap) {
            Text("“\(name)” took over this work.").styled(.heading)
            // Names can be long, so each has a line of its own.
            Button {
                if hasWords { app.say(session.takeDraft(), to: other, of: team) }
                app.open(other)
            } label: {
                Text(hasWords ? "Send to “\(name)”" : "Open “\(name)”").styled(.action, .filled).lineLimit(1).frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.borderedProminent) // NATIVE
            Button {
                team.reopen(session)
                if hasWords { app.say(session.takeDraft(), to: session, of: team) }
            } label: {
                Text("Continue here").styled(.action).frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.bordered) // NATIVE
        }
        .buttonBorderShape(.capsule)
        .surface(.rows)
        .padding(.horizontal, Theme.pad).padding(.vertical, 10)
        .background(Theme.assistantBubble, in: .rect(cornerRadius: Theme.rowRadius))
    }

    private var closed: some View {
        // Beside large words the button would break its own.
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.gap)) : AnyLayout(HStackLayout(spacing: Theme.gap))
        return layout {
            HStack(spacing: Theme.gap) {
                Image(systemName: "checkmark.circle.fill").styled(.words, .back).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("This \(team.word.one) is resolved").styled(.heading)
                    Text("Send a message to reopen it.").styled(.detail)
                }
            }
            .accessibilityElement(children: .combine)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Reopen") { team.reopen(session) }
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .styled(.action)
        }
        .surface(.rows)
        .padding(.horizontal, Theme.pad).padding(.vertical, 10)
        .background(Theme.assistantBubble, in: .rect(cornerRadius: Theme.rowRadius))
    }

    private var hasComposer: Bool { session.role == .thread || app.agent.isPaused }

    /// How its work ended, as a sentence of its own.
    private var ending: String {
        let words = team.status(of: session)
        return [".", "!", "?", "…"].contains { words.hasSuffix($0) } ? words : words + "."
    }

    private var worker: some View {
        HStack(spacing: Theme.gap) {
            Text(team.isAtWork(session.id) ? "\(starter) gives this \(team.word.one) its work. Write there to change it." : "\(ending) Write in \(starter) to go on from here.")
                .styled(.detail)
                .frame(maxWidth: .infinity, alignment: .leading)
            if team.offersStop(session) {
                Button { team.stop(session.id) } label: { Chip(symbol: "stop.fill", isMain: true) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop this \(team.word.one)")
            }
        }
        .padding(.leading, Theme.pad).padding(.trailing, 4).padding(.vertical, 4)
        .frame(minHeight: Theme.target)
        .background(Theme.assistantBubble, in: .rect(cornerRadius: Theme.cardRadius))
    }
}

/// What was said and done in a session. Its page has it with a place to write below, and a long hold on its name shows it alone.
struct SessionTalk: View {
    let team: Team
    let session: TeamMember
    @Environment(AppModel.self) private var app

    var body: some View {
        Talk(parts: parts, team: team) {
            LiveWork(log: session.log) {
                Marked {
                    SessionSymbol(team: team, session: session)
                } words: {
                    Text(team.status(of: session)).styled(.words, .back).contentTransition(.opacity)
                    if let start = session.log?.since, team.isMoving(session) {
                        Text(start, style: .timer).monospacedDigit().styled(.words, .back)
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .opensSessions(of: team, in: app)
    }

    private var parts: [TalkPart] {
        let unnamed = team.unnamed(in: session.chat, and: session.log, of: session.id)
        let (heard, standing) = (team.heard(in: session.chat), team.standing(of: session))
        var parts: [TalkPart] = []
        if session.starter != 0 {
            let path = [app.document?.about.name ?? ""] + team.path(to: session).map(\.title)
            parts.append(TalkPart(id: .init(message: TalkPart.start, place: .note), content: .note(path.joined(separator: " › "))))
        }
        parts += session.chat.flatMap { [TalkPart].message($0, by: session.pen, in: team, place: session.id, unnamed: unnamed[$0.id], heard: heard[$0.id], tasks: $0.id == session.tasksPlace ? session.tasks : [], standing: standing) }
        if let resolver { parts.append(TalkPart(id: .init(message: TalkPart.end, place: .note), content: .note(resolver))) }
        if team.isAtWork(session.id) {
            // The list of tasks moves down here with the first change in this turn.
            parts.add(session.pen, in: team, place: session.id, passed: session.log?.passed, heard: heard[TalkPart.live], isWorking: true, tasks: session.tasksPlace == nil ? session.tasks : [], standing: standing)
        }
        if session.isQueued { parts.append(TalkPart(id: .init(message: TalkPart.queue, place: .note), content: .state("Waiting for a free place"))) }
        if let matter = Matter.thread(session, of: team, in: app), matter.isFolded { parts.append(TalkPart(id: .init(message: TalkPart.trouble, place: .note), content: .matter(matter))) }
        return parts.rows(isLed: false)
    }

    /// Who said that it is done with.
    private var resolver: String? {
        guard session.role == .thread, let aside = session.aside, aside.isResolved else { return nil }
        if aside.isByTime == true { return "Nobody used this \(team.word.one) for a week, so it was resolved" }
        return aside.isByPerson == true ? "You resolved this \(team.word.one)" : "\(team.starter(of: session, in: app)) resolved this \(team.word.one)"
    }
}

private extension Team {
    /// The name of the one that started it.
    func starter(of session: TeamMember, in app: AppModel) -> String {
        session.starter == 0 ? app.document?.about.name ?? "the main conversation" : title(of: session.starter)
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
        // Where there is little room the sign goes first, then the count. The name is cut last.
        ViewThatFits(in: .horizontal) {
            words(hasSign: true, hasCount: true)
            words(hasSign: false, hasCount: true)
            words(hasSign: false, hasCount: false)
        }
        .titlePill(answers: !session.tasks.isEmpty)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func words(hasSign: Bool, hasCount: Bool) -> some View {
        HStack(spacing: 6) {
            // One at rest has no sign, and here no column to keep.
            if hasSign, team.standing(of: session) != .open(status: .idle) { SessionSymbol(team: team, session: session) }
            Text(team.name(of: session)).styled(.title).lineLimit(1)
            if hasCount, !session.tasks.isEmpty {
                Text("\(session.tasks.count { $0.state == .done })/\(session.tasks.count)").styled(.count)
            }
        }
    }
}

/// What else can be done with a session, in the system's bar.
private struct SessionMenu: View {
    let team: Team
    let session: TeamMember

    var body: some View {
        Menu("More", systemImage: "ellipsis") { SessionMenuItems(team: team, session: session) } // NATIVE
    }
}

/// The same in a row of our own. The system would draw a grey capsule of its own into the glass.
private struct RoundSessionMenu: View {
    let team: Team
    let session: TeamMember
    /// The arrow has the place of the cross.
    let closes: Bool
    @Environment(AppModel.self) private var app

    var body: some View {
        MenuButton {
            SessionMenuItems(team: team, session: session)
            if closes { Section { Button("Close \(team.word.many)", systemImage: "sidebar.right", action: app.closeSessions) } }
        } label: {
            Image(systemName: "ellipsis").symbol(in: Theme.target).frame(width: Theme.target, height: Theme.target).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glass(.regular.interactive(), in: .circle)
        .accessibilityLabel("More")
    }
}

private struct SessionMenuItems: View {
    let team: Team
    let session: TeamMember
    @Environment(AppModel.self) private var app

    var body: some View {
        Section(session.title) {
            if !session.tasks.isEmpty {
                Button { app.drawer = .tasks(session) } label: {
                    Label("Tasks", systemImage: "list.bullet.clipboard")
                    Text("\(session.tasks.count { $0.state == .done }) of \(session.tasks.count) done")
                }
            }
            Button("All \(team.word.many)", systemImage: "checklist") { app.showSessions() }
        }
        SessionActions(team: team, session: session)
    }
}

/// The page of them at the left of a wide screen, while one of its sessions is open at the right and the model between them.
struct SessionsSide: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        SessionsList(team: team, isSide: true)
            .safeAreaBar(edge: .top) { // NATIVE: blurs the rows that scroll beneath
                // The cross of the open session is over the session. This column only goes away, as the projects do.
                HStack(spacing: 0) {
                    PageTitle(words: team.word.titles)
                    Spacer(minLength: 8)
                    ButtonGroup { GroupButton("Hide \(team.word.many)", symbol: "sidebar.left") { app.showsProjects = false } }
                }
                .padding(.horizontal, Theme.pad)
                .topRow()
            }
    }
}

/// The sessions beside the model on a wide screen, in the place of the other panels.
struct SessionsColumn: View {
    let team: Team
    @Environment(AppModel.self) private var app
    /// The keyboard of a phone on its side leaves room for the card to write in and not for the title too.
    @State private var isTitled = true

    var body: some View {
        Group {
            if let session = app.session {
                SessionPage(team: team, session: session, isInFront: true).id(app.trail.last)
            } else {
                SessionsList(team: team)
            }
        }
        .headed(isShown: isTitled) { top }
        // As high as the room it is given, whatever is in it.
        .frame(minHeight: 0, maxHeight: .infinity)
        .onGeometryChange(for: Bool.self) { $0.size.height >= Theme.talk.titled } action: {
            Loops.note("titled", "\($0)")
            isTitled = $0
        }
    }

    private var top: some View {
        let row = panelRow(beside: .sessions(isSession: app.session != nil, isNested: app.trail.count > 1), wantsWhole: false, hasParameters: false)
        // Opened from the project itself, the way back is the cross.
        let words = app.trail.dropLast().last?.session.map { "Back to \($0.title)" } ?? "All \(team.word.many)"
        return PanelHeader(back: row.hasBack ? (words: words, go: { app.goBack() }) : nil, close: app.closeSessions) {
            if let session = app.session { SessionTitle(team: team, session: session) } else { PageTitle(words: team.word.titles) }
        } actions: {
            if row.hasMenu, let session = app.session { RoundSessionMenu(team: team, session: session, closes: row.closesInMenu) }
        }
    }
}

/// The same as screens of their own, where there is no room beside the model: what the person opened, each on top of where they
/// opened it from (D249).
struct SessionScreens: ViewModifier {
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.navigationDestination(for: SessionPlace.self) { place in // NATIVE
            if let team = app.agent.team { SessionScreen(team: team, place: place) }
        }
    }
}

/// One of those screens: a session, or the page of all of them.
private struct SessionScreen: View {
    let team: Team
    let place: SessionPlace
    @Environment(AppModel.self) private var app

    var body: some View {
        Group {
            if let session = place.session {
                SessionPage(team: team, session: session, isInFront: app.trail.last == place)
            } else {
                SessionsList(team: team).background(Theme.canvas)
            }
        }
        .navigationTitle(place.session?.title ?? team.word.titles)
        .navigationBarTitleDisplayMode(.inline)
        .barTitle(between: .one, and: place.session == nil ? .none : .one) {
            Group { if let session = place.session { SessionTitle(team: team, session: session) } else { PageTitle(words: team.word.titles) } }.environment(app)
        }
        .toolbar {
            if let session = place.session {
                ToolbarItem(placement: .topBarTrailing) { SessionMenu(team: team, session: session).environment(app) }
            }
        }
    }
}

/// Something the person opened on top of the project: a session, or the page of all of them.
nonisolated struct SessionPlace: Hashable {
    /// How many lie beneath it. The same session can be opened again further up.
    let depth: Int
    /// `nil` is the page of all.
    let session: TeamMember?

    static func == (one: Self, other: Self) -> Bool { one.depth == other.depth && one.session === other.session }
    func hash(into hasher: inout Hasher) {
        hasher.combine(depth)
        hasher.combine(session.map(ObjectIdentifier.init))
    }
}

extension AppModel {
    /// The screens on top of the project, the last one in front.
    var sessionScreens: [SessionPlace] {
        get { document != nil && agent.team != nil ? trail : [] }
        set {
            // The person went back.
            if newValue.count < sessionScreens.count { goBack(leaving: newValue.count) }
        }
    }
}
