#if os(iOS)
import SwiftUI

/// Says whether words are being written in the field that this lies behind.
///
/// It is the system's own word: the field says when it takes the keyboard and when it gives it back. `@FocusState` is what
/// SwiftUI believes, which on an iPad was seen to be wrong (D582).
// CUSTOM: SwiftUI has no other way to ask who has the keyboard.
struct WritingWatch: UIViewRepresentable {
    let changed: (Bool) -> Void

    func makeUIView(context: Context) -> Watch {
        let watch = Watch()
        watch.isUserInteractionEnabled = false
        watch.isAccessibilityElement = false
        watch.changed = changed
        return watch
    }

    func updateUIView(_ watch: Watch, context: Context) { watch.changed = changed }

    final class Watch: UIView {
        var changed: ((Bool) -> Void)?
        private weak var field: UIView?

        override init(frame: CGRect) {
            super.init(frame: frame)
            let center = NotificationCenter.default
            // Selectors, because the centre lets go of them by itself. A field of several lines is a text view.
            for name in [UITextView.textDidBeginEditingNotification, UITextField.textDidBeginEditingNotification] {
                center.addObserver(self, selector: #selector(began), name: name, object: nil)
            }
            for name in [UITextView.textDidEndEditingNotification, UITextField.textDidEndEditingNotification] {
                center.addObserver(self, selector: #selector(ended), name: name, object: nil)
            }
        }

        required init?(coder: NSCoder) { nil }

        @objc private func began(_ note: Notification) {
            guard let view = note.object as? UIView, let window, view.window === window else { return }
            let middle = view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: self)
            guard bounds.contains(middle) else { return }
            field = view
            changed?(true)
        }

        @objc private func ended(_ note: Notification) {
            guard let view = note.object as? UIView, view === field else { return }
            field = nil
            changed?(false)
        }
    }
}
#endif
