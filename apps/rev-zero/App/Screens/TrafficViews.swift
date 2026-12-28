import SwiftUI

/// The sessions that one answer went to or came from, on an arc from the answer. A single one is named and opens. Of
/// several the person picks one in a drawer.
struct ArcRow: View {
    nonisolated enum Side { case above, below }

    let team: Team
    let passed: [Passed]
    let side: Side
    @Environment(AppModel.self) private var app

    /// Of the one session, or how many there are.
    private var name: String { passed.count == 1 ? team.session(numbered: passed[0].other)?.title ?? passed[0].title : "\(passed.count) sessions" }

    var body: some View {
        let sessions = passed.compactMap { team.session(numbered: $0.other) }
        Button {
            if passed.count > 1 { app.drawer = .passed(passed) } else if let session = sessions.first { app.open(session) }
        } label: {
            HStack(spacing: 6) {
                Text(name).lineLimit(1)
                if let shown = sessions.max(by: { team.urgency(of: $0) < team.urgency(of: $1) }) {
                    // One at work needs no mark: how far its tasks are says so.
                    if team.state(of: shown) != .working {
                        SessionSymbol(team: team, session: shown)
                    } else if passed.count == 1, !shown.tasks.isEmpty {
                        Text("\(shown.tasks.count { $0.state == .done })/\(shown.tasks.count)").monospacedDigit()
                    }
                    if team.state(of: shown) == .waitingOnYou { Text("Waiting on you").foregroundStyle(Theme.warning).lineLimit(1) }
                }
                Spacer(minLength: 0)
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .padding(.leading, Arc.width + 8)
            .frame(minHeight: 36)
            .background(alignment: .leading) {
                Arc(side: side)
                    .stroke(Color.primary.opacity(0.3), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                    .frame(width: Arc.width)
                    .accessibilityHidden(true)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(sessions.isEmpty)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(side == .above ? "From \(name)" : "Sent to \(name)")
        .accessibilityHint(passed.count == 1 ? "Opens the session" : "Shows the sessions")
    }
}

/// From the edge of the words to a session: down from those above it, or up to those below it.
// CUSTOM: the system draws no line between a message and what came of it.
private struct Arc: Shape {
    static let width: CGFloat = 22
    let side: ArcRow.Side

    nonisolated func path(in area: CGRect) -> Path {
        // Just inside the round corner of the bubble.
        let (left, middle) = (area.minX + 8, area.midY)
        let edge = side == .below ? area.minY : area.maxY
        return Path { path in
            path.move(to: CGPoint(x: left, y: edge))
            path.addQuadCurve(to: CGPoint(x: area.maxX, y: middle), control: CGPoint(x: left, y: middle))
        }
    }
}

/// What a session heard from the one that started it or one beside it, and what it wrote to them, in one line. A tap shows
/// every message, with the way to the other side.
struct TrafficLine: View {
    let team: Team
    let passed: [Passed]
    @State var isOpen = false
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // An answer that went to one other stands above. There is nothing more to show than the way there.
            if passed.count == 1, passed[0].text.isEmpty {
                Button { app.open(number: passed[0].other) } label: { summary(symbol: "chevron.right", isTurned: false) }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the other side")
            } else {
                Button { withAnimation(Theme.quick) { isOpen.toggle() } } label: { summary(symbol: "chevron.right", isTurned: isOpen) }
                    .buttonStyle(.plain)
                    .accessibilityValue(isOpen ? "Shown" : "Hidden")
                if isOpen {
                    ForEach(passed) { item in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(phrase(item, isFirst: true)).font(.footnote.weight(.medium))
                            Text(item.text.isEmpty ? "The answer above." : LocalizedStringKey(item.text)).font(.subheadline).textSelection(.enabled)
                        }
                        .foregroundStyle(.secondary)
                        .accessibilityElement(children: .combine)
                    }
                    ForEach(others, id: \.self) { other in
                        Button("View \(name(of: other))") { app.open(number: other) }
                            .font(.subheadline)
                            .frame(minHeight: 32)
                    }
                }
            }
        }
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func summary(symbol: String, isTurned: Bool) -> some View {
        var seen: [String] = []
        for item in passed {
            let phrase = phrase(item, isFirst: seen.isEmpty)
            if !seen.contains(where: { $0.lowercased() == phrase.lowercased() }) { seen.append(phrase) }
        }
        return HStack(spacing: 6) {
            Text(seen.joined(separator: ", ")).multilineTextAlignment(.leading)
            Image(systemName: symbol).font(.caption2.weight(.semibold)).rotationEffect(.degrees(isTurned ? 90 : 0))
            Spacer(minLength: 0)
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .frame(minHeight: 36)
        .contentShape(.rect)
    }

    private func phrase(_ item: Passed, isFirst: Bool) -> String {
        let name = name(of: item.other)
        return isFirst ? (item.isSent ? "Sent to \(name)" : "From \(name)") : (item.isSent ? "sent to \(name)" : "from \(name)")
    }

    private var others: [UInt32] { passed.map(\.other).reduce(into: []) { if !$0.contains($1) { $0.append($1) } } }

    private func name(of id: UInt32) -> String {
        guard id != 0 else { return app.document?.project.name ?? "the main conversation" }
        return team.session(numbered: id)?.title ?? passed.first { $0.other == id }?.title ?? "another session"
    }
}

/// Work that ended without a word.
struct WorkOnly: View {
    let team: Team
    let work: WorkLog
    /// The session it was done in.
    let place: UInt32

    var body: some View {
        let traffic = team.traffic(work.passed, of: place)
        VStack(alignment: .leading, spacing: 0) {
            if !work.steps.isEmpty { WorkLine(log: work) }
            if case let all = team.once(traffic.from + traffic.to), !all.isEmpty { ArcRow(team: team, passed: all, side: .below) }
            if !traffic.beside.isEmpty { TrafficLine(team: team, passed: traffic.beside) }
        }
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

extension Team {
    /// Which of several sessions the sign beside their number is for.
    fileprivate func urgency(of session: TeamMember) -> Int {
        switch state(of: session) {
        case .waitingOnYou: 3
        case .working: 2
        case .idle: 1
        case .resolved: 0
        }
    }
}

extension View {
    /// A session that is named in what was said opens with a tap.
    func opensSessions(of team: Team?, in app: AppModel) -> some View {
        environment(\.openURL, OpenURLAction { link in // NATIVE
            guard link.scheme == nil, let id = link.fragment().flatMap({ UInt32($0) }) else { return .systemAction }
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
