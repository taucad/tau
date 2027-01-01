import RevZeroCore
import SwiftUI

/// Lets the words of an answer come on the screen: they fade in along their lines, and the bubble grows with them.
///
/// All that has come is laid out at once and lies under a mask. With every picture only the edge of the mask and the size of
/// the bubble change, so no word is set again. `core/src/protocol/pour.rs` says how far each goes, with proofs.
///
/// A layout only leaves here what it found (`take`). What is shown changes between two layouts, when the screen asks for its
/// next picture. So no layout can ask for another one, and each comes to its end (`specs/layout`).
@Observable
final class Uncovering {
    /// One bubble of it. Each is observed by itself.
    @Observable
    final class Cover {
        fileprivate(set) var size = CGSize.zero
        fileprivate(set) var gap: CGFloat = 0
        fileprivate(set) var whole: CGFloat = 0
        fileprivate(set) var edges: [RevealEdge] = []

        fileprivate func take(_ bubble: RevealedBubble) {
            let size = CGSize(width: bubble.size.width, height: bubble.size.height)
            if self.size != size { self.size = size }
            if gap != bubble.gap { gap = bubble.gap }
            if whole != bubble.whole { whole = bubble.whole }
            if edges != bubble.edges { edges = bubble.edges }
        }
    }

    /// The height that the answer keeps at least: that of what stood in its place.
    private(set) var slot: CGFloat
    /// All of it is there and no more comes, so it is a message like any other.
    private(set) var isOver = false

    /// Which answer it is. Another one is laid out from nothing, also when it begins with the same words.
    private(set) var turn = 0

    @ObservationIgnored private(set) var isUncovered = false
    @ObservationIgnored var isStill = false
    /// How much room the line takes that says what goes on.
    @ObservationIgnored var roomOfNow: () -> CGFloat = { 0 }

    @ObservationIgnored private var covers: [Int: Cover] = [:]
    @ObservationIgnored private var found: [Int: Found] = [:]
    @ObservationIgnored private var count = 0
    @ObservationIgnored private var isLaidOut = true
    @ObservationIgnored private let writer: Writer
    @ObservationIgnored private let reveal: Reveal
    @ObservationIgnored private var clock: FrameClock?

    /// What a layout found in a bubble, from the bubble's own corner.
    struct Found: Equatable {
        var lines: [CGRect] = []
        var grounds: [CGRect] = []
        var size = CGSize.zero
    }

    /// `isJoining`: some of it was there before anybody looked.
    init(_ writer: Writer, slot: CGFloat, isJoining: Bool) {
        (self.writer, self.slot) = (writer, slot)
        reveal = Reveal(slot: slot, isJoining: isJoining)
    }

    func cover(_ place: Int) -> Cover {
        if let cover = covers[place] { return cover }
        let cover = Cover()
        covers[place] = cover
        return cover
    }

    // MARK: - What the layout tells

    func take(_ lines: [CGRect], size: CGSize, in place: Int, of count: Int) {
        var new = found[place] ?? Found()
        (new.lines, new.size) = (lines, size)
        guard found[place] != new || self.count != count else { return }
        found[place] = new
        self.count = count
        isLaidOut = false
        wake()
    }

    func take(grounds: [CGRect], in place: Int) {
        guard found[place, default: Found()].grounds != grounds else { return }
        found[place, default: Found()].grounds = grounds
        isLaidOut = false
        wake()
    }

    // MARK: - What the writer tells

    /// Another answer takes the place of this one.
    func renew() {
        reveal.renew()
        (isOver, turn) = (false, turn + 1)
        found = [:]
        (count, isUncovered) = (0, false)
        slot = reveal.slot()
        for cover in covers.values { cover.take(RevealedBubble(size: RevealSize(width: 0, height: 0), gap: 0, whole: 0, edges: [])) }
    }

    /// The line under it leaves.
    func takeRoom() {
        reveal.takeRoom(height: roomOfNow())
        slot = reveal.slot()
    }

    // MARK: - Pictures

    func appear() {
        writer.shows(in: self)
        wake()
    }

    func disappear() {
        writer.isGone(from: self)
        clock?.stop()
        clock = nil
        reveal.join()
    }

    func wake() {
        guard clock == nil, !isOver else { return }
        clock = FrameClock { [weak self] in self?.draw(after: $0) == true }
    }

    /// Returns false when the next picture would be the same.
    private func draw(after time: Double) -> Bool {
        #if DEBUG
        let start = ContinuousClock.now
        if DemoStream.isFrozen { return true }
        #endif
        // Only when every bubble was laid out with the same words.
        if !isLaidOut, count > 0, (0..<count).allSatisfy({ found[$0]?.size.height ?? 0 > 0 }) {
            isLaidOut = true
            let spans = (0..<count).flatMap { place in
                (found[place]?.lines ?? []).map { span($0, in: place, isGround: false) } + (found[place]?.grounds ?? []).map { span($0, in: place, isGround: true) }
            }
            reveal.lay(spans: spans, wholes: (0..<count).map { place in
                let size = found[place]?.size ?? .zero
                return RevealSize(width: size.width, height: size.height)
            })
        }
        let picture = reveal.step(time: time, isHeld: holdsBack(isOpen: writer.isOpen, silent: writer.silent), isComing: isWritten(isOpen: writer.isOpen, silent: writer.silent, isUncovered: true), isStill: isStill)
        for (place, bubble) in picture.bubbles.enumerated() { cover(place).take(bubble) }
        if slot != picture.slot { slot = picture.slot }
        isUncovered = picture.isUncovered && isLaidOut
        #if DEBUG
        DemoStream.drew(picture, of: self, after: time, taking: ContinuousClock.now - start)
        #endif
        guard picture.isResting, isLaidOut else { return true }
        if !writer.isOpen { isOver = true }
        clock = nil
        return false
    }

    private func span(_ place: CGRect, in bubble: Int, isGround: Bool) -> RevealSpan {
        RevealSpan(bubble: UInt32(bubble), isGround: isGround, left: place.minX, right: place.maxX, top: place.minY, bottom: place.maxY)
    }
}

/// Tells when the screen wants its next picture, and how many seconds have passed since the last. Until `draw` says that there
/// is nothing left to show.
private final class FrameClock: NSObject {
    private let draw: (Double) -> Bool
    private var link: CADisplayLink?
    private var last: CFTimeInterval?

    init(draw: @escaping (Double) -> Bool) {
        self.draw = draw
        super.init()
        #if os(macOS)
        link = NSScreen.main?.displayLink(target: self, selector: #selector(step))
        #else
        link = CADisplayLink(target: self, selector: #selector(step))
        #endif
        link?.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link?.add(to: .main, forMode: .common)
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    @objc private func step(_ link: CADisplayLink) {
        let time = last.map { link.targetTimestamp - $0 } ?? link.targetTimestamp - link.timestamp
        last = link.targetTimestamp
        if !draw(time) { stop() }
    }
}

// MARK: - The bubble

extension View {
    /// A bubble that is being written. The words in it have their place from the start, and it uncovers them.
    func uncovered(by uncovering: Uncovering, _ place: Int, of count: Int) -> some View {
        let cover = uncovering.cover(place)
        return padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, Theme.talk.bubbleTop)
            .backgroundPreferenceValue(Text.LayoutKey.self) { layouts in // NATIVE: where the system has set each line
                GeometryReader { room in
                    let lines = layouts.flatMap { set in
                        let corner = room[set.origin]
                        return set.layout.map { $0.typographicBounds.rect.offsetBy(dx: corner.x, dy: corner.y) }
                    }
                    let _ = uncovering.take(lines, size: room.size, in: place, of: count)
                    Color.clear
                }
            }
            .backgroundPreferenceValue(SaidGrounds.self) { grounds in
                GeometryReader { room in
                    let _ = uncovering.take(grounds: grounds.map { room[$0] }, in: place)
                    Color.clear
                }
            }
            .modifier(UnderMask(cover: cover))
            .modifier(InBubble(cover: cover))
    }

    /// It lies behind words, or is no words at all, and is seen with the first line that it holds.
    func isGround() -> some View { anchorPreference(key: SaidGrounds.self, value: .bounds) { [$0] } }

    /// It is there only to be measured, so nothing uncovers it.
    func isNoLine() -> some View { transformPreference(Text.LayoutKey.self) { $0 = [] } }
}

/// Where code, tables, formulas and lines across lie.
nonisolated struct SaidGrounds: PreferenceKey {
    static let defaultValue: [Anchor<CGRect>] = []
    static func reduce(value: inout [Anchor<CGRect>], nextValue: () -> [Anchor<CGRect>]) { value += nextValue() }
}

/// Only this is asked again for every picture, and not the words in it.
private struct UnderMask: ViewModifier {
    let cover: Uncovering.Cover

    func body(content: Content) -> some View { content.mask(alignment: .topLeading) { UncoveredLines(cover: cover) } }
}

// CUSTOM: the system uncovers words only letter by letter, with a renderer that draws all of them again each time.
private struct UncoveredLines: View {
    let cover: Uncovering.Cover
    /// Wider than any bubble, so that a place in a line is one in this too.
    private static var width: CGFloat { 2_048 }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.frame(width: Self.width, height: cover.whole.rounded())
            ForEach(cover.edges, id: \.top) { edge in
                // Whole points, so that no line is seen where two of them meet.
                let (top, bottom) = (edge.top.rounded(), edge.bottom.rounded())
                LinearGradient(
                    colors: [.black, .clear], startPoint: UnitPoint(x: edge.full / Self.width, y: 0.5),
                    endPoint: UnitPoint(x: max(edge.front, edge.full + 1) / Self.width, y: 0.5)
                )
                .frame(width: Self.width, height: max(bottom - top, 0))
                .offset(y: top)
            }
        }
    }
}

private struct InBubble: ViewModifier {
    let cover: Uncovering.Cover

    func body(content: Content) -> some View {
        BubbleRoom(size: cover.size) { content }
            .background(Theme.assistantBubble)
            .clipShape(.rect(cornerRadius: min(Theme.talk.bubbleRadius, cover.size.height / 2)))
            // It has just begun to open.
            .opacity(min(1, cover.size.height / Theme.target))
            .padding(.top, cover.gap)
    }
}

/// As large as it is told to be. What is in it is as large as it will be in the end, so it is set only once.
private nonisolated struct BubbleRoom: Layout {
    let size: CGSize

    func sizeThatFits(proposal _: ProposedViewSize, subviews _: Subviews, cache _: inout ()) -> CGSize { size }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: proposal.width, height: nil))
    }
}

/// Lets something new come into a conversation: its room opens and it fades in. With Reduce Motion it only fades in.
struct ComesIn: ViewModifier {
    /// The room above it.
    let space: CGFloat
    /// What the one below it stands closer to what is above since this came between the two.
    let closer: CGFloat
    @State private var share: CGFloat
    @Environment(\.accessibilityReduceMotion) private var isStill

    init(isNew: Bool, space: CGFloat, closer: CGFloat) {
        (self.space, self.closer) = (space, closer)
        _share = State(initialValue: isNew ? 0 : 1)
    }

    func body(content: Content) -> some View {
        OpeningRoom(share: isStill ? 1 : share, space: space, closer: closer) { content }
            .opacity(share)
            .onAppear { if share < 1 { withAnimation(Theme.quick) { share = 1 } } }
    }
}

/// A part of the height of what is in it, so that all below and the end of the list go along with every picture.
private nonisolated struct OpeningRoom: Layout {
    var share: CGFloat
    let space, closer: CGFloat
    var animatableData: CGFloat {
        get { share }
        set { share = newValue }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard let size = subviews.first?.sizeThatFits(proposal) else { return .zero }
        return CGSize(width: size.width, height: max(0, (size.height + space) * share + closer * (1 - share)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.minX, y: bounds.minY + space * share), proposal: proposal)
    }
}

// MARK: - The words

/// One answer, from its first word until it is a message in the conversation, which then has the same number. So what shows
/// it stays what it is, and the end of an answer moves nothing.
///
/// It takes the words as the network brings them. How they come on the screen is up to `Uncovering`.
@Observable
final class Writer {
    let id = UUID()
    /// What can be laid out: whole words, and while a model asks for tools those it said before.
    private(set) var words = ""
    /// So that a conversation is not put together again for every word.
    private(set) var hasWords = false
    /// Words come, or are still being uncovered. Nothing stands under them then (`is_written`).
    private(set) var isWritten = false
    /// More may come.
    private(set) var isOpen = false

    /// Everything that came.
    @ObservationIgnored private(set) var arrived = ""
    /// The next word begins an answer that takes the place of this one.
    @ObservationIgnored private var isOver = true
    /// That answer has begun, but no whole word of it is there yet. Until then the one before it stays.
    @ObservationIgnored private var isNext = false
    @ObservationIgnored private var newest = ContinuousClock.now
    @ObservationIgnored private var beat: Task<Void, Never>?
    /// The conversations on the screen that show it.
    @ObservationIgnored private var shown: [ObjectIdentifier: Uncovering] = [:]

    /// In thousandths of a second.
    var silent: UInt32 { UInt32(clamping: Int((ContinuousClock.now - newest) / .milliseconds(1))) }
    /// What was said of an answer that has no end yet.
    var half: String? { isOpen && hasWords ? arrived.trimmingCharacters(in: .whitespacesAndNewlines) : nil }

    /// The model is asked again. What it said stays until it says something new.
    func renew() { (isOpen, isOver) = (false, true) }

    func add(_ text: String) {
        if isOver {
            // A model may begin with an empty line.
            guard text.contains(where: { !$0.isWhitespace }) else { return }
            (isOver, isNext, arrived) = (false, true, "")
        }
        arrived += text
        newest = .now
        isOpen = true
        write()
    }

    /// It is a message now, and says `text`.
    func close(as text: String) {
        if isNext || !text.hasPrefix(words) { for one in shown.values { one.renew() } }
        (isOpen, isOver, isNext, arrived) = (false, true, false, text)
        if words != text { words = text }
        hasWords = true
        write()
        for one in shown.values { one.wake() }
    }

    func shows(in one: Uncovering) { shown[ObjectIdentifier(one)] = one }
    func isGone(from one: Uncovering) { shown[ObjectIdentifier(one)] = nil }

    private func write() {
        if !isWritten {
            // The line that says what goes on leaves with this, and its room is the answer's.
            for one in shown.values { one.takeRoom() }
            isWritten = true
        }
        guard beat == nil else { return }
        layOut()
        // Words come in lumps of a few letters. A dozen layouts in a second are enough, because the edge that uncovers them
        // moves with every picture.
        beat = Task { [weak self] in
            repeat { try? await Task.sleep(for: .milliseconds(80)) } while self?.goesOn() == true
        }
    }

    private func goesOn() -> Bool {
        layOut()
        let isStill = RevZeroCore.isWritten(isOpen: isOpen, silent: silent, isUncovered: shown.values.allSatisfy(\.isUncovered))
        if !isStill { (isWritten, beat) = (false, nil) }
        return isStill
    }

    private func layOut() {
        guard isOpen else { return }
        let ready = saidWholeWords(words: arrived, isHeld: holdsBack(isOpen: isOpen, silent: silent))
        guard ready.contains(where: { !$0.isWhitespace }) else { return }
        if isNext {
            isNext = false
            for one in shown.values { one.renew() }
        }
        if ready != words { words = ready }
        if !hasWords { hasWords = true }
    }
}

/// What writes in one conversation. The project's own has one, and so has every session, so all of them write alike.
@Observable
final class Pen {
    /// Where nothing is written.
    static let idle = Pen()

    private(set) var now = Writer()
    /// The answer before this one, which may still be coming on the screen.
    private var last: Writer?

    /// The model is asked again.
    func renew() { now.renew() }

    func write(_ text: String) { now.add(text) }

    /// Nobody will hear the end of it.
    func drop() { if now.hasWords || !now.arrived.isEmpty { now = Writer() } }

    /// The number for the message that says `text`. If its words were seen being written, it is theirs.
    func close(as text: String) -> UUID {
        guard !now.arrived.isEmpty else { return UUID() }
        now.close(as: text)
        (last, now) = (now, Writer())
        return last?.id ?? UUID()
    }

    /// Whether the answer with this number, or its message, is being written.
    func isWriting(_ answer: UUID?) -> Bool { [now, last].contains { $0?.id == answer && $0?.isWritten == true } }

    /// What wrote a message, if it was here a moment ago.
    func writer(of message: UUID) -> Writer? { last.flatMap { $0.id == message ? $0 : nil } }
}
