import SwiftUI

/// The parts of the settings. To add one, name it here, put it in a group and give it a page in `content`. The list,
/// the two columns of an iPad and the assistant's knowledge of what is there all follow from it.
enum SettingsPage: String, CaseIterable, Identifiable {
    case account, usage, credit, assistant, models, appearance, notifications, github, privacy, signatures, speed, flags, about

    /// Parts that belong together stand together. The account has the row at the top.
    static let groups: [[SettingsPage]] = [[.usage, .credit], [.assistant, .models, .appearance, .notifications, .github], [.privacy, .signatures, .speed, .flags, .about]]

    /// Without those that are behind a switch which is off.
    static func groups(in app: AppModel) -> [[SettingsPage]] {
        groups.map { $0.filter { page in page.flag.map { app.flags.contains($0) } ?? true } }
    }

    /// The switch it is behind.
    private var flag: FeatureFlag? {
        switch self {
        case .github: .github
        case .models: .deviceModels
        case .signatures: .signatures
        case .speed: .debugging
        default: nil
        }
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
        case .notifications: "bell"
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
        case .notifications: NotificationsPage()
        case .github: GitHubPage()
        case .privacy: PrivacyPage()
        case .signatures: SignaturesPage()
        case .speed: SpeedPage()
        case .flags: FeatureFlagsPage()
        case .about: AboutPage()
        }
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
                if let initials = account.initials { Text(initials) } else { Image(systemName: "person") }
            }
            .symbol(in: Theme.target)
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
                .styled(.detail).lineLimit(textSize.isAccessibilitySize ? nil : 1)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }
}
