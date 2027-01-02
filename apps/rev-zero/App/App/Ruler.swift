import RevZeroCore
import SwiftUI

extension View {
    /// Lets CI measure where a part of a conversation was drawn. It does nothing in the app that people get.
    func ruled(_ part: TalkPart, in column: UUID) -> some View {
        #if DEBUG
        return onGeometryChange(for: CGRect.self) { $0.frame(in: .scrollView) } action: { Ruler.keep($0, of: part, in: column) }
            // Out of sight it may be kept without being told where it went, or be told late.
            .onScrollVisibilityChange(threshold: 0.01) { Ruler.notice(part, in: column, isSeen: $0) }
            .onDisappear { Ruler.notice(part, in: column, isSeen: false) }
        #else
        return self
        #endif
    }

    /// Lets the measuring leave out a conversation that another page covers: its parts are no longer placed. `parts` are those
    /// it has now, without one that is still fading away.
    func ruled(column: UUID, of parts: [TalkPart]) -> some View {
        #if DEBUG
        Ruler.parts[column] = parts
        return onAppear { Ruler.covered.remove(column) }.onDisappear { Ruler.covered.insert(column) }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { Ruler.heights[column] = $0 }
        #else
        return self
        #endif
    }
}

extension View {
    /// Lets CI count how often the ways up and down come and go while a list is scrolled.
    func ruled(wayUp: Bool, wayDown: Bool) -> some View {
        #if DEBUG
        return onChange(of: wayUp) { Ruler.turns.up += 1 }
            .onChange(of: wayDown, initial: true) {
                if $0 != $1 { Ruler.turns.down += 1 }
                Ruler.isWayDownOffered = $1
            }
        #else
        return self
        #endif
    }
}

/// What is measured of a ``MarkedRow``: the row, the first line of its words, its mark and what is at its end.
enum RowPart { case row, line, mark, end }

extension View {
    /// Lets CI measure where the mark and the end of a row were drawn. It does nothing in the app that people get.
    func ruled(_ part: RowPart, in row: UUID) -> some View {
        #if DEBUG
        // Measured from the row itself, because all of it moves together when a list is scrolled.
        return onGeometryChange(for: CGRect.self) { $0.frame(in: .named(row)) } action: { Ruler.rows[row, default: [:]][part] = $0 }
            .onDisappear { if part == .row { Ruler.rows[row] = nil } else { Ruler.rows[row]?[part] = nil } }
        #else
        return self
        #endif
    }
}

#if DEBUG
/// Holds what was drawn against the core's rules (D230): the proofs are about the numbers, and this is about the screen.
enum Ruler {
    private static var columns: [UUID: [TalkPart.ID: CGRect]] = [:]
    /// What went out of sight and has not come back. Its last place says nothing.
    private static var gone: [UUID: Set<TalkPart.ID>] = [:]
    static var covered: Set<UUID> = []
    /// Of every row that is there, each in its own measure.
    static var rows: [UUID: [RowPart: CGRect]] = [:]

    /// A mark stands level with the first line of its row, and what is at the end in the middle of it (`off_by`, D790).
    private static var unlevel: [String] {
        func reach(_ frame: CGRect) -> Reach { Reach(top: Int32(frame.minY * 100), bottom: Int32(frame.maxY * 100)) }
        return rows.values.flatMap { parts -> [String] in
            guard let row = parts[.row], let line = parts[.line] else { return [] }
            return [(RowPart.mark, RowSpot.mark), (.end, .end)].compactMap { part, spot in
                guard let frame = parts[part], frame.height > 0 else { return nil }
                let off = offBy(spot: spot, piece: reach(frame), row: reach(row), line: reach(line))
                return abs(off) > 100 ? "the \(part) of a row stands \(Double(off) / 100) from where it belongs" : nil
            }
        }
    }
    /// What each conversation holds, in its order.
    static var parts: [UUID: [TalkPart]] = [:]
    /// Of what can be seen of each conversation.
    static var heights: [UUID: CGFloat] = [:]

    /// Grows with everything that moves, comes or goes.
    private static var moves = 0

    static func keep(_ frame: CGRect, of part: TalkPart, in column: UUID) {
        moves += 1
        Loops.note("part \(part.id)", "\(frame)")
        columns[column, default: [:]][part.id] = frame
    }

    static func notice(_ part: TalkPart, in column: UUID, isSeen: Bool) {
        moves += 1
        if isSeen { gone[column]?.remove(part.id) } else { gone[column, default: []].insert(part.id) }
    }

    /// How often each way came or went, and where the list stood at every step.
    static var turns = (up: 0, down: 0)
    static var isWayDownOffered = false
    /// The check scrolls from code, where the system knows of no finger. This stands for it.
    static var isHeld = false
    static var steps: [String] = []

    /// `step`, kept with its time in milliseconds, is the place and height of the list, how far below its end is, how far the
    /// person moved it since they turned round, whether the ways up and down are offered, its room and what the bars cover
    /// of it, and where each part that is drawn begins on the screen.
    static func moved(_ step: @autoclosure () -> String, in column: UUID) {
        let step = "\(Int(CACurrentMediaTime() * 1000) % 1_000_000),\(step())"
        if keepsSteps { steps.append(step) }
        ways[column] = (ways[column] ?? []).suffix(39) + [step]
    }
    private static let keepsSteps = ["scrolling", "threads-left-chat", "talk-long"].contains(Demo.view)
    /// The last steps of each conversation.
    private static var ways: [UUID: [String]] = [:]
    /// How far the end of each is below what is seen, and whether it is one that stays there.
    static var rests: [UUID: (below: CGFloat, isFollowed: Bool)] = [:]

    /// Waits until nothing has moved for a second, because the rules are about where a part comes to stand and not about its
    /// way there. On a busy Mac that way is long. What still moves after 15 seconds is measured as it is.
    static func report() async {
        var (seen, still) = (moves, 0)
        for _ in 0 ..< 60 where still < 4 && !columns.isEmpty {
            try? await Task.sleep(for: .milliseconds(250))
            (seen, still) = (moves, moves == seen ? still + 1 : 0)
        }
        #if os(iOS)
        await DemoRows.rest()
        // The same for the bar, whose buttons take their places after its title while a list or a panel beside it comes or goes.
        for _ in 0 ..< 60 where !(DemoBar.faults + DemoRows.faults).isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
        if !DemoBar.faults.isEmpty { DemoBar.report() }
        var (count, faults) = (0, DemoHold.faults + DemoBar.faults + DemoRows.faults)
        print("columns: \(DemoRows.count) rows beside the bar") // lint: allow read by CI
        #else
        var (count, faults) = (0, [String]())
        #endif
        for (id, column) in columns where !covered.contains(id) {
            // A part that is out of sight, above or below, may keep the place it had before the list moved.
            let height = heights[id] ?? .infinity
            func isSeen(_ frame: CGRect) -> Bool { frame.maxY > 0 && frame.minY < height }
            let (parts, column) = (parts[id] ?? [], column.filter { gone[id]?.contains($0.key) != true })
            for (place, part) in parts.enumerated() {
                guard let frame = column[part.id] else { continue }
                count += 1
                let name = "\(part.piece) \(part.id.place)"
                if frame.minX < Theme.talk.margin - 0.5 { faults.append("\(name) begins at \(frame.minX)") }
                if [.sessions, .line].contains(part.piece), part.id.place != .note, frame.height < Theme.target - 0.5 {
                    faults.append("\(name) is only \(frame.height) high")
                }
                if place > 0, case let above = parts[place - 1], let its = column[above.id], isSeen(its), isSeen(frame) {
                    let (space, wanted) = (frame.minY - its.maxY, TalkPart.space(above, part))
                    if abs(space - wanted) > 0.7 { faults.append("\(name) stands \(space) below \(above.piece), not \(wanted)") }
                    if abs(frame.minX - its.minX) > 0.7, !part.isPersons, !above.isPersons { faults.append("\(name) does not line up") }
                }
            }
        }
        faults += unlevel
        for (id, rest) in rests where !covered.contains(id) && rest.isFollowed && rest.below > 2 {
            faults.append("a conversation stands \(rest.below) above its end, where nobody took it")
        }
        if !faults.isEmpty { for (id, way) in ways { print("scroll steps: \(covered.contains(id) ? "covered" : "seen"): \(way.joined(separator: " "))") } } // lint: allow read by CI
        for fault in faults { print("layout off: \(fault)") } // lint: allow read by CI
        print("layout: \(count) parts and \(rows.count) rows, \(faults.count) off") // lint: allow read by CI
    }
}
#endif

/// Sees when the app lays its screen out for ever: what it learns from one layout changes something that needs the next, and it
/// never gets to draw. Whatever could take part in that says so here. In a debug build the first of them that comes round far
/// too often between two turns of the app is told, with all that went on around it, and CI fails the view. In the app that
/// people get it does nothing.
enum Loops {
    #if DEBUG
    /// More often than anything is told in one layout, however much is on the screen.
    private static let most = 300
    /// So many rounds are written down.
    private static let told = 240

    private static var counts: [String: Int] = [:]
    private static var left = 0
    private static var turns: CFRunLoopObserver?

    static func note(_ name: String, _ value: @autoclosure () -> String) {
        guard count(name) else { return }
        print("loop: \(name): \(value())") // lint: allow read by CI
        end()
    }

    /// For a view's `body`: `why` is its `_printChanges`.
    static func body(_ name: String, _ why: () -> Void) {
        guard count("body of \(name)") else { return }
        why()
        end()
    }

    /// Whether what goes round is being written down.
    private static func count(_ name: String) -> Bool {
        if turns == nil {
            turns = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.allActivities.rawValue, true, 0) { _, _ in
                MainActor.assumeIsolated { if !counts.isEmpty { counts = [:] } }
            }
            CFRunLoopAddObserver(CFRunLoopGetMain(), turns, .commonModes)
        }
        counts[name, default: 0] += 1
        if left == 0, counts[name] == most {
            print("loop: \(name) for the \(most)th time before the app could draw") // lint: allow read by CI
            left = told
        }
        return left > 0
    }

    private static func end() {
        left -= 1
        guard left == 0 else { return }
        print("loop: so often: \(counts.sorted { $0.value > $1.value }.prefix(12).map { "\($0.key) \($0.value)" }.joined(separator: ", "))") // lint: allow read by CI
        print("demo failed: the layout never ends") // lint: allow read by CI
        counts = [:]
    }
    #else
    @inline(__always) static func note(_ name: String, _ value: @autoclosure () -> String) {}
    #endif
}
