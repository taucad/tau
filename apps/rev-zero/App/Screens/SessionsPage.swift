import RevZeroCore
import SwiftUI

/// Every session of a project, under headings that say how it stands, those that need the person first. The way back from a
/// session that is opened here leads here (D249).
struct SessionsList: View {
    let team: Team
    /// It stands beside an open session, where there is no room to search as well.
    var isSide = false
    @Environment(AppModel.self) private var app
    /// The headings the person folded or unfolded. What is resolved is folded at first.
    @State private var isOpen: [ThreadStands: Bool] = [:]
    /// What the sessions remember is for them first, and can be long.
    @State private var showsMemory = false
    @State private var isSearching = false
    @State private var words = ""
    @FocusState private var isTyping: Bool

    /// Fewer are seen at one glance.
    private static let worthSearching = 8

    var body: some View {
        let (sessions, headings) = (team.sessions(of: 0), team.headings)
        List { // NATIVE
            Group {
                if wanted.isEmpty {
                    main
                    ForEach(standingHeadings(), id: \.self) { heading in
                        let its = sessions.filter { headings[$0.id] == heading }.sorted { $0.changedAt > $1.changedAt }
                        if !its.isEmpty { group(heading, its) }
                    }
                    if sessions.isEmpty { nothing }
                    if !team.memory.isEmpty, !isSide { memory }
                } else {
                    found
                }
            }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: Theme.pad - 8, bottom: 0, trailing: Theme.pad))
        }
        .plainRows(underBar: true)
        .listSectionSpacing(0)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, Theme.target)
        .surface(.rows)
        .animation(Theme.quick, value: sessions.map { headings[$0.id] })
        .safeAreaBar(edge: .bottom) { // NATIVE: blurs the rows that scroll beneath
            Group {
                if isSearching {
                    SearchBar(hint: "Search \(team.word.many)", words: $words, isTyping: $isTyping) { (isSearching, words) = (false, "") }
                } else if !isSide, team.members.count > Self.worthSearching {
                    HStack {
                        Spacer(minLength: 0)
                        RoundButton("Search \(team.word.many)", symbol: "magnifyingglass", side: Theme.row) { isSearching = true }
                    }
                    .padding(.horizontal, Theme.pad)
                    .bottomRow()
                }
            }
            .overPaper()
        }
        #if DEBUG
        .onAppear {
            if Demo.view == "threads-search" { (isSearching, words) = (true, "in place") }
            showsMemory = Demo.view == "threads-news"
        }
        #endif
    }

    // MARK: - The groups

    @ViewBuilder private func group(_ heading: ThreadStands, _ sessions: [TeamMember]) -> some View {
        let isOpen = isOpen[heading] ?? (heading != .resolved)
        self.heading(heading.title, sessions.count, spoken: team.word.count(sessions.count), isOpen: isOpen) { self.isOpen[heading] = !isOpen }
        if isOpen { ForEach(sessions) { SessionRow(team: team, session: $0) } }
    }

    /// A tap folds and unfolds what is below it.
    private func heading(_ title: String, _ count: Int, spoken: String, isOpen: Bool, turn: @escaping () -> Void) -> some View {
        Button { withAnimation(Theme.quick, turn) } label: {
            HStack(spacing: 6) {
                Text("\(title) · \(count)").styled(.detail)
                Image(systemName: "chevron.down").mark(beside: .detail).rotationEffect(.degrees(isOpen ? 0 : -90)).accessibilityHidden(true)
                Spacer(minLength: 0)
            }
            .padding(.leading, 8).padding(.top, Theme.rows.headingAbove).padding(.bottom, Theme.rows.headingBelow)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title), \(spoken)")
        .accessibilityValue(isOpen ? "Shown" : "Hidden")
        .accessibilityAddTraits(.isHeader)
    }

    /// The project's own conversation, which all others come from.
    @ViewBuilder private var main: some View {
        if let document = app.document {
            mainRow.previewsConversation(of: document, open: openMain)
        } else {
            mainRow
        }
    }

    private func openMain() {
        app.closeSessions()
        app.panel = .conversation
    }

    private var mainRow: some View {
        Button(action: openMain) {
            MarkedRow {
                Image(systemName: "text.bubble").styled(.words, .back)
            } words: {
                VStack(alignment: .leading, spacing: 1) {
                    Text(app.document?.about.name ?? "").styled(.name)
                    Text(app.agent.activity?.words ?? "The main conversation").styled(.detail).lineLimit(1).contentTransition(.opacity)
                }
            }
            .padding(Theme.rows.pad)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    private var nothing: some View {
        Text("Rev0 works alone here so far. With Workers or Threads as its team, it gives parts of the work to other \(team.word.many), and they appear here while they work.")
            .styled(.detail)
            .padding(.leading, 8).padding(.vertical, Theme.gap)
    }

    @ViewBuilder private var memory: some View {
        heading("Project memory", team.memory.count, spoken: team.memory.count == 1 ? "1 entry" : "\(team.memory.count) entries", isOpen: showsMemory) { showsMemory.toggle() }
        if showsMemory { remembered }
    }

    @ViewBuilder private var remembered: some View {
        ForEach(team.memory.reversed()) { entry in
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(entry.title).styled(.words)
                    if entry.isKept == true { Image(systemName: "pin.fill").mark(beside: .detail).accessibilityLabel("Pinned") }
                }
                SaidLine(words: .written(entry.text)).styled(.detail)
            }
            .padding(.leading, 8).padding(.vertical, 6)
            .accessibilityElement(children: .combine)
            .swipeActions {
                Button("Delete", systemImage: "trash", role: .destructive) { team.forget(entry) }
                Button(entry.isKept == true ? "Unpin" : "Pin", systemImage: entry.isKept == true ? "pin.slash" : "pin") { team.keep(entry, entry.isKept != true) }.tint(.gray)
            }
        }
        Text("What the \(team.word.many) of this project remember. They are always told of what is pinned and of the newest, and can read the rest. Swipe to pin or delete one.").styled(.detail).padding(.leading, 8).padding(.vertical, Theme.gap)
    }

    // MARK: - Searching

    private var wanted: String { isSearching ? words.trimmingCharacters(in: .whitespacesAndNewlines) : "" }

    /// By name first, then those in which the words were said. Also those that another session started.
    @ViewBuilder private var found: some View {
        let all = team.members.filter { $0.id != 0 }.sorted { $0.changedAt > $1.changedAt }
        let named = all.filter { $0.title.localizedStandardContains(wanted) }
        let said = all.filter { session in !named.contains { $0 === session } && session.chat.contains { $0.text.localizedStandardContains(wanted) } }
        ForEach(named + said) { SessionRow(team: team, session: $0, isAlone: true) }
        if named.isEmpty, said.isEmpty { Text("No \(team.word.one) has these words.").styled(.detail).padding(8) }
    }
}

/// One session on that page: its mark, its full name, where it stands, and whether there is something new. Those it started
/// unfold below it.
private struct SessionRow: View {
    let team: Team
    let session: TeamMember
    /// Without those it started.
    var isAlone = false
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    /// Folded or unfolded by the person. Otherwise it is open while anything inside goes on.
    @State private var isOpen: Bool?

    var body: some View {
        let inside = isAlone ? [] : team.sessions(of: session.id)
        let isOpen = isOpen ?? inside.contains(where: team.isLive)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Button { app.open(session) } label: { label }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the \(team.word.one)")
                    .previews(session, of: team)
                if !inside.isEmpty { fold(inside.count, isOpen) }
            }
            if isOpen, !inside.isEmpty { SessionBranches(team: team, sessions: inside) }
        }
    }

    private var label: some View {
        MarkedRow {
            SessionSymbol(team: team, session: session)
        } words: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(team.name(of: session)).styled(.name).multilineTextAlignment(.leading)
                    Text(team.line(about: session)).styled(.detail).lineLimit(1).contentTransition(.opacity)
                }
                Spacer(minLength: 0)
                // Where the words are large the model goes first, and then the age.
                VStack(alignment: .trailing, spacing: 1) {
                    if session.role == .thread, !textSize.isAccessibilitySize { Text(team.modelTitle(of: session)).styled(.count).lineLimit(1) }
                    HStack(spacing: 6) {
                        if !team.isAtWork(session.id), textSize < .accessibility3 { Text(age).styled(.count).lineLimit(1) }
                        if team.showsDot(session) {
                            MarkInLine(side: 8, role: .count) { Circle().fill(Theme.taskMark) }.accessibilityElement().accessibilityLabel("Something new")
                        }
                    }
                }
                // The name is cut before these are.
                .fixedSize(horizontal: true, vertical: false)
            }
        }
        .padding(Theme.rows.pad)
        .frame(minHeight: Theme.target)
        .contentShape(.rect)
        .background {
            // The page and the open session are side by side on a wide screen, so the page says which one it is.
            if app.session === session { Theme.fill.clipShape(.rect(cornerRadius: Theme.pictureRadius, style: .continuous)) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(app.session === session ? .isSelected : [])
    }

    /// Such as "5h".
    private var age: String {
        let time = Date.now.timeIntervalSince(session.changedAt)
        return time < 60 ? "now" : Duration.seconds(time).formatted(.units(allowed: [.days, .hours, .minutes], width: .narrow, maximumUnitCount: 1))
    }

    private func fold(_ count: Int, _ isOpen: Bool) -> some View {
        Button { withAnimation(Theme.quick) { self.isOpen = !isOpen } } label: {
            HStack(spacing: 4) {
                Text(count, format: .number).styled(.count)
                Image(systemName: "chevron.down").mark(beside: .count).rotationEffect(.degrees(isOpen ? 0 : -90))
            }
            .padding(.leading, 12)
            .frame(minWidth: Theme.target, minHeight: Theme.target, alignment: .trailing)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(team.word.count(count)) inside \(session.title)")
        .accessibilityValue(isOpen ? "Shown" : "Hidden")
    }
}

/// How a session stands, in one sign that is the same wherever its name is. The core says which (`session_standing`).
struct SessionSymbol: View {
    let team: Team
    let session: TeamMember

    var body: some View { StandingSign(standing: team.standing(of: session)) }
}

/// Each has a shape of its own, so that nobody needs the colour. One at rest has none, and keeps its place.
struct StandingSign: View {
    let standing: ThreadStands
    @ScaledMetric(relativeTo: .subheadline) private var side = 24

    var body: some View {
        Group {
            switch standing {
            case .open(.working): Wheel(size: .small) // NATIVE
            case .open(.needsYou): symbol("questionmark.circle.fill").warningSign(beside: .name)
            case .open(.failed): symbol("exclamationmark.triangle.fill").warningSign(beside: .name)
            case .open(.idle): Color.clear
            case .resolved: symbol("checkmark.circle.fill").styled(.name, .back)
            }
        }
        .frame(width: side, height: side)
        .accessibilityElement()
        .accessibilityLabel(standing.title)
    }

    private func symbol(_ name: String) -> some View {
        Image(systemName: name).imageScale(.large).contentTransition(.symbolEffect(.replace)) // NATIVE
    }
}
