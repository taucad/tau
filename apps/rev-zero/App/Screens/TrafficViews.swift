import RevZeroCore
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
    /// `false` when others stand between it and the answer, on the same arc.
    var isNearest = true
    @Environment(AppModel.self) private var app

    /// Of the one session, or how many there are. Nothing else stands here: how a session is doing is in the list of them.
    private var name: String { passed.sign(in: team) }

    var body: some View {
        let sessions = passed.compactMap { team.session(numbered: $0.other) }
        Button {
            if passed.count > 1 { app.drawer = .passed(passed) } else if let session = sessions.first { app.open(session) }
        } label: {
            ArcLine(words: name, side: side, isPersons: isPersons, isNearest: isNearest)
        }
        .buttonStyle(.plain)
        .disabled(sessions.isEmpty)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(side == .above ? "From \(name)" : "Sent to \(name)")
        .accessibilityHint(passed.count == 1 ? "Opens the \(team.word.one)" : "Shows the \(team.word.many)")
    }
}

/// The sessions that were started, each with its full name on an arm of one arc. They are never only counted: the person has
/// not heard of them before. A tap opens one.
struct StartedRows: View {
    let team: Team
    let passed: [Passed]
    /// What the answer rests on besides. They stand over those that were started.
    var sources: [Passed] = []
    let side: ArcRow.Side
    var isPersons = false
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: 0) {
            if !sources.isEmpty { ArcRow(team: team, passed: sources, side: side, isPersons: isPersons, isNearest: false) }
            ForEach(Array(passed.enumerated()), id: \.element.id) { place, item in
                let session = team.session(numbered: item.other)
                let name = session?.title ?? item.title
                Button { if let session { app.open(session) } } label: {
                    ArcLine(words: name, side: side, isPersons: isPersons, isNearest: place == (side == .below ? 0 : passed.count - 1), isFurthest: sources.isEmpty && place == (side == .below ? passed.count - 1 : 0))
                }
                .buttonStyle(.plain)
                .disabled(session == nil)
                .accessibilityLabel("Started \(name)")
                .accessibilityHint("Opens the \(team.word.one)")
            }
        }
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

/// Plain words at the end of an arc from a message. Several hang on one line, each at its own arm.
private struct ArcLine: View {
    let words: String
    let side: ArcRow.Side
    let isPersons: Bool
    /// The one at the message, and the one where the line ends.
    var isNearest = true
    var isFurthest = true
    /// Something did not arrive.
    var hasWarning = false

    /// Above and below a single name, in the part of the line that touches the message.
    private var usual: CGFloat { (Theme.talk.sessionsNear - Theme.talk.sessionsWords) / 2 }
    /// To the message, or half the way to the next name.
    private var near: CGFloat { isNearest ? usual : Theme.talk.sessionsBetween / 2 }
    /// The last one has more room for the finger, at the side away from the message.
    private var far: CGFloat { isFurthest ? usual + Theme.talk.sessionsFar : Theme.talk.sessionsBetween / 2 }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if hasWarning { Image(systemName: "exclamationmark.triangle").warningSign(beside: .detail).accessibilityHidden(true) }
            Text(words)
                .multilineTextAlignment(isPersons ? .trailing : .leading)
                .fixedSize(horizontal: false, vertical: true)
                .styled(.words, .back)
        }
            // The name of a session, as in the list of them.
            .surface(.rows)
            .padding(isPersons ? .trailing : .leading, Theme.talk.arcWords)
            .frame(maxWidth: .infinity, minHeight: Theme.talk.sessionsWords, alignment: isPersons ? .trailing : .leading)
            .padding(side == .below ? .top : .bottom, near)
            .padding(side == .below ? .bottom : .top, far)
            .background(alignment: isPersons ? .trailing : .leading) {
                Arc(side: side, isMirrored: isPersons, isNearest: isNearest, goesOn: !isFurthest, near: near, far: far)
                    .drawnAsBranch(in: Theme.branch)
                    .frame(width: Theme.talk.arcEnd)
                    .accessibilityHidden(true)
            }
            .contentShape(.rect)
    }
}

/// An even quarter of a round between a message and its sessions: down from those above it, or up from those below it. Under
/// a message it is the same shape turned over. When more follow, the line goes on past it to the next.
// CUSTOM: the system draws no line between a message and what came of it.
private struct Arc: Shape {
    let side: ArcRow.Side
    let isMirrored: Bool
    let isNearest: Bool
    let goesOn: Bool
    /// What is empty above and below the name, from the message on.
    let near: CGFloat
    let far: CGFloat

    nonisolated func path(in area: CGRect) -> Path {
        let (start, free) = (CGFloat(Theme.talk.arcStart), CGFloat(Theme.talk.arcFree))
        let left = isMirrored ? area.maxX - start : area.minX + start
        let end = isMirrored ? area.minX : area.maxX
        // As if it stood under the message. Over one everything is upside down.
        func height(_ y: CGFloat) -> CGFloat { side == .below ? area.minY + y : area.maxY - y }
        // Beside a name of several lines the round part keeps its size, and the straight one grows.
        let middle = near + (area.height - near - far) / 2
        let (first, round) = (isNearest ? free : 0, middle - CGFloat(isNearest ? Theme.talk.arcHeight : Theme.talk.armHeight))
        let edge = height(round)
        return Path { path in
            path.move(to: CGPoint(x: left, y: height(first)))
            path.addLine(to: CGPoint(x: left, y: edge))
            // This far along both sides of the corner, the curve is as round as a circle.
            let bend = 0.5523
            path.addCurve(
                to: CGPoint(x: end, y: height(middle)),
                control1: CGPoint(x: left, y: edge + (height(middle) - edge) * bend), control2: CGPoint(x: end + (left - end) * bend, y: height(middle))
            )
            guard goesOn else { return }
            path.move(to: CGPoint(x: left, y: edge))
            path.addLine(to: CGPoint(x: left, y: height(area.height)))
        }
    }
}

private extension AppModel {
    /// The messages that one line or arc stands for.
    func show(_ passed: [Passed]) {
        // An answer that went to one other stands above. There is nothing more to show than the way there.
        if passed.count == 1, passed[0].text.isEmpty { open(number: passed[0].other) } else { drawer = .messages(passed) }
    }
}

/// The sessions that a message wrote to, on an arc down from it: the other way round than those an answer rests on. A tap
/// shows the messages, and VoiceOver hears the whole of it.
struct SentRow: View {
    let team: Team
    let passed: [Passed]
    let isPersons: Bool
    @Environment(AppModel.self) private var app

    var body: some View {
        Button { app.show(passed) } label: {
            ArcLine(words: passed.sign(in: team), side: .below, isPersons: isPersons, hasWarning: passed.contains { $0.kind == .lost })
        }
        .buttonStyle(.plain)
        .accessibilityLabel(passed.summary(in: team, main: app.document?.about.name))
        .accessibilityHint(passed.count == 1 && passed[0].text.isEmpty ? "Opens the \(team.word.one)" : "Shows the messages")
    }
}

/// What passed between this session and others, in one quiet line. A tap shows the messages. Where sessions share the work of
/// the project it only names or counts them, and VoiceOver hears the rest.
struct MessagesLine: View {
    let team: Team
    let passed: [Passed]
    let form: LineForm
    @Environment(AppModel.self) private var app

    var body: some View {
        Button {
            app.show(passed)
        } label: {
            HStack(spacing: 6) {
                if passed.contains(where: { $0.kind == .lost }) {
                    Image(systemName: "exclamationmark.triangle").mark(beside: .detail).foregroundStyle(Theme.warning).accessibilityHidden(true)
                }
                Text(form == .words ? summary : passed.sign(in: team)).multilineTextAlignment(.leading)
                Image(systemName: "chevron.right").mark(beside: .detail)
            }
            .quietLine()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(summary)
        .accessibilityHint(passed.count == 1 && passed[0].text.isEmpty ? "Opens the other side" : "Shows the messages")
    }

    private var summary: String { passed.summary(in: team, main: app.document?.about.name) }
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
                        .styled(.detail)
                        // One alone was asked for, so it is open at once.
                        FoldedWords(lines: Int(Theme.talk.foldPassed), isOpen: passed.count == 1) {
                            let groups = SaidGroup.all(in: item.text.isEmpty ? "The answer in the conversation." : item.text.withoutSessionLinks)
                            VStack(alignment: .leading, spacing: Theme.talk.within) {
                                ForEach(Array(groups.enumerated()), id: \.offset) { _, group in SaidWords(group: group) }
                            }
                        }
                        .styled(.words)
                        .contextMenu { // NATIVE
                            if !item.text.isEmpty { Button("Copy", systemImage: "doc.on.doc") { Host.copy(item.text.withoutSessionLinks) } }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, Theme.talk.margin).padding(.vertical, Theme.talk.within)
        }
        .surface(.rows)
    }

    private func way(_ item: Passed) -> some View {
        Button { app.open(number: item.other) } label: {
            HStack(spacing: 6) {
                Text(item.way(in: team, main: app.document?.about.name)).lineLimit(1)
                Image(systemName: "chevron.right").mark(beside: .detail)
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
        kind == .lost && team.session(numbered: other) == nil ? "Did not arrive" : [self].summary(in: team, main: main)
    }
}

extension [Passed] {
    /// Only with whom: the name of one session, or how many there are, "4 threads". A message that went to nobody has no
    /// session. Then the messages are counted, so that the sign of warning does not stand at the name of one that got its own.
    @MainActor func sign(in team: Team) -> String {
        guard !contains(where: { $0.kind == .lost && team.session(numbered: $0.other) == nil }) else { return count == 1 ? "1 message" : "\(count) messages" }
        let others = team.once(self)
        return switch others.count {
        case 1: team.session(numbered: others[0].other)?.title ?? (others[0].title.isEmpty ? "1 \(team.word.one)" : others[0].title)
        default: team.word.count(others.count)
        }
    }

    /// All of it in a few words. What happened once with one session has its name, and the rest is counted: "3 messages from
    /// 2 threads, sent to Lid". `main` is what the project's own conversation is called.
    @MainActor fileprivate func summary(in team: Team, main: String?) -> String {
        func name(_ item: Passed) -> String {
            // What comes from there was sent by the one that leads, so it is named by what it is, with the project beside it.
            item.other == 0 ? item.isSent ? main ?? "the main conversation" : main.map { "coordinator (\($0))" } ?? "the coordinator" : team.session(numbered: item.other)?.title ?? (item.title.isEmpty ? "another \(team.word.one)" : item.title)
        }
        /// `act` is said before the names, and `counted` before them when there are several messages.
        func say(_ act: String, _ counted: ((Int) -> String)?, _ holds: (Passed) -> Bool) -> String? {
            let its = filter(holds)
            guard !its.isEmpty else { return nil }
            let others = team.once(its)
            // The main conversation is no thread, so it is not counted as one.
            let names = others.filter { $0.other == 0 }.map(name) + (others.count { $0.other != 0 } > 0 ? [team.word.count(others.count { $0.other != 0 })] : [])
            return switch passedForm(times: UInt32(its.count), others: UInt32(others.count)) {
            case .name: "\(act) \(name(its[0]))"
            case .countAndName: "\(counted?(its.count) ?? act) \(name(its[0]))"
            case .counts: "\(counted?(its.count) ?? act) \(names.joined(separator: " and "))"
            }
        }
        let isMessage: Set<Passed.Kind> = [.task, .words, .report]
        let nowhere = count { $0.kind == .lost && team.session(numbered: $0.other) == nil }
        let parts = [
            say("From", { "\($0) messages from" }) { !$0.isSent && isMessage.contains($0.kind) },
            say("Question from", { "\($0) questions from" }) { !$0.isSent && $0.kind == .question },
            say("Sent to", { "Sent \($0) messages to" }) { $0.isSent && isMessage.contains($0.kind) },
            say("Asked", { "Sent \($0) questions to" }) { $0.isSent && $0.kind == .question },
            say("Stopped", nil) { $0.kind == .stop },
            say("Resolved", nil) { $0.kind == .resolve },
            say("Did not reach", { "\($0) messages did not reach" }) { $0.kind == .lost && team.session(numbered: $0.other) != nil },
            nowhere == 0 ? nil : nowhere == 1 ? "1 message did not arrive" : "\(nowhere) messages did not arrive",
        ]
        .compactMap(\.self)
        return parts.enumerated().map { $0 == 0 ? $1 : $1.prefix(1).lowercased() + $1.dropFirst() }.joined(separator: ", ")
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
                        if let session { Text(team.line(about: session)).styled(.detail) }
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .systemWords(on: .page)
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
                if let name = link.report, let document = app.document {
                    app.showReports(of: document.id, at: name)
                    return .handled
                }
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
