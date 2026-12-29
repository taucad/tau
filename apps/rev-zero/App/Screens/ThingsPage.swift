import RevZeroCore
import SwiftUI

/// Real things at their own size, to put beside a model: a phone for its case, a coin to compare with.
struct ThingsPage: View {
    let document: ModelDocument
    @Environment(\.dismiss) private var dismiss
    /// The one that is being built.
    @State private var coming: RealThing.ID?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List { // NATIVE
                ForEach(RealThing.groups) { group in
                    Section(group.name) { ForEach(group.things, content: row) }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle("Bring in")
            .navigationBarTitleDisplayMode(.inline)
            .closes { dismiss() }
            .alert("Not brought in", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {} message: { Text(problem ?? "") }
        }
        // A Mac gives a sheet no more room than its content asks for, and a list asks for none.
        .frame(minWidth: ThisDevice.isMac ? 460 : nil, minHeight: ThisDevice.isMac ? 540 : nil)
    }

    /// A tap anywhere on it brings it in.
    private func row(_ thing: RealThing) -> some View {
        HStack(spacing: Theme.gap) {
            Button { bring(thing) } label: {
                HStack(spacing: Theme.gap) {
                    ThingPicture(thing: thing)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(thing.name).styled(.name)
                        Text(thing.detail).styled(.detail)
                        Text(Self.measures(of: thing)).monospacedDigit().styled(.detail)
                    }
                    // A button would centre the lines.
                    .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    ZStack {
                        if coming == thing.id { ProgressView() } else { Image(systemName: "plus.circle.fill").mark(beside: .heading) }
                    }
                    .frame(width: 28)
                }
                .contentShape(.rect)
            }
            .disabled(coming != nil)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Puts one beside the model")
            Menu("Where the size of \(thing.name) is from", systemImage: "info.circle") { // NATIVE
                Section("Its size and weight are from") {
                    ForEach(thing.sources, id: \.self) { source in Link(source.host() ?? source.absoluteString, destination: source) }
                }
            }
            .labelStyle(.iconOnly)
            .frame(minWidth: Theme.target, minHeight: Theme.target)
        }
        // Each of the two answers to its own tap, where a list would give the row's to both.
        .buttonStyle(.borderless)
        .listRowBackground(Theme.card)
    }

    /// Along the longest side first, as people say it.
    private static func measures(of thing: RealThing) -> String {
        let sides = thing.size.sorted(by: >).map { $0.formatted(.number.precision(.fractionLength(0...2))) }.joined(separator: " × ")
        return "\(sides) mm, \(thing.grams.formatted(.number.precision(.significantDigits(1...3)))) g"
    }

    private func bring(_ thing: RealThing) {
        coming = thing.id
        Task {
            problem = await document.add(thing)
            coming = nil
            if problem == nil { dismiss() }
        }
    }
}

private struct ThingPicture: View {
    let thing: RealThing
    @State private var image: UIImage?

    var body: some View {
        ZStack { if let image { Image(uiImage: image).resizable().scaledToFit() } }
            .frame(width: Theme.picture, height: Theme.picture)
            .accessibilityHidden(true)
            .task { if let picture = thing.picture { image = await Stills.image(in: picture) } }
    }
}

/// The way to them, at the end of the list of parts.
struct ThingsRow: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        if !document.isEmpty {
            Button("Bring in a real thing", systemImage: "iphone.gen3") { app.showsThings = true }
                .styled(.action)
                .frame(minHeight: Theme.target)
                .listRowBackground(Color.clear)
        }
    }
}
