import SwiftUI

/// The parts of the settings. To add one, name it here, put it in a group and give it a page in `content`. The list,
/// the two columns of an iPad and the assistant's knowledge of what is there all follow from it.
enum SettingsPage: String, CaseIterable, Identifiable {
    case account, usage, credit, assistant, models, appearance, github, privacy, signatures, speed, flags, about

    /// Parts that belong together stand together. The account has the row at the top.
    static let groups: [[SettingsPage]] = [[.usage, .credit], [.assistant, .models, .appearance, .github], [.privacy, .signatures, .speed, .flags, .about]]

    /// Without those that are behind a switch which is off.
    static func groups(in app: AppModel) -> [[SettingsPage]] {
        groups.map { $0.filter { ($0 != .github || app.flags.contains(.github)) && ($0 != .signatures || app.flags.contains(.signatures)) } }
    }

    var id: String { rawValue }
    var title: String {
        switch self {
        case .github: "GitHub"
        case .models: "Models on this device"
        case .flags: "Feature flags"
        default: rawValue.capitalized
        }
    }

    var symbol: String {
        switch self {
        case .account: "person"
        case .usage: "gauge.with.dots.needle.50percent"
        case .credit: "plus.circle"
        case .assistant: "sparkles"
        case .models: "cpu"
        case .appearance: "circle.lefthalf.filled"
        case .github: "arrow.triangle.branch"
        case .privacy: "hand.raised"
        case .signatures: "signature"
        case .speed: "stopwatch"
        case .flags: "flag"
        case .about: "info.circle"
        }
    }

    /// What is chosen there, where one word says it.
    func value(in app: AppModel) -> String? {
        switch self {
        case .assistant: app.models.choice(app.content.pack, in: nil).map(app.models.name(of:)) ?? "Auto"
        case .appearance: app.appearance.title
        default: nil
        }
    }

    @ViewBuilder var content: some View {
        switch self {
        case .account: AccountPage()
        case .usage: UsagePage()
        case .credit: CreditPage()
        case .assistant: AssistantPage()
        case .models: DeviceModelsPage()
        case .appearance: AppearancePage()
        case .github: GitHubPage()
        case .privacy: PrivacyPage()
        case .signatures: SignaturesPage()
        case .speed: SpeedPage()
        case .flags: FeatureFlagsPage()
        case .about: AboutPage()
        }
    }
}

/// The settings of the app: a list that opens each part, or the list and the open part side by side.
struct SettingsScreen: View {
    /// Told from outside, because a sheet calls itself narrow on an iPad too.
    let isWide: Bool
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        @Bindable var app = app
        Group {
            if isWide {
                // CUSTOM: the system's split view folds into one column in a sheet.
                HStack(spacing: 0) {
                    NavigationStack { column }.frame(width: 300)
                    Divider().ignoresSafeArea()
                    NavigationStack { open.content.page(open.title) }.id(open)
                }
            } else {
                NavigationStack {
                    list.navigationDestination(item: $app.settingsPage) { $0.content.page($0.title) }
                }
            }
        }
        .background(Theme.canvas)
        .presentationSizing(TwoColumns())
        .problemAlert()
    }

    /// Something is always open beside the list.
    private var open: SettingsPage { app.settingsPage ?? .account }

    // MARK: - On a phone

    private var list: some View {
        List { // NATIVE
            Section {
                Button { app.settingsPage = .account } label: { chevron { AccountLabel() } }
            }
            ForEach(SettingsPage.groups(in: app), id: \.self) { group in
                Section {
                    ForEach(group) { page in
                        Button { app.settingsPage = page } label: { chevron { PageLabel(page: page) } }
                    }
                }
            }
        }
        .buttonStyle(.plain)
        .page("Settings")
        .toolbar { close }
    }

    private func chevron(@ViewBuilder _ label: () -> some View) -> some View {
        HStack(spacing: Theme.gap) {
            label()
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
        }
        .contentShape(.rect)
    }

    // MARK: - On an iPad

    private var column: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                pill(.account) { AccountLabel() }
                ForEach(SettingsPage.groups(in: app), id: \.self) { group in
                    Color.clear.frame(height: Theme.pad)
                    ForEach(group) { page in pill(page) { PageLabel(page: page) } }
                }
            }
            .padding(Theme.gap)
        }
        .page("Settings")
        .toolbar { close }
    }

    private func pill(_ page: SettingsPage, @ViewBuilder label: () -> some View) -> some View {
        Button { app.settingsPage = page } label: {
            label()
                .padding(.horizontal, Theme.gap)
                .padding(.vertical, 6)
                .frame(minHeight: Theme.target)
                .background(page == open ? Theme.fill : .clear, in: .rect(cornerRadius: 22))
                .contentShape(.rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(page == open ? .isSelected : [])
    }

    private var close: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { dismiss() } }
    }
}

/// Room for the list and a page. On a phone a sheet has the whole width whatever is asked for.
private nonisolated struct TwoColumns: PresentationSizing {
    func proposedSize(for root: PresentationSizingRoot, context: PresentationSizingContext) -> ProposedViewSize {
        ProposedViewSize(width: 860, height: 760)
    }
}

private struct PageLabel: View {
    let page: SettingsPage
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric private var symbolWidth: CGFloat = 28

    var body: some View {
        // Large words have no room beside each other, so the value goes under the title.
        let isLarge = textSize.isAccessibilitySize
        let words = isLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: Theme.gap))
        HStack(spacing: Theme.gap) {
            Image(systemName: page.symbol).frame(width: symbolWidth)
            words {
                Text(page.title)
                if !isLarge { Spacer(minLength: 0) }
                if let value = page.value(in: app) { Text(value).foregroundStyle(.secondary).lineLimit(isLarge ? nil : 1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Who is signed in.
struct AccountLabel: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let account = app.account
        HStack(spacing: Theme.gap) {
            Group {
                if let initials = account.initials { Text(initials).font(.system(size: 15, weight: .semibold)) } else { Image(systemName: "person").font(.system(size: 17)) }
            }
            .frame(width: Theme.target, height: Theme.target)
            .background(Theme.fill, in: .circle)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(account.isSignedIn ? account.name ?? "Tau account" : "Sign in")
                Group {
                    if !account.isSignedIn {
                        Text("For Tau’s models")
                    } else if let email = account.email, email != account.name {
                        Text(email).truncationMode(.middle)
                    }
                }
                .font(.footnote).foregroundStyle(.secondary).lineLimit(textSize.isAccessibilitySize ? nil : 1)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}
