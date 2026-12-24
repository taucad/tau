import SwiftUI

/// Colours, spacing and motion. Paper-toned and quiet, so the model is the only loud thing on screen.
enum Theme {
    /// Tau's teal: the assistant, the selection and the one main action.
    static let accent = Color("AccentColor")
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
