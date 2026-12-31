#if os(iOS)
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// Hands every landing, move and leaving of the fingers to the hand on a model, which sends them through the core's rule
/// for a finger (`touch.rs`). For the system it begins when that rule takes a part or turns the view, so that no gesture of
/// a screen around it does something else with the same finger, and a tap is one that it recognises at once.
final class FingerRecognizer: UIGestureRecognizer {
    private let hand: ModelHand
    /// Where the first finger landed, how wide it is, and how many landings follow each other closely.
    private let onLand: (CGPoint, CGFloat, Int) -> Void
    /// All fingers that are down, and the one that landed first while it is.
    private var fingers: Set<UITouch> = []
    private var first: UITouch?

    init(_ hand: ModelHand, onLand: @escaping (CGPoint, CGFloat, Int) -> Void) {
        (self.hand, self.onLand) = (hand, onLand)
        super.init(target: nil, action: nil)
        hand.onSettle = { [weak self] in self?.settle() }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches {
            let isFirst = fingers.isEmpty
            fingers.insert(touch)
            guard isFirst else { hand.joined(); continue }
            first = touch
            // NATIVE: the system knows which touches follow each other closely enough for a double tap.
            onLand(touch.location(in: view), touch.type == .direct ? touch.majorRadius : 0, touch.tapCount)
        }
        settle()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if let first, touches.contains(first) { hand.moved(to: first.location(in: view), at: first.timestamp) }
        settle()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        let isTap = state == .possible && hand.touch.stage == .down && first.map(touches.contains) == true
        leave(touches, isLost: false)
        guard fingers.isEmpty else { return settle() }
        state = state == .possible ? (isTap ? .recognized : .failed) : .ended
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        leave(touches, isLost: true)
        guard fingers.isEmpty else { return settle() }
        state = state == .possible ? .failed : .cancelled
    }

    private func leave(_ touches: Set<UITouch>, isLost: Bool) {
        fingers.subtract(touches)
        if let first, touches.contains(first) {
            self.first = nil
            if isLost { hand.lost() } else { hand.lifted(at: first.timestamp) }
        }
        if fingers.isEmpty { hand.left() }
    }

    /// Tells the system what the rule has made of the finger. The rule may also decide by the clock.
    private func settle() {
        guard !fingers.isEmpty else { return }
        switch state {
        case .possible: if hand.isHandling { state = .began }
        case .began, .changed: state = .changed
        default: break
        }
    }

    /// Another gesture of the system won, and says nothing of the fingers.
    override func reset() {
        super.reset()
        guard !fingers.isEmpty else { return }
        (fingers, first) = ([], nil)
        hand.left(isLost: true)
    }
}
#endif
