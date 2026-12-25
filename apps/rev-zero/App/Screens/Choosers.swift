import RevZeroCore
import SwiftUI

/// Something the composer can open a list of.
enum Chooser { case model, kernel }

/// The models that can answer, best first and by maker, as in Tau on the web.
struct ModelChooser: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app
    @State private var showsAll = false

    var body: some View {
        ChoiceList {
            ChoiceRow(title: "Auto", detail: automatic, symbol: "sparkles", isOn: choice == nil) {
                app.models.choose(nil)
                done()
            }
            ForEach(makers, id: \.self) { maker in
                ChoiceHeader(maker)
                ForEach(listed.filter { $0.provider.name == maker }) { model in
                    let pause = app.content.pack.pause(of: model.id)
                    ChoiceRow(
                        title: model.name, detail: pause?.reason ?? model.description,
                        isOn: model.id == choice, isPaused: pause != nil
                    ) {
                        app.models.choose(model.id)
                        done()
                    }
                }
            }
            if listed.isEmpty {
                // Offline since the app was installed.
                Text("The models appear when you are online.")
                    .font(.footnote).foregroundStyle(.secondary)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 8)
            }
            if !showsAll, listed.count < app.models.models.count {
                Divider().padding(.horizontal, Theme.pad).padding(.vertical, 4)
                Button { withAnimation(Theme.quick) { showsAll = true } } label: {
                    Text("More models").foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
                        .padding(.horizontal, Theme.pad)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .task { await app.models.refresh() }
    }

    private var choice: String? { app.models.choice(app.content.pack) }
    private var automatic: String {
        "Picks a model for each request" + (app.models.last.map { ". Last: \(app.models.name(of: $0))" } ?? "")
    }
    /// The one to show first: the choice, or what Auto would take for ordinary work.
    private var inUse: String { app.models.pick(for: .standard, app.content.pack).model }
    private var listed: [AssistantModel] { app.models.models.filter { showsAll || $0.recommended == true || $0.id == inUse } }
    /// In the order of the list, with the maker of the model in use first: another may be paused.
    private var makers: [String] {
        let first = listed.first { $0.id == inUse }?.provider.name
        return listed.reduce(into: first.map { [$0] } ?? []) { makers, model in
            if !makers.contains(model.provider.name) { makers.append(model.provider.name) }
        }
    }
}

/// How new models are made.
struct KernelChooser: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ChoiceList {
            ChoiceHeader("Kernel for new models")
            ForEach(Kernel.allCases) { kernel in
                ChoiceRow(title: kernel.title, detail: kernel.detail, symbol: kernel.symbol, isOn: kernel == app.kernel) {
                    app.kernel = kernel
                    done()
                }
            }
            if let document = app.document, !document.isEmpty {
                Text("This project keeps the kernel it is made with\(document.project.kernel.map { ", \($0.title)" } ?? "").")
                    .font(.footnote).foregroundStyle(.secondary)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 8)
            }
        }
    }
}

/// A short list in a card beside the button that opened it.
// CUSTOM: a system menu cannot say why a row is off, and gives a description one line.
private struct ChoiceList<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var height: CGFloat = 200

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { content }
                .padding(.vertical, 8)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(width: 304, height: min(height, 420))
        .presentationCompactAdaptation(.popover) // NATIVE: a popover on a phone too
        .presentationBackground(Theme.card)
    }
}

private struct ChoiceHeader: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(title)
            .font(.footnote).foregroundStyle(.secondary)
            .padding(.horizontal, Theme.pad).padding(.top, 10).padding(.bottom, 2)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct ChoiceRow: View {
    let title: String
    var detail: String?
    var symbol: String?
    let isOn: Bool
    var isPaused = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.gap) {
                if let symbol { Image(systemName: symbol).frame(width: 24) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).foregroundStyle(isPaused ? .secondary : .primary)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(3) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if isOn { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
            }
            .padding(.horizontal, Theme.pad).padding(.vertical, 7)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isPaused)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
