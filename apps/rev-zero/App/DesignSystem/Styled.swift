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
    /// How large the words here are, for a drawing that stands among them.
    @Entry var textPoints: CGFloat = 17
}

private struct Styled: ViewModifier {
    let role: TextRole
    let standing: Standing
    @Environment(\.surface) private var surface
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var setting

    func body(content: Content) -> some View {
        let style = Styles.of(role, on: surface, standing)
        let font = style.size.font(at: setting).weight(style.weight.weight)
        content
            .font(style.hasEvenDigits ? font.monospacedDigit() : font)
            .foregroundStyle(style.tone.color(contrast))
            .environment(\.textPoints, style.size.points(at: setting))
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
    @Environment(\.dynamicTypeSize) private var setting

    func body(content: Content) -> some View {
        content
            .font(markBeside(size: Styles.of(role, on: surface, .usual).size).font(at: setting).weight(.semibold))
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
        let (light, dark) = (Color.Ink(shade: shades.light), Color.Ink(shade: shades.dark))
        return Color.varying { isDark, _ in isDark ? dark : light }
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
    #if os(iOS)
    /// The system's text style, which follows the person's setting by itself.
    func font(at setting: DynamicTypeSize) -> Font {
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
    #else
    /// A Mac's text styles are a third smaller and do not follow a setting, so the size comes from the core's table.
    func font(at setting: DynamicTypeSize) -> Font { .system(size: points(at: setting)) }
    #endif

    func points(at setting: DynamicTypeSize) -> CGFloat {
        let sizes = Self.known[self] ?? RevZeroCore.points(size: self)
        Self.known[self] = sizes
        return CGFloat(sizes[setting.place])
    }

    private static var known: [TextSize: [UInt32]] = [:]
}

extension View {
    /// The size of what the system draws in a row or a heading of a list: that of our own words on such a surface, or of
    /// those with another role. A phone's lists have that size by themselves. A Mac's list gives its rows a font of its
    /// own, whatever is said outside it, so this stands on each row.
    func systemWords(on surface: TextPlace, as role: TextRole = .words) -> some View {
        #if os(macOS)
        modifier(SystemWords(surface: surface, role: role, isRow: true))
        #else
        self
        #endif
    }

    /// For what stands under a group of a form or a list.
    func footnote() -> some View { systemWords(on: .page, as: .detail) }
}

#if os(macOS)
extension View {
    /// The same for a whole window, a column or a sheet, and so for the forms in it.
    func systemWordsInside(on surface: TextPlace) -> some View { modifier(SystemWords(surface: surface, role: .words, isRow: false)) }

    /// The size of text in a window, which follows its width and what the person set. For the whole window.
    func textFits(_ width: CGFloat) -> some View { modifier(TextFits(width: width)) }
}

private struct SystemWords: ViewModifier {
    let surface: TextPlace
    let role: TextRole
    let isRow: Bool
    @Environment(\.dynamicTypeSize) private var setting

    func body(content: Content) -> some View {
        let font = Styles.of(role, on: surface, .usual).size.font(at: setting)
        // A list takes a font that equals the one around it for none, and draws the row in its own. One with its weight said
        // is another font to it, and looks the same.
        content.font(isRow ? font.weight(.regular) : font)
    }
}

private struct TextFits: ViewModifier {
    let width: CGFloat
    @Environment(\.dynamicTypeSize) private var asked

    func body(content: Content) -> some View {
        content.dynamicTypeSize(DynamicTypeSize.allCases[Int(settingInWindow(width: UInt32(width), asked: UInt32(asked.place)))])
    }
}
#endif

private extension DynamicTypeSize {
    /// Its place among the settings in the core, which are in the same order.
    var place: Int { Self.allCases.firstIndex(of: self) ?? 0 }
}
