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

#if DEBUG
/// Holds what was drawn against the core's rules (D230): the proofs are about the numbers, and this is about the screen.
enum Ruler {
    private static var columns: [UUID: [TalkPart.ID: CGRect]] = [:]
    /// What went out of sight and has not come back. Its last place says nothing.
    private static var gone: [UUID: Set<TalkPart.ID>] = [:]
    static var covered: Set<UUID> = []
    /// What each conversation holds, in its order.
    static var parts: [UUID: [TalkPart]] = [:]
    /// Of what can be seen of each conversation.
    static var heights: [UUID: CGFloat] = [:]

    static func keep(_ frame: CGRect, of part: TalkPart, in column: UUID) {
        columns[column, default: [:]][part.id] = frame
    }

    static func notice(_ part: TalkPart, in column: UUID, isSeen: Bool) {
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
    static func moved(_ step: @autoclosure () -> String) {
        if view == "scrolling" || view == "threads-left-chat" { steps.append("\(Int(CACurrentMediaTime() * 1000) % 1_000_000),\(step())") }
    }
    private static let view = Demo.view

    static func report() {
        var (count, faults) = (0, [String]())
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
        for fault in faults { print("layout off: \(fault)") } // lint: allow read by CI
        print("layout: \(count) parts, \(faults.count) off") // lint: allow read by CI
    }
}
#endif
