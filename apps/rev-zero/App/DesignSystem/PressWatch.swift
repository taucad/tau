import RevZeroCore
import SwiftUI

/// Tells of every tap in the window while it is on, measured from the view that it lies behind. Whatever was tapped gets the
/// tap as if nobody listened.
// CUSTOM: SwiftUI tells a view only of what happens on it.
#if os(iOS)
struct PressWatch: UIViewRepresentable {
    let isOn: Bool
    let pressed: (ComposerPress) -> Void

    func makeUIView(context: Context) -> Watch { Watch() }
    func updateUIView(_ watch: Watch, context: Context) { (watch.pressed, watch.isOn) = (pressed, isOn) }
    static func dismantleUIView(_ watch: Watch, coordinator: ()) { watch.isOn = false }

    final class Watch: UIView, UIGestureRecognizerDelegate {
        var pressed: (ComposerPress) -> Void = { _ in }
        var isOn = false { didSet { if isOn != oldValue { listen() } } }
        private let tap = UITapGestureRecognizer()
        private weak var touched: UIView?

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            tap.cancelsTouchesInView = false
            tap.delaysTouchesEnded = false
            tap.delegate = self
            tap.addTarget(self, action: #selector(tapped))
        }

        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            listen()
        }

        /// The keyboard has a window of its own, so a tap on a key is never heard.
        private func listen() {
            tap.view?.removeGestureRecognizer(tap)
            if isOn { window?.addGestureRecognizer(tap) }
        }

        @objc private func tapped() {
            if let window { press(at: tap.location(in: window), on: touched) }
        }

        /// A point in the window, and the view that the finger was on.
        func press(at point: CGPoint, on view: UIView?) {
            pressed(ComposerPress(at: convert(point, from: window), in: bounds.size, isAbove: view.map(isAbove) ?? false))
        }

        /// The system lays menus and sheets over the page as further views of the window.
        private func isAbove(_ view: UIView) -> Bool {
            guard let window, let mine = place(of: self, in: window), let its = place(of: view, in: window) else { return false }
            return its > mine
        }

        private func place(of view: UIView, in window: UIWindow) -> Int? {
            sequence(first: view, next: \.superview).first { $0.superview === window }.flatMap { window.subviews.firstIndex(of: $0) }
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            touched = touch.view
            return true
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}
#else
struct PressWatch: NSViewRepresentable {
    let isOn: Bool
    let pressed: (ComposerPress) -> Void

    func makeNSView(context: Context) -> Watch { Watch() }
    func updateNSView(_ watch: Watch, context: Context) { (watch.pressed, watch.isOn) = (pressed, isOn) }
    static func dismantleNSView(_ watch: Watch, coordinator: ()) { watch.isOn = false }

    final class Watch: NSView {
        var pressed: (ComposerPress) -> Void = { _ in }
        var isOn = false { didSet { if isOn != oldValue { listen() } } }
        private var monitor: Any?
        /// Where the button of the mouse went down, until it is known what became of it.
        private var start: NSPoint?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            listen()
        }

        /// Menus and popovers have windows of their own, so a click there is not heard.
        private func listen() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            (monitor, start) = (nil, nil)
            guard isOn, window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
                self?.hear(event)
                return event
            }
        }

        /// The card closes when the button is up again. Earlier, what lies under the pointer could move away from it.
        private func hear(_ event: NSEvent) {
            guard event.type == .leftMouseDown else {
                guard let start else { return }
                let end = event.locationInWindow
                // Further than this it was a drag.
                if hypot(end.x - start.x, end.y - start.y) < 4 { press() } else { self.start = nil }
                return
            }
            start = event.window === window ? event.locationInWindow : nil
            // A control of the system keeps the end of a click to itself, and this runs once it is done with it.
            perform(#selector(settle), with: nil, afterDelay: 0, inModes: [.default])
        }

        @objc private func settle() {
            if NSEvent.pressedMouseButtons & 1 == 0 { press() }
        }

        private func press() {
            guard let start else { return }
            self.start = nil
            pressed(ComposerPress(at: convert(start, from: nil), in: bounds.size, isAbove: false))
        }

        /// It is only there to hear.
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
}
#endif

private extension ComposerPress {
    init(at point: CGPoint, in size: CGSize, isAbove: Bool) {
        self.init(
            x: Int32(clamping: Int(point.x.rounded(.down))), y: Int32(clamping: Int(point.y.rounded(.down))),
            width: Int32(clamping: Int(size.width.rounded(.up))), height: Int32(clamping: Int(size.height.rounded(.up))), isAbove: isAbove
        )
    }
}
