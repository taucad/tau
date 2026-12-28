import SwiftUI

/// The sessions that a message went to or came from, on an arc from the message. A single one is named and opens. Of
/// several the person picks one in a drawer.
struct ArcRow: View {
    nonisolated enum Side { case above, below }

    let team: Team
    let passed: [Passed]
    let side: Side
    /// The arc grows from the bubble at its own side, so under the person's words it stands at the right.
    var isPersons = false
    @Environment(AppModel.self) private var app

    /// Of the one session, or how many there are. Nothing else stands here: how a session is doing is in the list of them.
    private var name: String { passed.count == 1 ? team.session(numbered: passed[0].other)?.title ?? passed[0].title : team.word.count(passed.count) }

    var body: some View {
        let sessions = passed.compactMap { team.session(numbered: $0.other) }
        Button {
            if passed.count > 1 { app.drawer = .passed(passed) } else if let session = sessions.first { app.open(session) }
        } label: {
            ArcLine(words: name, side: side, isPersons: isPersons)
        }
        .buttonStyle(.plain)
        .disabled(sessions.isEmpty)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(side == .above ? "From \(name)" : "Sent to \(name)")
        .accessibilityHint(passed.count == 1 ? "Opens the \(team.word.one)" : "Shows the \(team.word.many)")
    }
}

/// Under a message of the person's that an agent passed on: where they wrote it. A tap goes there.
struct ForwardedRow: View {
    let team: Team
    let origin: Forwarded
    @Environment(AppModel.self) private var app

    var body: some View {
        let isKnown = origin.conversation == 0 || team.session(numbered: origin.conversation) != nil
        Button {
            app.open(number: origin.conversation)
            if origin.conversation == 0 { app.messageToShow = origin.entry }
        } label: {
            ArcLine(words: "Forwarded from \(name)", side: .below, isPersons: true)
        }
        .buttonStyle(.plain)
        .disabled(!isKnown)
        .accessibilityHint(isKnown ? "Opens it there" : "")
    }

    private var name: String { origin.conversation == 0 ? "project chat" : team.session(numbered: origin.conversation)?.title ?? origin.title }
}

/// Plain words at the end of an arc from a message.
private struct ArcLine: View {
    let words: String
    let side: ArcRow.Side
    let isPersons: Bool

    var body: some View {
        Text(words).lineLimit(1)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .padding(isPersons ? .trailing : .leading, Theme.talk.arcWords)
            .frame(maxWidth: .infinity, minHeight: Theme.talk.sessionsNear, alignment: isPersons ? .trailing : .leading)
            .background(alignment: isPersons ? .trailing : .leading) {
                Arc(side: side, isMirrored: isPersons)
                    .stroke(Color.primary.opacity(0.4), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                    .frame(width: Theme.talk.arcEnd)
                    .accessibilityHidden(true)
            }
            // Room for the finger, at the side away from the message.
            .padding(side == .below ? .bottom : .top, Theme.talk.sessionsFar)
            .contentShape(.rect)
    }
}

/// An even quarter of a round between a message and its sessions: down from those above it, or up from those below it. Under
/// a message it is the same shape turned over.
// CUSTOM: the system draws no line between a message and what came of it.
private struct Arc: Shape {
    let side: ArcRow.Side
    let isMirrored: Bool

    nonisolated func path(in area: CGRect) -> Path {
        let (start, free) = (CGFloat(Theme.talk.arcStart), CGFloat(Theme.talk.arcFree))
        let left = isMirrored ? area.maxX - start : area.minX + start
        let end = isMirrored ? area.minX : area.maxX
        let edge = side == .below ? area.minY + free : area.maxY - free
        return Path { path in
            path.move(to: CGPoint(x: left, y: edge))
            // This far along both sides of the corner, the curve is as round as a circle.
            let round = 0.5523
            path.addCurve(
                to: CGPoint(x: end, y: area.midY),
                control1: CGPoint(x: left, y: edge + (area.midY - edge) * round), control2: CGPoint(x: end + (left - end) * round, y: area.midY)
            )
        }
    }
}

/// What passed between this session and others, in one quiet line. A tap shows the messages.
struct MessagesLine: View {
    let team: Team
    let passed: [Passed]
    @Environment(AppModel.self) private var app

    var body: some View {
        Button {
            // An answer that went to one other stands above. There is nothing more to show than the way there.
            if passed.count == 1, passed[0].text.isEmpty { app.open(number: passed[0].other) } else { app.drawer = .messages(passed) }
        } label: {
            HStack(spacing: 6) {
                Text(summary).lineLimit(2).multilineTextAlignment(.leading)
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
            }
            .quietLine()
        }
        .buttonStyle(.plain)
        .accessibilityHint(passed.count == 1 && passed[0].text.isEmpty ? "Opens the other side" : "Shows the messages")
    }

    /// Whom it heard from and wrote to, each once.
    private var summary: String {
        passed.map { $0.way(in: team, main: app.document?.project.name) }.reduce(into: [String]()) { ways, way in
            let next = ways.isEmpty ? way : way.prefix(1).lowercased() + way.dropFirst()
            if !ways.contains(where: { $0.lowercased() == next.lowercased() }) { ways.append(next) }
        }
        .joined(separator: ", ")
    }
}

/// The messages that one line stands for: which way each went, when, and its first lines.
struct MessagesList: View {
    let team: Team
    let passed: [Passed]
    @Environment(AppModel.self) private var app

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.talk.margin) {
                ForEach(passed) { item in
                    VStack(alignment: .leading, spacing: 0) {
                        // Large words need the whole width for the name.
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: Theme.gap) { way(item); Spacer(minLength: 0); time(item) }
                            VStack(alignment: .leading, spacing: 0) { way(item); time(item) }
                        }
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        // One alone was asked for, so it is open at once.
                        FoldedWords(lines: Int(Theme.talk.foldPassed), isOpen: passed.count == 1) {
                            let groups = SaidGroup.all(in: item.text.isEmpty ? "The answer in the conversation." : item.text.withoutSessionLinks)
                            VStack(alignment: .leading, spacing: Theme.talk.within) {
                                ForEach(Array(groups.enumerated()), id: \.offset) { _, group in SaidWords(group: group) }
                            }
                        }
                            .font(.subheadline)
                            .contextMenu { // NATIVE
                                if !item.text.isEmpty { Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = item.text.withoutSessionLinks } }
                            }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, Theme.talk.margin).padding(.vertical, Theme.talk.within)
        }
    }

    private func way(_ item: Passed) -> some View {
        Button { app.open(number: item.other) } label: {
            HStack(spacing: 6) {
                Text(item.way(in: team, main: app.document?.project.name)).lineLimit(1)
                Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(item.other != 0 && team.session(numbered: item.other) == nil)
        .accessibilityHint("Opens the other side")
    }

    @ViewBuilder private func time(_ item: Passed) -> some View {
        if let at = item.at {
            let time = Date.FormatStyle.dateTime.hour().minute()
            Text(at, format: Calendar.current.isDateInToday(at) ? time : time.day().month()).lineLimit(1)
        }
    }
}

extension Passed {
    /// Which way it went. `main` is what the project's own conversation is called.
    fileprivate func way(in team: Team, main: String?) -> String {
        let name = other == 0 ? main ?? "the main conversation" : team.session(numbered: other)?.title ?? (title.isEmpty ? "another \(team.word.one)" : title)
        return isSent ? "Sent to \(name)" : "From \(name)"
    }
}

/// The sessions one row stands for.
struct PassedList: View {
    let team: Team
    let passed: [Passed]
    @Environment(AppModel.self) private var app

    var body: some View {
        List(passed) { item in // NATIVE
            let session = team.session(numbered: item.other)
            Button { if let session { app.open(session) } } label: {
                HStack(spacing: 10) {
                    if let session { SessionSymbol(team: team, session: session) }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(session?.title ?? item.title)
                        if let session { Text(team.line(about: session)).font(.footnote).foregroundStyle(.secondary) }
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Theme.target)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(session == nil)
            .accessibilityElement(children: .combine)
        }
        .scrollContentBackground(.hidden)
    }
}

extension View {
    /// A session that is named in what was said opens with a tap.
    func opensSessions(of team: Team?, in app: AppModel) -> some View {
        environment(\.sessions, team)
            .environment(\.openURL, OpenURLAction { link in // NATIVE
                guard let id = link.session else { return .systemAction }
                if id == 0 || team?.session(numbered: id) != nil { app.open(number: id) }
                return .handled
            })
    }
}

extension AppModel {
    /// Open a session by its number. `0` is the project's own conversation.
    func open(number: UInt32) {
        guard number != 0 else {
            closeSessions()
            panel = .conversation
            return
        }
        if let session = agent.team?.session(numbered: number) { open(session) }
    }
}
