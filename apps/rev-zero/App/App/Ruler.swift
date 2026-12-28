import SwiftUI

extension View {
    /// Lets CI measure where a part of a conversation was drawn. It does nothing in the app that people get.
    func ruled(_ part: TalkPart, below above: TalkPart?, in column: UUID) -> some View {
        #if DEBUG
        return onGeometryChange(for: CGRect.self) { $0.frame(in: .scrollView) } action: { Ruler.keep($0, of: part, below: above, in: column) }
            // Out of sight it may be kept without being told where it went.
            .onScrollVisibilityChange(threshold: 0.01) { if !$0 { Ruler.forget(part, in: column) } }
            .onDisappear { Ruler.forget(part, in: column) }
        #else
        return self
        #endif
    }

    /// Lets the measuring leave out a conversation that another page covers: its parts are no longer placed.
    func ruled(column: UUID) -> some View {
        #if DEBUG
        return onAppear { Ruler.covered.remove(column) }.onDisappear { Ruler.covered.insert(column) }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { Ruler.heights[column] = $0 }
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
        var part: TalkPart
        var above: TalkPart?
    }

    private static var columns: [UUID: [TalkPart.ID: Drawn]] = [:]
    static var covered: Set<UUID> = []
    /// Of what can be seen of each conversation.
    static var heights: [UUID: CGFloat] = [:]

    static func keep(_ frame: CGRect, of part: TalkPart, below above: TalkPart?, in column: UUID) {
        columns[column, default: [:]][part.id] = Drawn(frame: frame, part: part, above: above)
    }

    static func forget(_ part: TalkPart, in column: UUID) { columns[column]?[part.id] = nil }

    static func report() {
        var (count, faults) = (0, [String]())
        for (id, column) in columns where !covered.contains(id) {
            // A part that is out of sight, above or below, may keep the place it had before the list moved.
            let height = heights[id] ?? .infinity
            func isSeen(_ frame: CGRect) -> Bool { frame.maxY > 0 && frame.minY < height }
            for drawn in column.values {
                count += 1
                let (name, frame) = ("\(drawn.part.piece) \(drawn.part.id.place)", drawn.frame)
                if frame.minX < Theme.talk.margin - 0.5 { faults.append("\(name) begins at \(frame.minX)") }
                if [.sessions, .line].contains(drawn.part.piece), drawn.part.id.place != .note, frame.height < Theme.target - 0.5 {
                    faults.append("\(name) is only \(frame.height) high")
                }
                if let above = drawn.above, let its = column[above.id]?.frame, isSeen(its), isSeen(frame) {
                    let (space, wanted) = (frame.minY - its.maxY, TalkPart.space(above, drawn.part))
                    if abs(space - wanted) > 0.7 { faults.append("\(name) stands \(space) below \(above.piece), not \(wanted)") }
                    if abs(frame.minX - its.minX) > 0.7, !drawn.part.isPersons, !above.isPersons { faults.append("\(name) does not line up") }
                }
            }
        }
        for fault in faults { print("layout off: \(fault)") } // lint: allow read by CI
        print("layout: \(count) parts, \(faults.count) off") // lint: allow read by CI
    }
}
#endif
