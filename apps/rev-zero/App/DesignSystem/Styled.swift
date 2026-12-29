import RevZeroCore
import SwiftUI

/// Size, weight and colour of every text, chosen by the core (`core/src/protocol/style.rs`). A view says where its text
/// stands and what it is for:
///
///     VStack {
///         Text(session.title).styled(.name)
///         Text(session.state).styled(.detail)
///         Text(task.title).styled(.words, task.isDone ? .back : .usual)
///     }
///     .surface(.rows)
///
/// This is the only place that turns an answer into a font. `scripts/lint.sh` refuses a font or a grey picked by hand.
extension View {
    /// Where everything in here stands, until something inside says otherwise. Without it, it is a page.
    func surface(_ surface: TextPlace) -> some View { environment(\.surface, surface) }

    func styled(_ role: TextRole, _ standing: Standing = .usual) -> some View { modifier(Styled(role: role, standing: standing)) }

    /// A small symbol beside a text that has `role`, such as the arrow at the end of a row. It repeats what the words or
    /// the row already say, so it is faint.
    func mark(beside role: TextRole) -> some View { modifier(Mark(role: role)) }

    /// A symbol beside a text that has `role`, which says that something is wrong or waits for the person. It is as large as
    /// the text, and livelier than words may be.
    func warningSign(beside role: TextRole) -> some View { foregroundStyle(Styles.problemMark).styled(role) }

    /// A symbol alone in something with this side, such as a round button.
    func symbol(in side: CGFloat = Theme.target, _ standing: Standing = .usual) -> some View {
        font(.symbol(in: side)).modifier(Toned(tone: Styles.of(.action, on: .bar, standing).tone))
    }

    /// A symbol where a picture will be. It says only that there is none yet, so it is faint.
    func placeholder(in side: CGFloat) -> some View { font(.symbol(in: side)).modifier(Toned(tone: .faint)) }
}

extension EnvironmentValues {
    @Entry var surface = TextPlace.page
}

private struct Styled: ViewModifier {
    let role: TextRole
    let standing: Standing
    @Environment(\.surface) private var surface
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        let style = Styles.of(role, on: surface, standing)
        let font = style.size.font.weight(style.weight.weight)
        content
            .font(style.hasEvenDigits ? font.monospacedDigit() : font)
            .foregroundStyle(style.tone.color(contrast))
    }
}

private struct Toned: ViewModifier {
    let tone: Tone
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View { content.foregroundStyle(tone.color(contrast)) }
}

private extension Font {
    static func symbol(in side: CGFloat) -> Font {
        let style = symbolIn(side: UInt32(side))
        return .system(size: CGFloat(style.points), weight: style.weight.weight)
    }
}

private struct Mark: ViewModifier {
    let role: TextRole
    @Environment(\.surface) private var surface
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        content
            .font(markBeside(size: Styles.of(role, on: surface, .usual).size).font.weight(.semibold))
            .foregroundStyle(Tone.faint.color(contrast))
    }
}

/// The core's answers, each asked for once: a list that scrolls draws many texts.
enum Styles {
    private struct Question: Hashable {
        let surface: TextPlace
        let role: TextRole
        let standing: Standing
    }

    private static var known: [Question: TextStyle] = [:]

    static func of(_ role: TextRole, on surface: TextPlace, _ standing: Standing) -> TextStyle {
        let question = Question(surface: surface, role: role, standing: standing)
        if let style = known[question] { return style }
        let style = textStyle(surface: surface, role: role, standing: standing)
        known[question] = style
        return style
    }

    fileprivate static let quiet = (usual: strength(tone: .quiet, hasMoreContrast: false), more: strength(tone: .quiet, hasMoreContrast: true))
    fileprivate static let faint = (usual: strength(tone: .faint, hasMoreContrast: false), more: strength(tone: .faint, hasMoreContrast: true))
    fileprivate static let problem = (usual: color(problemShades(hasMoreContrast: false)), more: color(problemShades(hasMoreContrast: true)))

    /// Words that open something: the name of a session, or a link to somewhere else.
    static func link(_ contrast: ColorSchemeContrast) -> Color { contrast == .increased ? link.more : link.usual }
    private static let link = (usual: color(linkShades(hasMoreContrast: false)), more: color(linkShades(hasMoreContrast: true)))

    /// Of a dot or a symbol.
    static let problemMark = color(problemMarkShades())

    private static func color(_ shades: Shades) -> Color {
        let (light, dark) = (UIColor(shade: shades.light), UIColor(shade: shades.dark))
        // SwiftUI asks for the colour on its drawing thread, where a closure of the main actor stops the app.
        return Color(uiColor: UIColor { @Sendable traits in traits.userInterfaceStyle == .dark ? dark : light })
    }
}

private extension UIColor {
    /// From `0xRRGGBB`.
    convenience init(shade: UInt32) {
        self.init(red: CGFloat(shade >> 16 & 0xFF) / 255, green: CGFloat(shade >> 8 & 0xFF) / 255, blue: CGFloat(shade & 0xFF) / 255, alpha: 1)
    }
}

extension Tone {
    /// `Color.primary` and not `.primary`, which would mean the colour of whatever this stands in.
    func color(_ contrast: ColorSchemeContrast) -> Color {
        let hasMore = contrast == .increased
        return switch self {
        case .ink: .primary
        case .quiet: .primary.opacity(hasMore ? Styles.quiet.more : Styles.quiet.usual)
        case .faint: .primary.opacity(hasMore ? Styles.faint.more : Styles.faint.usual)
        case .problem: hasMore ? Styles.problem.more : Styles.problem.usual
        case .onInk: Theme.onAccent
        }
    }
}

private extension TextWeight {
    var weight: Font.Weight {
        switch self {
        case .regular: .regular
        case .medium: .medium
        case .semibold: .semibold
        }
    }
}

extension TextSize {
    var font: Font {
        switch self {
        case .mark: .caption2
        case .small: .footnote
        case .compact: .subheadline
        case .reading: .callout
        case .body: .body
        case .large: .title2
        case .figure: .title
        }
    }
}
