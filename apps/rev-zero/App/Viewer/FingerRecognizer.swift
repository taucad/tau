#if os(iOS)
import UIKit

/// Hands every landing, move and leaving of the fingers to the model's view, which sends them through the core's rule for a
/// finger (`touch.rs`). For the system it begins when that rule takes a part or turns the view, so that no gesture of a
/// screen around it does something else with the same finger, and a tap is one that it recognises at once.
final class FingerRecognizer: UIGestureRecognizer {
    private weak var canvas: ModelCanvas?
    /// All fingers that are down, and the one that landed first while it is.
    private var fingers: Set<UITouch> = []
    private var first: UITouch?

    init(on canvas: ModelCanvas) {
        self.canvas = canvas
        super.init(target: nil, action: nil)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches {
            let isFirst = fingers.isEmpty
            fingers.insert(touch)
            guard isFirst else { canvas?.fingerJoined(); continue }
            first = touch
            // NATIVE: the system knows which touches follow each other closely enough for a double tap.
            canvas?.fingerLanded(at: touch.location(in: view), radius: touch.type == .direct ? touch.majorRadius : 0, count: touch.tapCount)
        }
        settle()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if let first, touches.contains(first) { canvas?.fingerMoved(to: first.location(in: view), at: first.timestamp) }
        settle()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        let isTap = state == .possible && canvas?.touch.stage == .down && first.map(touches.contains) == true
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
            if isLost { canvas?.fingerLost() } else { canvas?.fingerLifted(at: first.timestamp) }
        }
        if fingers.isEmpty { canvas?.fingersLeft() }
    }

    /// Tells the system what the rule has made of the finger. The rule may also decide by the clock.
    func settle() {
        guard let canvas, !fingers.isEmpty else { return }
        switch state {
        case .possible: if canvas.isHandling { state = .began }
        case .began, .changed: state = .changed
        default: break
        }
    }

    /// Another gesture of the system won, and says nothing of the fingers.
    override func reset() {
        super.reset()
        guard !fingers.isEmpty else { return }
        (fingers, first) = ([], nil)
        canvas?.fingersLeft(isLost: true)
    }
}
#endif
