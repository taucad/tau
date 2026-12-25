import SwiftUI

/// Colours, spacing and motion. Black, white and paper, so the model is the only colour on screen.
enum Theme {
    /// Black on light and white on dark: the assistant, the selection and the one main action.
    static let accent = Color("AccentColor")
    /// What is written on the accent. The system would write white, which is lost on a white button.
    static let onAccent = Color("OnAccent")
    /// A switch that is on. Its knob is white, so on dark it is grey where the accent would be white.
    static let switchOn = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.62, alpha: 1) : .black })
    static let canvas = Color("Canvas")
    static let card = Color("Card")
    static let warning = Color.orange

    /// Screen margin.
    static let pad: CGFloat = 16
    /// Between neighbouring things.
    static let gap: CGFloat = 12
    static let cardRadius: CGFloat = 26
    /// The assistant's bar on a wide screen, where the whole width would be a long way to look.
    static let barWidth: CGFloat = 640
    /// Every round button, and the smallest thing a finger is asked to hit.
    static let target: CGFloat = 44

    static let quick = Animation.snappy(duration: 0.28)
}
