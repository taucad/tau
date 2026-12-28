import RevZeroCore
import SwiftUI

/// Colours, spacing and motion. Black, white and paper, so that the model and the person's own words are the only colour on screen.
enum Theme {
    /// Black on light and white on dark: the assistant, the selection and the one main action.
    static let accent = Color("AccentColor")
    /// What is written on the accent. The system would write white, which is lost on a white button.
    static let onAccent = Color("OnAccent")
    /// A switch that is on. Its knob is white, so on dark it is grey where the accent would be white.
    static let switchOn = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.62, alpha: 1) : .black })
    static let canvas = Color("Canvas")
    static let card = Color("Card")
    /// Behind what the person said: a shade of Tau's teal.
    static let personBubble = Color("PersonBubble")
    /// Behind what the assistant and the app said.
    static let assistantBubble = Color("AssistantBubble")
    /// The tick of a finished task, and the line to the next one.
    static let taskMark = Color("TaskMark")
    /// The disc behind that tick.
    static let taskMarkFill = Color("TaskMarkFill")
    /// The project list beside a model: a shade below the canvas.
    static let side = Color.primary.opacity(0.03)
    static let warning = Color.orange
    /// Behind a small button on a card.
    static let fill = Color.primary.opacity(0.06)
    /// The hairline around a card that floats.
    static let line = Color.primary.opacity(0.12)

    /// Every measure of a conversation and of the card to write in. The core has them, with proofs of what holds between them.
    nonisolated static let talk = spacing()
    /// Screen margin.
    static let pad: CGFloat = 16
    /// Between neighbouring things.
    static let gap: CGFloat = 12
    static let cardRadius = CGFloat(talk.cardRadius)
    /// The assistant's bar on a wide screen, where the whole width would be a long way to look.
    static let barWidth: CGFloat = 640
    /// The project list beside a model. `columns` in the core counts on it.
    static let sideWidth: CGFloat = 320
    /// The parameters or the parts beside a model. `columns` counts on it too.
    static let panelWidth: CGFloat = 360
    /// The model in a row of the project list.
    static let picture: CGFloat = 48
    /// The narrowest tile on a page of projects.
    static let tile: CGFloat = 156
    /// Every round button, and the smallest thing a finger is asked to hit.
    static let target = CGFloat(talk.target)
    /// What is seen of a small button inside a card. Its target is still the full size.
    static let chip: CGFloat = 36

    static let quick = Animation.snappy(duration: 0.28)
    /// For a whole screen. It keeps the speed a finger gave it and comes to rest without a bounce.
    static let slide = Animation.spring(duration: 0.42, bounce: 0)
}

extension EnvironmentValues {
    /// Too low for the keyboard and a card of the usual height: a phone on its side, or a low window on an iPad.
    var isLow: Bool { window.height > 0 && window.height < 500 }
    /// The room for a whole screen, without the margins of the device.
    @Entry var window = CGSize.zero
    /// The window reaches the top of the screen with nothing above it, as on a phone on its side.
    @Entry var isAtTop = false
    /// The sessions that can be named in what is said, and opened by that name.
    @Entry var sessions: Team?
    /// A panel stands beside the model. Otherwise it is a sheet over the lower half.
    @Entry var isPanelBeside = false
    /// In that sheet.
    @Entry var isInPanelSheet = false
}
