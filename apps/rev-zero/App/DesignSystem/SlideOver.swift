import SwiftUI

/// A screen that moves aside to show what lies underneath it at the left, and stays in sight as the way back.
///
/// Everything that changes on the way follows one number: 0 when the screen covers all, 1 when it stands aside. A finger
/// sets that number directly and a spring takes it over with the finger's speed, so the two never look different.
///
///     SlideOver(isOpen: $isOpen, closeLabel: "Close the list") { Menu() } content: { Screen() }
///
/// A drag from the left edge opens it. Where nothing on the screen needs sideways drags, `opensAnywhere` lets one
/// start at any place. With `isEnabled` false only the screen is there, and it is the same view as before.
// CUSTOM: the system has no menu under a screen on a phone. Its split view pushes one screen over the other.
struct SlideOver<Under: View, Content: View>: View {
    @Binding var isOpen: Bool
    var isEnabled = true
    var opensAnywhere = false
    /// What VoiceOver calls the part of the screen that stays in sight.
    let closeLabel: String
    @ViewBuilder let under: Under
    @ViewBuilder let content: Content

    @State private var progress: CGFloat = 0
    /// What lies underneath exists only while some of it can be seen.
    @State private var isShown = false
    @State private var width: CGFloat = 0
    /// The screen reaches below this margin of a phone on its side, so it has this much further to go.
    @State private var margin: CGFloat = 0
    @State private var grip = SlideGrip()
    @Environment(\.accessibilityReduceMotion) private var isCalm

    var body: some View {
        content
            .accessibilityHidden(isCovering)
            .gesture(SidewaysPull(reach: .leftEdge, isEnabled: isEnabled && !isOpen && !opensAnywhere, action: follow)) // NATIVE
            .gesture(SidewaysPull(reach: .anywhere(rightwards: true), isEnabled: isEnabled && !isOpen && opensAnywhere, action: follow)) // NATIVE
            .overlay { veil }
            .overlay(alignment: .leading) { if isEnabled, isShown { SlideEdge().transition(.identity) } }
            .modifier(Slide(progress: isEnabled ? progress : 0, distance: distance, grip: grip))
            .background(alignment: .leading) {
                if isEnabled, isShown {
                    under
                        .frame(width: room)
                        // It comes out of the same paleness that the screen goes into.
                        .overlay { Theme.canvas.opacity(0.6 * (1 - progress)).ignoresSafeArea().allowsHitTesting(false) }
                        .accessibilityAction(.escape) { isOpen = false }
                        .transition(isCalm ? .opacity : .identity)
                }
            }
            .background { if isEnabled, isShown { Theme.side.ignoresSafeArea().transition(.identity) } }
            .background(Theme.canvas)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.leading } action: { margin = $0 }
            .onChange(of: isOpen, initial: true) { if progress != ($1 ? 1 : 0) { settle(open: $1) } }
    }

    /// Leaves enough of the screen in sight to go back to it.
    private var room: CGFloat { min(width * 0.815, 360) }
    private var distance: CGFloat { max(room + margin, 1) }
    private var isCovering: Bool { isEnabled && isOpen }

    /// Pales the screen as it goes. Once it stands aside, a tap or a drag brings it back.
    private var veil: some View {
        Theme.canvas
            .opacity(isEnabled ? 0.6 * progress : 0)
            .ignoresSafeArea()
            .contentShape(.rect)
            .onTapGesture { isOpen = false }
            .gesture(SidewaysPull(reach: .anywhere(rightwards: false), isEnabled: isCovering, action: follow)) // NATIVE
            .allowsHitTesting(isCovering)
            .accessibilityElement()
            .accessibilityLabel(closeLabel)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { isOpen = false }
            .accessibilityAction(.escape) { isOpen = false }
            .accessibilityHidden(!isCovering)
    }

    private func follow(_ pull: SidewaysPull.Moment) {
        switch pull {
        case .began:
            // Taken where it is seen, also in the middle of its way.
            grip.start = grip.seen
            grip.isHeld = true
            isShown = true
        case .moved(let by):
            let place = max(grip.start + by / distance, 0)
            // So short that nobody sees it. It hands the finger's speed to the spring that comes after it.
            withAnimation(.interactiveSpring(response: 0.05, dampingFraction: 1)) {
                progress = place > 1 ? 1 + (place - 1) * 0.15 : place
            }
        case .ended(let by, let speed):
            grip.isHeld = false
            // Where it would come to rest by itself.
            settle(open: grip.start + (by + speed * 0.2) / distance > 0.5, byHand: true)
        case .cancelled:
            grip.isHeld = false
            settle(open: isOpen, byHand: true)
        }
    }

    private func settle(open: Bool, byHand: Bool = false) {
        let jumps = isCalm && !byHand
        if open { withAnimation(jumps ? Theme.quick : nil) { isShown = true } }
        if isOpen != open { isOpen = open }
        withAnimation(jumps ? nil : Theme.slide, completionCriteria: .removed) {
            progress = open ? 1 : 0
        } completion: {
            if progress == 0, !grip.isHeld { isShown = false }
        }
        AccessibilityNotification.ScreenChanged().post()
    }
}

/// Where the screen is seen to be, which during a spring is not where it is going.
private final class SlideGrip {
    var seen: CGFloat = 0
    var start: CGFloat = 0
    var isHeld = false
}

private struct Slide: ViewModifier, Animatable {
    nonisolated var progress: CGFloat
    let distance: CGFloat
    let grip: SlideGrip

    nonisolated var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View { content.offset(x: place) }

    private var place: CGFloat {
        grip.seen = progress
        // A spring may swing past the end, but there is nothing to see on the right.
        return max(progress, 0) * distance
    }
}

/// The left edge of the screen that moves: round as the phone's own, with a hairline and a faint shadow.
private struct SlideEdge: View {
    private static let radius: CGFloat = 55
    private static let shadow: CGFloat = 40

    var body: some View {
        // Drawn once and then moved. Cutting the corners off would send the model through a mask with every frame.
        Canvas { context, size in
            let bounds = CGRect(x: Self.shadow, y: 0, width: size.width, height: size.height)
            let screen = Path(roundedRect: CGRect(origin: bounds.origin, size: CGSize(width: size.width * 3, height: size.height)), cornerRadius: Self.radius, style: .continuous)
            var outside = context
            outside.clip(to: screen, options: .inverse)
            outside.fill(Path(bounds), with: .color(Theme.canvas))
            outside.fill(Path(bounds), with: .color(Theme.side))
            outside.addFilter(.shadow(color: .black.opacity(0.16), radius: 14))
            outside.fill(screen, with: .color(.black))
            context.stroke(screen, with: .color(Theme.line), lineWidth: 1)
        }
        .frame(width: Self.shadow + Self.radius + 5)
        .offset(x: -Self.shadow)
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The system's own recognizers for a sideways drag with one finger, which know a drag from a scroll and a tap.
struct SidewaysPull: UIGestureRecognizerRepresentable {
    enum Reach: Equatable {
        /// The system's drag from the edge of the screen. Every other drag there waits for it.
        case leftEdge
        case anywhere(rightwards: Bool)
    }

    /// Distances are in points and speeds in points a second, both to the right.
    enum Moment {
        case began, cancelled
        case moved(by: CGFloat)
        case ended(by: CGFloat, speed: CGFloat)
    }

    let reach: Reach
    let isEnabled: Bool
    let action: (Moment) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(reach: reach) }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let recognizer: UIPanGestureRecognizer
        if reach == .leftEdge {
            let edge = UIScreenEdgePanGestureRecognizer()
            edge.edges = .left
            recognizer = edge
        } else {
            recognizer = UIPanGestureRecognizer()
        }
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = context.coordinator
        recognizer.isEnabled = isEnabled
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        // Setting it again would be harmless, but turning it off ends a drag.
        if recognizer.isEnabled != isEnabled { recognizer.isEnabled = isEnabled }
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        // Measured in the window: the view itself moves with the finger.
        let window = recognizer.view?.window
        let distance = recognizer.translation(in: window).x
        switch recognizer.state {
        case .began:
            // Whatever has the keyboard, in any part of the screen.
            _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            action(.began)
            action(.moved(by: distance))
        case .changed: action(.moved(by: distance))
        case .ended: action(.ended(by: distance, speed: recognizer.velocity(in: window).x))
        case .cancelled, .failed: action(.cancelled)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        private let reach: Reach

        init(reach: Reach) { self.reach = reach }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard case .anywhere(let rightwards) = reach, let pan = recognizer as? UIPanGestureRecognizer else { return true }
            let speed = pan.velocity(in: pan.view?.window)
            return abs(speed.x) > abs(speed.y) && (speed.x > 0) == rightwards
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer
        }
    }
}
