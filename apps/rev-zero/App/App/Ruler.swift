import SwiftUI

extension View {
    /// Lets CI measure where a part of a conversation was drawn. It does nothing in the app that people get.
    func ruled(_ part: TalkPart, in column: UUID) -> some View {
        #if DEBUG
        return onGeometryChange(for: [CGRect].self) { [$0.frame(in: .scrollView), $0.bounds(of: .scrollView) ?? .infinite] } action: { Ruler.keep($0[0], in: $0[1].height, of: part, in: column) }
            // Out of sight it may be kept without being told where it went.
            .onScrollVisibilityChange(threshold: 0.01) { if !$0 { Ruler.forget(part, in: column) } }
            .onDisappear { Ruler.forget(part, in: column) }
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
        #else
        return self
        #endif
    }
}

#if DEBUG
/// Holds what was drawn against the core's rules (D230): the proofs are about the numbers, and this is about the screen.
enum Ruler {
    private struct Drawn {
        var frame: CGRect
        /// How much of the conversation is in sight, from 0 to this.
        var height: CGFloat
    }

    private static var columns: [UUID: [TalkPart.ID: Drawn]] = [:]
    static var covered: Set<UUID> = []
    /// What each conversation holds, in its order.
    static var parts: [UUID: [TalkPart]] = [:]

    static func keep(_ frame: CGRect, in height: CGFloat, of part: TalkPart, in column: UUID) {
        columns[column, default: [:]][part.id] = Drawn(frame: frame, height: height)
    }

    static func forget(_ part: TalkPart, in column: UUID) { columns[column]?[part.id] = nil }

    static func report() {
        var (count, faults) = (0, [String]())
        for (id, column) in columns where !covered.contains(id) {
            let parts = parts[id] ?? []
            for (place, part) in parts.enumerated() {
                guard let drawn = column[part.id] else { continue }
                count += 1
                let (name, frame) = ("\(part.piece) \(part.id.place)", drawn.frame)
                if frame.minX < Theme.talk.margin - 0.5 { faults.append("\(name) begins at \(frame.minX)") }
                if [.sessions, .line].contains(part.piece), part.id.place != .note, frame.height < Theme.target - 0.5 {
                    faults.append("\(name) is only \(frame.height) high")
                }
                // One that went out at the top or the bottom keeps the place it last had, so only two that meet in sight are
                // measured against each other.
                if place > 0, case let above = parts[place - 1], let its = column[above.id]?.frame, its.maxY > 0, max(its.maxY, frame.minY) < drawn.height {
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
