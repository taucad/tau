import SwiftUI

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
        .closes { dismiss() }
    }

    private func chevron(@ViewBuilder _ label: () -> some View) -> some View {
        HStack(spacing: Theme.gap) {
            label()
            Image(systemName: "chevron.right").mark(beside: .words).accessibilityHidden(true)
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
        .closes { dismiss() }
    }

    private func pill(_ page: SettingsPage, @ViewBuilder label: () -> some View) -> some View {
        Button { app.settingsPage = page } label: {
            label()
                .padding(.horizontal, Theme.gap)
                .padding(.vertical, 6)
                .frame(minHeight: Theme.target)
                .background(page == open ? Theme.fill : .clear, in: .rect(cornerRadius: Theme.rowRadius))
                .contentShape(.rect(cornerRadius: Theme.rowRadius))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(page == open ? .isSelected : [])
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
                if let value = page.value(in: app) { Text(value).styled(.words, .back).lineLimit(isLarge ? nil : 1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}
