import RevZeroCore
import SwiftUI

/// The threads that a request was shared out to, under the answer to it. A tap opens one.
struct ThreadBranches: View {
    let team: Team
    let threads: [TeamMember]
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(threads, id: \.id) { thread in
                Button { app.thread = thread } label: {
                    HStack(spacing: 8) {
                        ThreadSymbol(team: team, thread: thread)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(thread.title).font(.subheadline.weight(.medium))
                            Text(team.line(about: thread)).font(.footnote).foregroundStyle(.secondary).contentTransition(.opacity)
                        }
                        .lineLimit(1)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 6)
                    .frame(minHeight: Theme.target)
                    .padding(.leading, Branch.width + 6)
                    .background(alignment: .leading) {
                        Branch(goesOn: thread.id != threads.last?.id)
                            .stroke(Color.primary.opacity(0.25), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                            .frame(width: Branch.width)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Opens the thread")
            }
        }
        .animation(Theme.quick, value: threads.map(\.id))
    }
}

/// A line that comes down from the words above and turns to a thread at the right.
// CUSTOM: the system draws no line between a message and what came of it.
private struct Branch: Shape {
    static let width: CGFloat = 38
    /// Another thread follows below.
    let goesOn: Bool

    nonisolated func path(in area: CGRect) -> Path {
        let (left, middle, turn) = (area.minX + 20, area.midY, min(14, area.midY - area.minY))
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

/// Moving dots while a thread is at work, and where it stands otherwise.
private struct ThreadSymbol: View {
    let team: Team
    let thread: TeamMember
    @Environment(\.accessibilityReduceMotion) private var isStill
    @ScaledMetric(relativeTo: .body) private var width = 24

    var body: some View {
        let state = team.state(of: thread)
        Image(systemName: state.symbol)
            .symbolEffect(.variableColor.iterative, options: .repeating, isActive: team.isMoving(thread) && !isStill) // NATIVE
            .foregroundStyle(state == .waitingOnYou ? Theme.warning : state == .resolved ? .secondary : .primary)
            .frame(width: width)
            .accessibilityLabel(state.title)
    }
}

/// Every thread of a project, by where it stands.
struct ThreadsList: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        let groups = Dictionary(grouping: team.threads, by: team.state(of:))
        List { // NATIVE
            ForEach(ThreadState.allCases, id: \.self) { state in
                if let threads = groups[state] {
                    Section {
                        ForEach(threads, id: \.id) { thread in
                            Button { app.thread = thread } label: { row(thread) }.buttonStyle(.plain)
                        }
                    } header: {
                        HStack {
                            Text(state.title)
                            Spacer()
                            Text(threads.count, format: .number)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            if !team.notes.isEmpty {
                Section {
                    ForEach(team.notes.reversed()) { note in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(note.title)
                            Text(note.text).font(.footnote).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                        .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { team.forget(note) } }
                    }
                } header: {
                    Text("Shared notes")
                } footer: {
                    Text("What the threads keep for each other. Swipe to delete one.")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .overlay {
            if groups.isEmpty, team.notes.isEmpty {
                ContentUnavailableView("No threads", systemImage: "text.bubble", description: Text("With Threads chosen as its team, the assistant starts one for each big part of the work."))
            }
        }
    }

    private func row(_ thread: TeamMember) -> some View {
        HStack(spacing: Theme.gap) {
            ThreadSymbol(team: team, thread: thread)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Text(thread.title).lineLimit(1)
                    Spacer(minLength: 8)
                    Text(thread.changedAt, format: .relative(presentation: .numeric, unitsStyle: .narrow)).font(.caption).foregroundStyle(.tertiary)
                }
                Text(team.line(about: thread)).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// What was said in one thread, with a bar of its own to write in.
struct ThreadPage: View {
    let team: Team
    let thread: TeamMember
    @Environment(AppModel.self) private var app
    @Environment(\.isPanelBeside) private var isPanelBeside
    @State private var draft = ""
    @FocusState private var isTyping: Bool

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.gap) {
                ForEach(thread.chat) { ChatLine(entry: $0) }
                if team.isAtWork(thread.id) {
                    HStack(spacing: 8) {
                        ThreadSymbol(team: team, thread: thread)
                        Text(team.line(about: thread)).font(.footnote).foregroundStyle(.secondary).contentTransition(.opacity)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(Theme.pad)
            .frame(maxWidth: Theme.barWidth)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.canvas)
        .safeAreaBar(edge: .bottom) { // NATIVE: blurs the messages that scroll beneath
            VStack(spacing: 8) {
                // Beside the model the assistant's own bar says it.
                if !isPanelBeside, let problem = app.agent.problem {
                    AgentNote(content: .init(text: problem, isProblem: true), dismiss: app.agent.dismiss)
                        .background(Theme.card, in: .rect(cornerRadius: Theme.target / 2))
                }
                composer
            }
            .padding(.horizontal, 8)
            .bottomRow()
            .frame(maxWidth: Theme.barWidth)
        }
        .onChange(of: app.agent.needsPermission) {
            // The question is asked on the screen beneath.
            if $1, !isPanelBeside { app.closeThreads() }
        }
    }

    private var composer: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.cardRadius)
        return HStack(alignment: .bottom, spacing: 0) {
            TextField("Reply in this thread", text: $draft, axis: .vertical)
                .lineLimit(1...5)
                .font(.callout)
                .focused($isTyping)
                .padding(.leading, Theme.pad).padding(.vertical, 12)
            if team.isAtWork(thread.id), !isReady {
                Button { team.stop(thread.id) } label: { Chip(symbol: "stop.fill", isMain: true) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop this thread")
            } else {
                Button(action: send) { Chip(symbol: "arrow.up", isMain: true).opacity(isReady ? 1 : 0.3) }
                    .buttonStyle(.plain)
                    .disabled(!isReady)
                    .accessibilityLabel("Send")
            }
        }
        .padding(4)
        .contentShape(.rect)
        .onTapGesture { isTyping = true }
        // CUSTOM: paper and a hairline, as the assistant's own bar.
        .background(Theme.card, in: shape)
        .overlay { shape.strokeBorder(Theme.line) }
        .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
    }

    private var isReady: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        guard isReady else { return }
        team.say(draft.trimmingCharacters(in: .whitespacesAndNewlines), to: thread.id)
        draft = ""
        isTyping = false
    }
}

/// Closes a thread that has nothing left to do. The person can write to it again at any time.
private struct ResolveButton<Face: View>: View {
    let team: Team
    let thread: TeamMember
    @ViewBuilder let face: (_ resolve: @escaping () -> Void) -> Face

    var body: some View {
        let state = team.state(of: thread)
        if state == .idle || state == .waitingOnYou { face { team.resolve(thread.id) } }
    }
}

/// The threads beside the model on a wide screen, in the place of the other panels.
struct ThreadsColumn: View {
    let team: Team
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if app.thread != nil {
                    RoundButton("All threads", symbol: "chevron.left") {
                        app.showsThreads = true
                        app.thread = nil
                    }
                }
                Text(app.thread?.title ?? "Threads").font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let thread = app.thread {
                    ResolveButton(team: team, thread: thread) { RoundButton("Mark as resolved", symbol: "checkmark", action: $0) }
                }
                RoundButton("Close", symbol: "xmark", action: app.closeThreads)
            }
            .padding(.horizontal, Theme.pad).padding(.top, 8).padding(.bottom, Theme.gap)
            if let thread = app.thread {
                ThreadPage(team: team, thread: thread).id(ObjectIdentifier(thread))
            } else {
                ThreadsList(team: team)
            }
        }
    }
}

/// The same as screens of their own, where there is no room beside the model.
struct ThreadScreens: ViewModifier {
    @Environment(AppModel.self) private var app
    @Environment(\.isPanelBeside) private var isPanelBeside

    func body(content: Content) -> some View {
        content
            .navigationDestination(isPresented: Binding(get: { !isPanelBeside && app.showsThreads }, set: { if !$0, !isPanelBeside { app.closeThreads() } })) { // NATIVE
                if let team = app.agent.team {
                    ThreadsList(team: team)
                        .navigationTitle("Threads")
                        .navigationBarTitleDisplayMode(.inline)
                        .navigationDestination(isPresented: isThreadOpen(fromList: true)) { thread }
                }
            }
            .navigationDestination(isPresented: isThreadOpen(fromList: false)) { thread }
    }

    private func isThreadOpen(fromList: Bool) -> Binding<Bool> {
        Binding(get: { !isPanelBeside && app.showsThreads == fromList && app.thread != nil }, set: { if !$0, !isPanelBeside { app.thread = nil } })
    }

    @ViewBuilder private var thread: some View {
        if let team = app.agent.team, let thread = app.thread {
            ThreadPage(team: team, thread: thread)
                .navigationTitle(thread.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        ResolveButton(team: team, thread: thread) { Button("Mark as resolved", systemImage: "checkmark", action: $0) }
                    }
                }
        }
    }
}
