import RevZeroCore
import SwiftUI

/// Colours, spacing and motion. Black, white and paper, so that the model and the person's own words are the only colour on screen.
enum Theme {
    /// Black on light and white on dark: the assistant, the selection and the one main action.
    static let accent = Color("AccentColor")
    /// What is written on the accent. The system would write white, which is lost on a white button.
    static let onAccent = Color("OnAccent")
    /// A switch that is on. Its knob is white, so on dark it is grey where the accent would be white.
    static let switchOn = Color.varying { isDark, _ in Color.Ink(white: isDark ? 0.62 : 0) }
    static let canvas = Color("Canvas")
    static let card = Color("Card")
    /// Behind what the person said, and behind the name of a session in a sentence: a shade of Tau's teal.
    nonisolated static let personBubble = Color("PersonBubble")
    /// Behind what the assistant and the app said.
    static let assistantBubble = Color("AssistantBubble")
    /// The tick of a finished task, and the line to the next one.
    static let taskMark = Color("TaskMark")
    /// The disc behind that tick.
    static let taskMarkFill = Color("TaskMarkFill")
    /// The four kinds of tokens. Each stands beside its name.
    static let tokensInput = Color("TokensInput")
    static let tokensOutput = Color("TokensOutput")
    static let tokensWritten = Color("TokensWritten")
    static let tokensRead = Color("TokensRead")
    /// The project list beside a model: a shade below the canvas.
    static let side = ink(.side)
    /// A dot or a symbol where something is wrong or waits for the person. Words that say so are darker: `.styled(…, .problem)`.
    static let warning = Styles.problemMark
    /// Behind a small button on a card.
    static let fill = ink(.fill)
    /// The hairline around a card that floats.
    static let line = ink(.edge)
    /// A line that says something by itself, such as what came of a message.
    static let branch = ink(.branch)

    /// How strong each is, `core/src/protocol/style.rs` says.
    private nonisolated static func ink(_ shade: Shade) -> Color {
        let (usual, more) = (shadeStrength(of: shade, hasMoreContrast: false), shadeStrength(of: shade, hasMoreContrast: true))
        return Color.varying { isDark, hasMore in Color.Ink(white: isDark ? 1 : 0, alpha: hasMore ? more : usual) }
    }

    /// Every measure of a conversation and of the card to write in. The core has them, with proofs of what holds between them.
    nonisolated static let talk = spacing()
    /// The same for a page and a window.
    nonisolated static let page = measures()
    /// And for a page of rows.
    nonisolated static let rows = rowSpacing()
    /// Screen margin.
    static let pad = CGFloat(page.margin)
    /// Between neighbouring things.
    static let gap = CGFloat(page.gap)
    /// Corners, by what they are the corners of (`Corner` in the core). One inside another is the outer less the distance.
    static let screenRadius = CGFloat(corner(of: .screen))
    static let cardRadius = CGFloat(corner(of: .card))
    static let rowRadius = CGFloat(corner(of: .row))
    static let pictureRadius = CGFloat(corner(of: .picture))
    /// The assistant's bar on a wide screen, where the whole width would be a long way to look.
    static let barWidth = CGFloat(page.barWidth)
    /// The project list beside a model. `columns` in the core counts on it.
    static let sideWidth = CGFloat(page.list)
    /// The parameters or the parts beside a model. `columns` counts on it too.
    static let panelWidth = CGFloat(page.panel)
    /// The model in a row of the project list.
    static let picture = CGFloat(page.rowPicture)
    /// The narrowest tile on a page of projects.
    static let tile = CGFloat(page.tileWidth)
    /// Every round button, and the smallest thing a finger is asked to hit.
    static let target = CGFloat(talk.target)
    /// The card to write in at rest, and every button beside it.
    static let row = CGFloat(talk.row)
    /// From the edge of that card to the target of a button in it.
    static let rowInset = CGFloat(talk.rowInset)
    /// What is seen of a small button inside a card. Its target is still the full size.
    static let chip = CGFloat(page.chipHeight)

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
    /// In a card at a button, which is left with a tap beside it, or in a sheet on a Mac. Neither has a bar of the system's.
    @Entry var isCard = false
}
