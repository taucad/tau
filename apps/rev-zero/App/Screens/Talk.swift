import RevZeroCore
import SwiftUI

/// A conversation: everything that was said in it, one below the other. The project's own and that of every session are
/// this same view, so a rule that holds in one holds in all. It has no measures of its own (D230).
struct Talk<Now: View>: View {
    let parts: [TalkPart]
    let team: Team?
    /// Sessions share the work of this conversation, so the app's own lines in it have no words.
    var isLed = false
    /// A message to be read from its start.
    var message: Binding<ChatEntry.ID?> = .constant(nil)
    @ViewBuilder let now: () -> Now

    /// The person reads further up.
    @State private var isBehind = false
    @State private var ends = Ends()
    /// The message whose start is the nearest one above what is in sight, while the person is on the way up.
    @State private var previous: TalkPart.ID?
    @State private var column = UUID()
    @State private var position = ScrollPosition(edge: .bottom)
    /// The first part that is drawn. Those before it follow as the person comes near them.
    @State private var first: TalkPart.ID?
    @State private var isGrowing = false
    /// The list goes along with its end when it becomes higher (`ride`).
    @State private var isRiding = false
    @Environment(AppModel.self) private var app

    var body: some View {
        #if DEBUG
        let _ = Loops.body("talk", Self._printChanges)
        #endif
        ScrollViewReader { list in
            ScrollView {
                lines
            }
            // It begins at the end. `defaultScrollAnchor` does too, but goes there again with every change, away from what somebody
            // reads further up. So it does not follow the end by itself: `turn` does. A short one stands at the bottom.
            .scrollPosition($position)
            .defaultScrollAnchor(.bottom, for: .alignment)
            // While the person is at the end, though, what is written there moves the list in the very layout that makes it
            // higher. `follow` comes after it, which would be seen with every line.
            .defaultScrollAnchor(isRiding ? .bottom : nil, for: .sizeChanges)
            .onChange(of: isGrowing) { ride() }
            .onChange(of: parts.map(\.id), initial: true) { ends.known = Set($1) }
            .onChange(of: parts.count, initial: true) { first = parts.isEmpty ? nil : parts[begins(keeps: isBehind)].id }
            .onScrollGeometryChange(for: Stand.self) { Stand($0) } action: { turn(from: $0, to: $1, in: list) }
            .onScrollPhaseChange {
                ends.isMoving = $1 != .idle
                if $1 == .interacting { ends.isTaken = true }
                ride()
                // What was said while a finger held the list at its end.
                if $1 == .idle { follow(in: list); drawEarlier() }
            }
            .scrollDismissesKeyboard(.interactively)
            // The start of a long message is far away once its end has been read.
            .overlay(alignment: .top) {
                Way(isOffered: previous != nil, alignment: .top) {
                    PreviousButton { if let previous { Task { await go(to: previous, in: list) } } }
                        .padding(.top, Theme.talk.within)
                }
            }
            // What is new never pulls anyone away from what they read. This is the way down instead.
            .overlay(alignment: .bottom) {
                Way(isOffered: isBehind, alignment: .bottom) {
                    RoundButton("To the end", symbol: "arrow.down") { withAnimation(Theme.quick) { list.scrollTo(TalkEnd.end, anchor: .bottom) } }
                        .padding(.bottom, Theme.talk.within)
                }
            }
            .ruled(wayUp: previous != nil, wayDown: isBehind)
            .ruled(column: column, of: parts)
            .task(id: message.wrappedValue) {
                guard let wanted = message.wrappedValue else { return }
                if let part = parts.first(where: { $0.id.message == wanted }) { await go(to: part.id, in: list, isShown: false) }
                message.wrappedValue = nil
            }
        }
    }

    private var lines: some View {
        // Not lazy: such a stack guesses how high its parts are and puts its place right by hundreds of points.
        let firstKnown = parts.firstIndex { ends.known?.contains($0.id) == true } ?? parts.endIndex
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(parts.enumerated().dropFirst(begins(keeps: true))), id: \.element.id) { place, part in
                let space = place == 0 ? 0 : TalkPart.space(parts[place - 1], part)
                view(of: part, space: space)
                    .ruled(part, in: column)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(TalkEnd.end)).minY } action: { ends.starts[part.id] = $0 }
                    .onDisappear { ends.starts[part.id] = nil }
                    // An answer that is written opens by itself.
                    .modifier(ComesIn(
                        isNew: part.said?.writer == nil && comesIn(isNew: ends.known?.contains(part.id) == false, hasKnownAbove: firstKnown < place),
                        space: space, closer: closer(at: place)
                    ))
            }
        }
        .styled(.words)
        .surface(.talk)
        .padding(Theme.talk.margin)
        // A line of words stays short enough to read on an iPad.
        .frame(maxWidth: Theme.barWidth)
        .frame(maxWidth: .infinity)
        .coordinateSpace(.named(TalkEnd.end))
        .id(TalkEnd.end)
    }

    /// How much closer the part below the one at `place` stands to what is above it now than it did without this one.
    private func closer(at place: Int) -> CGFloat {
        guard place > 0, place + 1 < parts.count else { return 0 }
        return TalkPart.space(parts[place - 1], parts[place + 1]) - TalkPart.space(parts[place], parts[place + 1])
    }

    /// The place of the first part that is drawn.
    private func begins(keeps: Bool) -> Int {
        Int(firstDrawn(count: UInt32(parts.count), first: parts.firstIndex { $0.id == first }.map(UInt32.init), keeps: keeps))
    }

    private var needsEarlier: Bool {
        guard let stand = ends.stand, !ends.isSent else { return false }
        return drawsEarlier(first: UInt32(begins(keeps: true)), above: whole(stand.place + stand.top), room: UInt32(max(whole(stand.room), 0)), isHeld: isHeld)
    }

    /// Draws what was said before, once the list has come to rest near the first part that is drawn.
    private func drawEarlier() {
        guard ends.growth == nil, needsEarlier else { return }
        ends.growth = Task {
            // When it opens, it is not at its end at once.
            try? await Task.sleep(for: .milliseconds(100))
            while needsEarlier { await draw(from: begins(keeps: true)) }
            ends.growth = nil
        }
    }

    /// Draws the part at `place` and some before it, and leaves what is in sight where it is.
    private func draw(from place: Int) async {
        ends.corrections = 0
        isGrowing = true
        first = parts[Int(earlierDrawn(first: UInt32(place)))].id
        // Until they are laid out and the list is calm again. On a busy device that takes as long as it takes: what came after
        // a fixed time moved what somebody read, and the same parts were asked for once more.
        (ends.hasGrown, ends.calm) = (false, 0)
        var turns: UInt32 = 0
        while !growthIsOver(hasGrown: ends.hasGrown, calm: ends.calm, turns: turns) {
            try? await Task.sleep(for: .milliseconds(25))
            turns += 1
            ends.calm += 1
        }
        isGrowing = false
    }

    private func whole(_ length: CGFloat) -> Int32 { Int32(min(max(length, -1_000_000), 1_000_000)) }

    private func go(to part: TalkPart.ID, in list: ScrollViewProxy, isShown: Bool = true) async {
        ends.isTaken = false
        ends.isSent = true
        ends.isFollowed = false
        ride()
        defer { ends.isSent = false; ride() }
        if let place = parts.firstIndex(where: { $0.id == part }), place < begins(keeps: true) { await draw(from: place) }
        withAnimation(isShown ? Theme.quick : nil) { list.scrollTo(part, anchor: .top) }
        // When something new comes in at the same moment, the list stays at its end instead.
        try? await Task.sleep(for: .milliseconds(350))
        // Whoever has taken hold of the list since then is not pulled back.
        if ends.isTaken { return }
        list.scrollTo(part, anchor: .top)
        try? await Task.sleep(for: .milliseconds(100))
    }

    /// The list moved, or its height did. The core says how much of that the person did, whether the end is left, and when the
    /// way to the start before is offered.
    private func turn(from before: Stand, to stand: Stand, in list: ScrollViewProxy) {
        // In hundredths a slow finger is seen too. What the list does by itself is nobody going up: when it changes
        // its size, when a card comes in the bar below, or when a page opens over it.
        Loops.note("stand", "\(before) to \(stand)")
        let isResized = (before.height, before.room, before.top, before.bottom) != (stand.height, stand.room, stand.top, stand.bottom)
        let step = isResized || isGrowing || !(isTheirs || ends.isSent) ? 0 : Int32(clamping: Int((stand.place - before.place) * 100))
        ends.top = stand.place + stand.top
        ends.moved = movedBy(moved: ends.moved, step: step)
        let below = whole(stand.below)
        if isGrowing, before.height != stand.height { (ends.hasGrown, ends.calm) = (true, 0) }
        if isGrowing, before.height != stand.height, ends.corrections < 8 {
            // What is in sight stays as far from the end as it was. This has to be in the same layout, or it would be seen to
            // jump, so it is done only so many times.
            ends.corrections += 1
            position.scrollTo(y: stand.place + stand.top + stand.below - before.below)
        }
        // The system goes along with the end by itself, but not as the list first becomes higher than its room, nor by less than
        // a point. Put right in the same layout that is never seen. The list only ever grows here, so this comes to an end.
        if isRiding, ends.isRiding, stand.height > before.height, stand.room == before.room, stand.below >= 1, stand.below < stand.room {
            position.scrollTo(y: stand.place + stand.top + stand.below)
        }
        let isFar = hasLeftEnd(hadLeft: ends.isBehind, behind: UInt32(max(below, 0)))
        // For a moment nothing may be drawn that has a place. That says nothing about what is above.
        let above = ends.starts.isEmpty ? ends.previous : ends.moved < 0 || ends.previous != nil ? start(above: ends.top) : nil
        let offers = offersPrevious(isOffered: ends.previous != nil, moved: ends.moved / 100, hasLeft: isFar, hasPrevious: above != nil)
        let now = offers ? above : nil
        // Once it has gone it takes a new way up to bring it back, not one more point of the same.
        if ends.previous != nil, now == nil { ends.moved = 0 }
        #if DEBUG
        let starts = parts.indices.compactMap { place in ends.starts[parts[place].id].map { "\(place):\(Int($0 - ends.top))" } }
        Ruler.moved("\(Int(stand.place)),\(Int(stand.height)),\(below),\(ends.moved / 100),\(now == nil ? 0 : 1),\(isFar ? 1 : 0),\(Int(stand.room)),\(Int(stand.top)),\(Int(stand.bottom)),\(starts.joined(separator: "/"))", in: column)
        #endif
        if now != ends.previous || isFar != ends.isBehind {
            (ends.previous, ends.isBehind) = (now, isFar)
            AfterLayout.tell { [ends] in
                if previous != ends.previous { previous = ends.previous }
                if isBehind != ends.isBehind { isBehind = ends.isBehind }
            }
        }
        ends.isFollowed = followsEnd(followed: ends.isFollowed && !ends.isSent, below: below, step: step, isHeld: isTheirs)
        ends.stand = stand
        ride()
        #if DEBUG
        // One without any room is on a page that is not open.
        DemoStream.stood(stand.below, height: stand.height, isFollowed: ends.isFollowed, in: column, as: "\(isRiding ? "r" : "-")\(ends.isRiding ? "r" : "-")\(ends.isMoving ? "m" : "-")\(ends.way == nil ? "-" : "w")")
        Ruler.rests[column] = stand.room < 1 ? nil : (stand.below, ends.isFollowed)
        #endif
        follow(in: list)
        drawEarlier()
    }

    private var isHeld: Bool {
        #if DEBUG
        return ends.isMoving || Ruler.isHeld
        #else
        return ends.isMoving
        #endif
    }

    /// Whether a step of the list is somebody's. A Mac may not tell of the wheel of a mouse, so there every step is.
    private var isTheirs: Bool {
        #if os(macOS)
        return true
        #else
        return isHeld
        #endif
    }

    private var belongsAtEnd: Bool {
        guard let stand = ends.stand else { return false }
        return goesToEnd(follows: ends.isFollowed, below: whole(stand.below), isHeld: isHeld, canGoUp: stand.place > 1 - stand.top)
    }

    /// Whether the list goes along with its end by itself. Not under a finger, and not when it becomes higher at its start.
    private func ride() {
        let rides = ends.isFollowed && !ends.isSent && !isGrowing && !isHeld
        guard rides != ends.isRiding else { return }
        ends.isRiding = rides
        AfterLayout.tell { [ends] in if isRiding != ends.isRiding { isRiding = ends.isRiding } }
    }

    /// Brings the list to its end if it belongs there. Never from inside the layout that told so: there the list may ignore it,
    /// or find another height, tell that, be sent again, and never get to draw. So it is sent after it, with a rest between, and
    /// not for ever if it will not go there.
    private func follow(in list: ScrollViewProxy) {
        guard ends.way == nil, belongsAtEnd else { return }
        ends.way = Task {
            for _ in 0..<20 where belongsAtEnd {
                list.scrollTo(TalkEnd.end, anchor: .bottom)
                try? await Task.sleep(for: .milliseconds(50))
            }
            ends.way = nil
        }
    }

    /// Where the last message begins that has its start above `top`. Only what is drawn has a place, and the parts before it
    /// are all further up. A message without words, such as a line of work, is not one to go to.
    private func start(above top: CGFloat) -> TalkPart.ID? {
        guard let first = parts.firstIndex(where: { ends.starts[$0.id] != nil }) else { return nil }
        // A start that has just been gone to stands at the top, or a hair above it.
        let end = parts[first...].firstIndex { ends.starts[$0.id].map { $0 >= top - 1 } ?? true } ?? parts.endIndex
        let said = Set(parts.lazy.filter { $0.id.place == .words }.map(\.id.message))
        return parts[..<end].indices.last { place in
            said.contains(parts[place].id.message) && (place == 0 || parts[place - 1].id.message != parts[place].id.message)
        }.map { parts[$0].id }
    }

    @ViewBuilder private func view(of part: TalkPart, space: CGFloat) -> some View {
        // Before the others, so that an answer stays the same view when it is over and becomes a message.
        if let said = part.said {
            Answer(entry: said.entry, writer: said.writer, isNew: ends.known?.contains(part.id) == false) { [ends] isFirst in
                // It stands closer to what is above it than the line that was there, or further away.
                ends.now.map { $0.height + $0.space - (isFirst ? space : 0) } ?? 0
            }
        } else {
            other(part)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if case .now = part.content { ends.now = (height: $0, space: space) } }
                // What stands above it may change while it is there.
                .onChange(of: space) { if case .now = part.content { ends.now?.space = space } }
                .onDisappear { if case .now = part.content { ends.now = nil } }
        }
    }

    @ViewBuilder private func other(_ part: TalkPart) -> some View {
        switch part.content {
        case .words(let entry): words(entry)
        case .question(let entry, let place): QuestionCard(entry: entry, team: team, place: place)
        case .answer: EmptyView()
        case .pictures(let names): SentPictureGrid(names: names)
        case .pictureCount(let count):
            Label(count == 1 ? "1 picture" : "\(count) pictures", systemImage: "photo")
                .styled(.detail)
                .padding(.trailing, Theme.talk.bubbleSide)
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .sessions(let passed, let side): if let team { ArcRow(team: team, passed: passed, side: side, isPersons: part.isPersons) }
        case .started(let passed, let sources, let side): if let team { StartedRows(team: team, passed: passed, sources: sources, side: side, isPersons: part.isPersons) }
        case .forwarded(let origin): if let team { ForwardedRow(team: team, origin: origin) }
        case .messages(let passed): if let team { MessagesLine(team: team, passed: passed, form: lineForm(line: .messages, isLed: isLed)) }
        case .sent(let passed): if let team { SentRow(team: team, passed: passed, isPersons: part.isPersons) }
        case .work(let log): WorkLine(log: log)
        case .tasks(let tasks, let standing): TasksCard(tasks: tasks, standing: standing)
        case .note(let words), .state(let words): Text(words).quietLine()
        case .matter(let matter): RemedyCard(matter: matter, dismiss: nil)
        case .now: now()
        case .waiting(let message): WaitingMessage(message: message)
        }
    }

    @ViewBuilder private func words(_ entry: ChatEntry) -> some View {
        switch entry.role {
        case .person:
            FoldedWords(lines: Int(Theme.talk.foldPerson)) { SaidLine(words: .written(entry.text)) }
                .filled(Theme.personBubble)
                .holdMenu(in: .rect(cornerRadius: Theme.talk.bubbleRadius)) {
                    Button("Copy", systemImage: "doc.on.doc") { Host.copy(entry.text) }
                    LookBack(entry: entry)
                    if let work = entry.work, !work.steps.isEmpty { Button("Show steps", systemImage: "list.bullet") { app.drawer = .work(work) } }
                }
                .placed(isPersons: true)
        case .assistant: EmptyView()
        case .problem:
            Label { Text(entry.text) } icon: { Image(systemName: "exclamationmark.triangle").warningSign(beside: .words) }
                .bubble(Theme.assistantBubble)
        }
    }
}

private nonisolated enum TalkEnd { case end }

/// Where a list stands, how high it and its room are, and how much of that room the bars above and below it cover.
private nonisolated struct Stand: Equatable {
    let place, height, room, top, bottom: CGFloat

    init(_ list: ScrollGeometry) {
        (place, height, room) = (list.contentOffset.y, list.contentSize.height, list.containerSize.height)
        (top, bottom) = (list.contentInsets.top, list.contentInsets.bottom)
    }

    /// How far the end is below what is seen. The place is that of the screen's top, and the room is without the bars.
    var below: CGFloat { height - room - top - place }
}

/// A button over the conversation that comes and goes. Only it moves then: an animation on the list as well would let the
/// messages slide to their places while a finger scrolls them.
private struct Way<Content: View>: View {
    let isOffered: Bool
    let alignment: Alignment
    @ViewBuilder let button: () -> Content

    var body: some View {
        ZStack(alignment: alignment) {
            // As large as the list, so that the button has its place before it comes.
            Color.clear.allowsHitTesting(false)
            if isOffered { button().transition(.scale(scale: 0.6).combined(with: .opacity)) }
        }
        .animation(Theme.quick, value: isOffered)
    }
}

/// The way to where the message before begins.
private struct PreviousButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("Previous message", systemImage: "arrow.up")
                .styled(.action)
                .padding(.horizontal, Theme.talk.bubbleSide)
                .frame(minHeight: Theme.target)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glass(.regular.interactive(), in: .capsule)
        .surface(.bar)
    }
}

/// Where what is in sight begins, below the top row, and what is drawn there. Not observed, because it changes with every point that is scrolled.
private final class Ends {
    var top: CGFloat = 0
    /// Where each part that is drawn begins.
    var starts: [TalkPart.ID: CGFloat] = [:]
    /// How far the person has moved the list since they last turned round, in hundredths of a point.
    var moved: Int32 = 0
    /// The list is held, or still on its way.
    var isMoving = false
    /// The person is at the end, and stays there when more is said.
    var isFollowed = true
    /// Where the list stands.
    var stand: Stand?
    /// What the buttons will show once the layout is over (`AfterLayout`).
    var isBehind = false
    var previous: TalkPart.ID?
    /// How often the list was put right while the earlier parts now on their way were drawn.
    var corrections = 0
    /// The list has become higher with them, and so many turns of the app ago.
    var hasGrown = false
    var calm: UInt32 = 0
    /// What was in the conversation when it was last laid out. Nothing before the first time.
    var known: Set<TalkPart.ID>?
    /// The room that the line takes which says what goes on.
    var now: (height: CGFloat, space: CGFloat)?
    /// It goes along with its end, or will once the layout is over.
    var isRiding = false
    /// It is being brought to its end.
    var way: Task<Void, Never>?
    /// Earlier parts are being drawn.
    var growth: Task<Void, Never>?
    /// The list is on its way to a message, away from its end.
    var isSent = false
    /// A finger has taken hold of the list since it was last sent somewhere.
    var isTaken = false
}

extension View {
    /// Small words between the messages: high enough for a finger, however small they are.
    func quietLine() -> some View {
        styled(.detail)
            .padding(.vertical, Theme.talk.lineAir)
            .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
            .contentShape(.rect)
    }

    /// The shape behind everything that is said. The person's stands at the right, all others at the left.
    // CUSTOM: the system has no message bubble.
    func bubble(_ colour: Color) -> some View { filled(colour).placed() }

    /// The bubble alone, without the empty room beside it. A menu goes on this, so that a long hold lifts the bubble itself.
    func filled(_ colour: Color) -> some View {
        padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, Theme.talk.bubbleTop)
            .background(colour)
            // A wide table goes to the very edge.
            .clipShape(.rect(cornerRadius: Theme.talk.bubbleRadius))
            .contentShape(.rect(cornerRadius: Theme.talk.bubbleRadius))
    }

    func placed(isPersons: Bool = false) -> some View {
        frame(maxWidth: .infinity, alignment: isPersons ? .trailing : .leading)
            .padding(.leading, isPersons ? Theme.talk.personFree : 0)
    }
}

/// Long words, the first lines of them until the person wants the rest. The last line fades, so that nobody takes it for
/// the end.
// CUSTOM: the system cuts words with three dots and offers no way to the rest.
///
/// It has its height from the first moment. One that is drawn whole and folded afterwards would move everything below it
/// while somebody scrolls.
struct FoldedWords<Words: View>: View {
    let lines: Int
    @State var isOpen = false
    @ViewBuilder let words: () -> Words
    @ScaledMetric(relativeTo: .callout) private var line = 21

    var body: some View {
        RoomLayout {
            ruler(lines + Int(Theme.talk.foldLeast) - 1)
            ViewThatFits(in: .vertical) { // NATIVE
                whole
                VStack(alignment: .leading, spacing: 4) {
                    CutLayout(isCut: !isOpen) {
                        ruler(lines)
                        whole
                    }
                    // Cut, not shortened: the system would put three dots into the line that fades.
                    .mask {
                        VStack(spacing: 0) {
                            Color.black
                            LinearGradient(colors: [.black, .black.opacity(isOpen ? 1 : 0.1)], startPoint: .top, endPoint: .bottom).frame(height: line)
                        }
                    }
                    Text(isOpen ? "Show less" : "Show more")
                        .underline().styled(.detail)
                        .accessibilityAddTraits(.isButton)
                }
                .contentShape(.rect)
                // All of it, because the two words alone are a small thing to hit.
                .onTapGesture { withAnimation(Theme.quick) { isOpen.toggle() } }
            }
        }
    }

    private var whole: some View { words().fixedSize(horizontal: false, vertical: true) }

    /// As high as so many lines, and never seen.
    private func ruler(_ lines: Int) -> some View {
        Text(Array(repeating: "M", count: lines).joined(separator: "\n"))
            .fixedSize()
            .hidden()
            .accessibilityHidden(true)
    }
}

/// Offers the second view as much height as the first one has, and takes the height it then wants.
private nonisolated struct RoomLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard subviews.count == 2 else { return .zero }
        return subviews[1].sizeThatFits(offer(proposal.width, subviews))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard subviews.count == 2 else { return }
        subviews[0].place(at: bounds.origin, proposal: .unspecified)
        subviews[1].place(at: bounds.origin, proposal: offer(proposal.width, subviews))
    }

    /// The one point is for sums that come back a hair larger than they were.
    private func offer(_ width: CGFloat?, _ subviews: Subviews) -> ProposedViewSize {
        ProposedViewSize(width: width, height: subviews[0].sizeThatFits(.unspecified).height + 1)
    }
}

/// The second view, no higher than the first one while it is cut.
private nonisolated struct CutLayout: Layout {
    let isCut: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard subviews.count == 2 else { return .zero }
        let whole = subviews[1].sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
        return CGSize(width: whole.width, height: isCut ? min(whole.height, subviews[0].sizeThatFits(.unspecified).height) : whole.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard subviews.count == 2 else { return }
        subviews[0].place(at: bounds.origin, proposal: .unspecified)
        subviews[1].place(at: bounds.origin, proposal: ProposedViewSize(width: proposal.width, height: nil))
    }
}

/// Shows the model as it was when something was said, where the scene still has that version.
private struct LookBack: View {
    let entry: ChatEntry
    @Environment(AppModel.self) private var app

    var body: some View {
        if app.document?.canLook(like: entry) == true {
            Button("Show the model as it was", systemImage: Panel.history.symbol) { app.look(like: entry) }
        }
    }
}

/// An answer, with a bubble for each group of it: while it is given, and as a message, which is the same view so that its end
/// moves nothing.
private struct Answer: View {
    /// Nothing while it is given.
    let entry: ChatEntry?
    let writer: Writer?
    /// It begins in a conversation that somebody looks at, so nobody has missed anything of it.
    let isNew: Bool
    /// How much room the line takes that says what goes on. True when it stood in the place of this answer.
    let roomOfNow: (Bool) -> CGFloat
    @State private var held = Held()
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var isStill

    /// What uncovers it, if some of it was still to come when it was first shown.
    private final class Held {
        var isKnown = false
        var uncovering: Uncovering?
    }

    var body: some View {
        if let uncovering {
            Written(uncovering: uncovering, entry: entry, writer: writer)
                .onChange(of: isStill, initial: true) { uncovering.isStill = isStill }
                .onAppear {
                    uncovering.roomOfNow = { roomOfNow(false) }
                    uncovering.appear()
                }
                .onDisappear { uncovering.disappear() }
                .onScrollVisibilityChange(threshold: 0.01) { tell(isInSight: $0) }
                .onDisappear { tell(isInSight: false) }
        } else {
            // Something is always being written when there is no message yet.
            entry.map { SaidBubbles(entry: $0) }
        }
    }

    private var uncovering: Uncovering? {
        if !held.isKnown {
            held.isKnown = true
            if let writer, isNew || writer.isOpen || writer.isWritten {
                held.uncovering = Uncovering(writer, slot: isNew ? max(roomOfNow(true), 0) : 0, isJoining: !isNew)
            }
        }
        return held.uncovering
    }

    /// The bar says what the assistant does only while this does not. Not for a session, which has no bar that does.
    private func tell(isInSight: Bool) {
        guard let writer, app.agent.pen.now === writer || app.agent.pen.writer(of: writer.id) != nil else { return }
        AfterLayout.tell { [app, id = writer.id] in
            if isInSight { app.answerInSight = id } else if app.answerInSight == id { app.answerInSight = nil }
        }
    }
}

/// The words of an answer while they come on the screen, and the message afterwards.
private struct Written: View {
    let uncovering: Uncovering
    let entry: ChatEntry?
    let writer: Writer?

    var body: some View {
        if uncovering.isOver, let entry {
            SaidBubbles(entry: entry)
        } else {
            let groups = SaidGroup.soFar(in: entry?.text ?? saidSoFar(words: writer?.words ?? ""))
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(groups.enumerated()), id: \.offset) { place, group in
                    SaidWords(group: group, isOneOfSeveral: groups.count > 1)
                        .uncovered(by: uncovering, place, of: groups.count)
                        .placed()
                }
            }
            .id(uncovering.turn)
            .modifier(Slot(uncovering: uncovering))
        }
    }

    /// Only this is asked again when the room changes, and not the words.
    private struct Slot: ViewModifier {
        let uncovering: Uncovering

        func body(content: Content) -> some View { content.frame(maxWidth: .infinity, minHeight: uncovering.slot, alignment: .topLeading) }
    }
}

/// A finished answer. A long hold says what wrote it, and copies or reports all of it.
private struct SaidBubbles: View {
    let entry: ChatEntry
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.talk.within) {
            let groups = SaidGroup.all(in: entry.text)
            ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                SaidWords(group: group, isOneOfSeveral: groups.count > 1)
                    .filled(Theme.assistantBubble)
                    .holdMenu(in: .rect(cornerRadius: Theme.talk.bubbleRadius)) {
                        Section(author) {
                            Button("Copy", systemImage: "doc.on.doc") { Host.copy(entry.text.withoutSessionLinks) }
                            LookBack(entry: entry)
                            if let work = entry.work, !work.steps.isEmpty { Button("Show steps", systemImage: "list.bullet") { app.drawer = .work(work) } }
                            Button("Report", systemImage: "flag", action: report)
                        }
                    }
                    .placed()
            }
        }
    }

    /// Tells Tau about an answer that is wrong or offensive, in a mail the person reads and sends. App Review asks for a
    /// way to do this (1.2).
    private func report() {
        guard let mail = AboutPage.mail(
            subject: AboutPage.report, body: "What is wrong with it?\n\n\n\n\(author). The answer:\n\(entry.text.prefix(4000))"
        ) else { return }
        openURL(mail) { isOpened in
            if !isOpened { app.problem = "No mail app is set up here. Write to \(AboutPage.address)." }
        }
    }

    private var author: String {
        switch entry.author {
        case nil: "Model not recorded"
        case ChatEntry.app: "Answered by Rev0 itself"
        case ChatEntry.voice: "Spoken by \(voiceRecipient())’s voice model"
        case let model?: "Answered by \(app.models.name(of: model))"
        }
    }
}
