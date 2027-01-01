import RevZeroCore
import SwiftUI

extension View {
    /// A long hold shows how the conversation of a session stands, with what can be done to it, so that nobody has to open one
    /// to find out whether it is the right one. Looking at it this way does not count as having seen it.
    func previews(_ session: TeamMember, of team: Team) -> some View {
        modifier(HoldsPreview(name: session.title) {
            SessionPreview(team: team, session: session)
        } actions: { app in
            Button("Open", systemImage: "text.bubble") { app.open(session) }
            SessionActions(team: team, session: session, isRow: true)
        })
    }

    /// The same for the project's own conversation. `open` is what a tap on the row does.
    func previewsConversation(of document: ModelDocument, open: @escaping () -> Void) -> some View {
        modifier(HoldsPreview(name: document.about.name) {
            ConversationPanel(document: document)
        } actions: { app in
            Button("Open", systemImage: "text.bubble", action: open)
            Button("Project settings", systemImage: "gearshape") { app.projectInSettings = document.about }
        })
    }
}

/// The system's own menu under a hold, with a conversation above it.
private struct HoldsPreview<Preview: View, Actions: View>: ViewModifier {
    let name: String
    @ViewBuilder let preview: () -> Preview
    @ViewBuilder let actions: (AppModel) -> Actions
    @Environment(AppModel.self) private var app
    @Environment(\.window) private var window

    func body(content: Content) -> some View {
        content
            .holdMenu(in: .rect(cornerRadius: Theme.rowRadius)) {
                actions(app).environment(app)
            } preview: {
                // The system shows it outside of the page, where nothing around the page reaches it.
                // An iPad gives it less room than it asks for, and would cut a fixed size at every edge.
                preview().environment(app)
                    .frame(minWidth: 0, idealWidth: size.width, maxWidth: size.width, minHeight: 0, idealHeight: size.height, maxHeight: size.height)
                    .background(Theme.canvas)
            }
            #if DEBUG && os(iOS)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { DemoHold.places[name] = $0 }
            #endif
    }

    /// Enough for the last messages, and room below for the menu.
    private var size: CGSize {
        CGSize(width: min(max(window.width - 32, 280), 380), height: min(max(window.height * 0.5, 180), 460))
    }
}

/// The end of a session's conversation, under its name and where it stands.
private struct SessionPreview: View {
    let team: Team
    let session: TeamMember

    var body: some View {
        VStack(spacing: 0) {
            MarkedRow {
                SessionSymbol(team: team, session: session)
            } words: {
                VStack(alignment: .leading, spacing: 1) {
                    Text(team.name(of: session)).styled(.name)
                    Text(team.line(about: session)).styled(.detail)
                }
                .lineLimit(2)
            }
            .surface(.rows)
            .padding(.horizontal, Theme.pad).padding(.vertical, Theme.gap)
            Divider()
            SessionTalk(team: team, session: session)
        }
    }
}

/// What can be done to a session, wherever it is offered.
struct SessionActions: View {
    let team: Team
    let session: TeamMember
    /// Its page has Stop beside the words to write, and a row has no other place for it.
    var isRow = false
    @Environment(AppModel.self) private var app

    var body: some View {
        Section {
            Button("Rename", systemImage: "pencil") { app.sessionToRename = session }
            if session.role == .thread {
                Button { app.sessionToSwitch = session } label: {
                    Label("Model", systemImage: "cpu")
                    Text(team.modelTitle(of: session))
                }
                if team.standing(of: session) == .resolved {
                    Button("Reopen", systemImage: "arrow.uturn.backward") { team.reopen(session) }
                } else {
                    Button("Mark as resolved", systemImage: "checkmark") {
                        // Nothing is lost by it at rest, and work that runs ends.
                        if team.isMoving(session) { app.sessionToResolve = session } else { team.resolve(session) }
                    }
                }
            }
        }
        if isRow, team.isAtWork(session.id) || session.isQueued {
            Button("Stop", systemImage: "stop", role: .destructive) { team.stop(session.id) }
        }
    }
}

/// Asks for the new name or model of a session, and whether its work may end. Not beside its row, which goes to another heading when its work ends, and would take
/// the question along.
struct AsksAboutSession: ViewModifier {
    @Environment(AppModel.self) private var app
    @State private var name = ""

    func body(content: Content) -> some View {
        content
            .alert(
                "Rename \(app.agent.team?.word.one ?? "session")",
                isPresented: Binding(get: { app.sessionToRename != nil }, set: { if !$0 { app.sessionToRename = nil } }), presenting: app.sessionToRename
            ) { session in
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Rename") {
                    if let team = team(of: session) { team.rename(session, to: name) }
                }
            }
            .alert(
                "Mark as resolved?", isPresented: Binding(get: { app.sessionToResolve != nil }, set: { if !$0 { app.sessionToResolve = nil } }), presenting: app.sessionToResolve
            ) { session in
                Button("Cancel", role: .cancel) {}
                Button("Mark as resolved") { if let team = team(of: session) { team.resolve(session) } }
            } message: { _ in
                Text("Its work stops.")
            }
            .sheet(isPresented: Binding(get: { app.sessionToSwitch != nil }, set: { if !$0 { app.sessionToSwitch = nil } })) { // NATIVE
                if let session = app.sessionToSwitch, let team = team(of: session) {
                    ModelChooser(project: app.document?.id, recipient: .init(team: team, session: session)) { app.sessionToSwitch = nil }.environment(app)
                }
            }
            .onChange(of: app.sessionToRename.map(ObjectIdentifier.init)) { if let session = app.sessionToRename { name = session.title } }
    }

    /// The assistant may have opened another project by now.
    private func team(of session: TeamMember) -> Team? { app.agent.team.flatMap { team in team.members.contains { $0 === session } ? team : nil } }
}
