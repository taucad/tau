import RevZeroCore
import SwiftUI

/// A part that somebody tapped, and where. It is found again in every scene that still has the part.
struct PartTap {
    let id = UUID()
    let name: String?
    /// The thing beside the model that it is of.
    let beside: String?
    /// Which of the pieces that go by this name.
    let piece: Int
    /// In the part's own millimetres.
    let own: SIMD3<Float>
    /// What people call it.
    let words: String
}

/// The name of that part, and where the place is in the picture, in points.
struct PartName: Equatable {
    let tap: UUID
    let words: String
    let place: CGPoint
    /// Where the top row ends.
    let top: CGFloat
    /// Another part is in front of it.
    let isCovered: Bool
}

/// The name of the part that was tapped, beside the place. The core says when it shows and where (`pick.rs`).
struct PartNameTag: View {
    let desk: TrialDesk
    let listsParts: Bool
    var hasResult = false
    @State private var size = CGSize(width: 120, height: Theme.chip)

    static func isShown(_ desk: TrialDesk, listsParts: Bool, hasResult: Bool = false) -> Bool {
        nameShows(facts: NameFacts(
            isSelected: desk.name != nil, listsParts: listsParts, isInHand: desk.grip != nil, hasResult: hasResult, isCovered: desk.name?.isCovered == true
        ))
    }

    var body: some View {
        let isShown = Self.isShown(desk, listsParts: listsParts, hasResult: hasResult)
        GeometryReader { view in
            if isShown, let name = desk.name, let at = place(of: name, in: view.size) {
                ZStack {
                    // Seen on light and dark parts alike.
                    Circle()
                        .fill(.black)
                        .strokeBorder(.white, lineWidth: 2)
                        .frame(width: 10, height: 10)
                        .position(name.place)
                    Text(name.words)
                        .styled(.choice)
                        .lineLimit(1)
                        .padding(.horizontal, 12)
                        .frame(minHeight: Theme.chip)
                        // Not glass, which would take the colour beneath it: it stays on the model and is to be read at a glance.
                        .background(Theme.card, in: .capsule)
                        .overlay { Capsule().strokeBorder(Theme.line) }
                        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
                        .frame(maxWidth: max(view.size.width - 2 * Theme.pad, 0))
                        .position(at)
                }
                .id(name.tap)
                .transition(.opacity)
            }
        }
        .surface(.bar)
        .animation(Theme.quick, value: isShown)
        .animation(Theme.quick, value: desk.name?.tap)
        // VoiceOver says it after the tap, and has it as the value of the model.
        .accessibilityHidden(true)
    }

    private func place(of name: PartName, in view: CGSize) -> CGPoint? {
        func tenths(_ length: CGFloat) -> Int32 { Int32(clamping: Int((length * 10).rounded())) }
        return namePlace(
            tapped: TouchSpot(across: tenths(name.place.x), down: tenths(name.place.y)), width: tenths(size.width), height: tenths(size.height),
            viewWidth: tenths(view.width), viewHeight: tenths(view.height), top: tenths(name.top)
        ).map { CGPoint(x: CGFloat($0.across) / 10, y: CGFloat($0.down) / 10) }
    }
}
