import RevZeroCore
import simd
import SwiftUI

/// The main model and every idea that is still open, side by side, to keep one of them.
///
/// All of them are drawn to one scale and turn together under one finger, so that what differs is the model and never the
/// view. `compareTiles` in the core shares out the window, and `passedOver` says what becomes of those that are not kept.
struct ComparePage: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var past = ScenePast()
    /// Each version as it is drawn. A model holds what it is drawn with by itself.
    @State private var stills: [String: SceneStill] = [:]
    /// Those that could not be drawn at all.
    @State private var lost: Set<String> = []
    @State private var turning = Together()
    /// The idea that was to be kept, and what it and the one it goes into have both changed.
    @State private var clash: (view: SceneViewed, things: [SceneThing], parts: [PartsChoice])?
    /// The same for parts, which are chosen one by one.
    @State private var parting: (view: SceneViewed, questions: [PartsAsked])?
    @State private var isKeeping = false

    var body: some View {
        NavigationStack {
            GeometryReader { room in
                let size = room.size
                let tiles = compareTiles(count: UInt32(open.count), width: UInt32(max(size.width, 0)), height: UInt32(max(size.height, 0)))
                // Large words need the whole width of a phone. The models are one above the other then, and two are in sight.
                let isOneColumn = isLarge && size.width < 360 * CGFloat(tiles.columns)
                let columns = isOneColumn ? 1 : Int(tiles.columns)
                let height = isLarge ? max(isOneColumn ? size.height / 2 : CGFloat(tiles.height), 320) : CGFloat(tiles.height)
                let rows = (open.count + columns - 1) / columns
                ScrollView { // NATIVE
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: columns), spacing: 0) {
                        ForEach(open, id: \.view) { tile($0).frame(height: height) }
                    }
                    // So large, it would take the models' room.
                    if isLarge { hint }
                }
                .scrollDisabled(!isLarge && height * CGFloat(rows) <= size.height)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { if !isLarge { hint.background(Theme.canvas) } }
            .background(Theme.canvas)
            .titled("Compare")
            .closes { app.isComparing = false }
        }
        .task(id: document.landings) { await load() }
        .confirmationDialog("Both were changed", isPresented: Binding(get: { clash != nil }, set: { if !$0 { clash = nil } }), titleVisibility: .visible, presenting: clash) { clash in // NATIVE
            Button("Keep the idea’s") { keep(clash.view, asked: clash.things, parts: clash.parts) }
            Button("Cancel", role: .cancel) {}
        } message: { clash in
            Text("\(document.words(for: clash.things)) changed in “\(title(of: clash.view))” and in what it was started from. Undo brings yours back.")
        }
        .sheet(isPresented: Binding(get: { parting != nil }, set: { if !$0 { parting = nil } })) {
            if let parting { PartQuestions(questions: parting.questions, idea: title(of: parting.view)) { keep(parting.view, parts: $0) } }
        }
        .problemAlert()
    }

    private var hint: some View {
        Text(isBusy ? "\(workers.formatted(.list(type: .and))) \(workers.count == 1 ? "is" : "are") at work here. You can keep one when that is done, or when you stop it." : "Keep one to go on with it. The others are put away, and stay in the history.")
            .styled(.detail)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, Theme.pad).padding(.vertical, 8)
    }

    private var isLarge: Bool { textSize.isAccessibilitySize }
    /// Those who change one of these now.
    private var workers: [String] { open.flatMap { app.agent.workers(in: $0.view) } }
    private var isBusy: Bool { !workers.isEmpty }
    private var open: [SceneViewed] { past.views.filter { $0.end == nil } }
    private func title(of view: SceneViewed) -> String { view.name ?? "Main" }

    /// The box around all of them, by which each is framed.
    private var box: (low: SIMD3<Float>, high: SIMD3<Float>)? {
        var box: (low: SIMD3<Float>, high: SIMD3<Float>)?
        for view in open {
            guard let bounds = stills[view.newest]?.scene?.build.bounds, let low = SIMD3<Float>(bounds.min), let high = SIMD3<Float>(bounds.max) else { continue }
            box = (simd_min(box?.low ?? low, low), simd_max(box?.high ?? high, high))
        }
        return box
    }

    private func load() async {
        past = await document.past()
        let versions = Set(open.map(\.newest))
        stills = stills.filter { versions.contains($0.key) }
        lost = []
        for version in open.map(\.newest) where stills[version] == nil {
            let still = await document.still(of: version)
            // Something has changed meanwhile, and this begins again.
            guard !Task.isCancelled else { return }
            if let still { stills[version] = still } else { lost.insert(version) }
        }
    }

    // MARK: - One of them

    private func tile(_ view: SceneViewed) -> some View {
        let still = stills[view.newest]
        return VStack(spacing: 0) {
            ZStack {
                if let scene = still?.scene, let renderer = app.renderer {
                    ComparedModel(scene: scene, title: title(of: view), box: box, renderer: renderer, turning: turning, lines: app.showsLines, grid: app.showsGrid)
                } else if still == nil, !lost.contains(view.newest) {
                    ProgressView()
                } else {
                    Image(systemName: "cube").placeholder(in: Theme.target).accessibilityHidden(true)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 80, maxHeight: .infinity)
            // Beside each other while there is room for the words.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    words(for: view, still).fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 0)
                    keepButton(view)
                }
                // In a narrow tile the size has a line to itself.
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        name(of: view)
                        Spacer(minLength: 0)
                        keepButton(view)
                    }
                    detail(of: view, still)
                }
            }
            .surface(.rows)
            .padding(.horizontal, Theme.gap).padding(.bottom, 8)
            .layoutPriority(1)
        }
        .overlay { Rectangle().strokeBorder(Theme.line, lineWidth: 0.5).allowsHitTesting(false) }
        .accessibilityElement(children: .contain)
    }

    private func words(for view: SceneViewed, _ still: SceneStill?) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            name(of: view)
            detail(of: view, still)
        }
    }

    private func name(of view: SceneViewed) -> some View { Text(title(of: view)).styled(.name).lineLimit(2) }

    @ViewBuilder private func detail(of view: SceneViewed, _ still: SceneStill?) -> some View {
        if let trouble = still?.missing.first ?? (lost.contains(view.newest) ? "It cannot be shown now." : nil) {
            Text(trouble).styled(.detail, .problem).lineLimit(2)
        } else {
            Text(details(of: view, still)).styled(.detail).lineLimit(isLarge ? 2 : 1)
        }
    }

    private func details(of view: SceneViewed, _ still: SceneStill?) -> String {
        if view.name != nil, view.newest == view.start { return "Nothing changed yet" }
        guard let bounds = still?.scene?.build.bounds else { return " " }
        return zip(bounds.min, bounds.max).map { ($1 - $0).formatted(.number.precision(.fractionLength(0...1))) }.joined(separator: " × ") + " mm"
    }

    private func keepButton(_ view: SceneViewed) -> some View {
        Button("Keep") { keep(view) }
            .buttonStyle(.bordered) // NATIVE
            .frame(minHeight: Theme.target)
            .fixedSize()
            .disabled(isBusy || isKeeping)
            .accessibilityLabel("Keep \(title(of: view))")
    }

    // MARK: - Keeping

    /// `asked` is what the person was told of and takes the idea's for.
    private func keep(_ view: SceneViewed, asked: [SceneThing] = [], parts: [PartsChoice] = []) {
        let seen = Set(open.map(\.view))
        isKeeping = true
        Task {
            defer { isKeeping = false }
            switch await document.keep(view, of: past.views, seen: seen, asked: asked, parts: parts) {
            case .kept: app.isComparing = false
            case .clash(let things): clash = (view, things, parts)
            case .parts(let questions): parting = (view, questions)
            case .failed: app.problem = "“\(title(of: view))” could not be kept, and nothing was changed. Try again."
            }
        }
    }
}

extension ModelDocument {
    enum Kept {
        case kept, failed
        /// These changed in the idea and in what it goes into.
        case clash([SceneThing])
        /// Both have other states of the same parts, and the person says which to go on with.
        case parts([PartsAsked])
    }

    /// Take one idea in, put the others away that were `seen` beside it, and go on where it went. Keeping the main one only
    /// puts the others away. In a conflict nothing is done before the person has said so: `asked` is what they were told of.
    func keep(_ view: SceneViewed, of views: [SceneViewed], seen: Set<String>, asked: [SceneThing] = [], parts: [PartsChoice] = []) async -> Kept {
        var place = view.view
        if view.name != nil {
            var answer = await use(view.view, parts: parts)
            if case .conflict(let things) = answer {
                if parts.isEmpty, asked.isEmpty {
                    let questions = await partQuestions(in: view.view)
                    guard questions.isEmpty else { return .parts(questions) }
                }
                guard things.allSatisfy(asked.contains) else { return .clash(things) }
                answer = await use(view.view, regardless: true, parts: parts)
            }
            switch answer {
            case .landed(let into, _, _), .unchanged(let into, _): place = into
            case .started, .done, .closed, .outOfDate, .conflict, .held, .refused, .untested, .worse, nil: return .failed
            }
        }
        let places = Dictionary(uniqueKeysWithValues: views.enumerated().map { ($1.view, UInt32($0)) })
        let all = views.map { Candidate(from: places[$0.from] ?? 0, isOpen: $0.end == nil, isSeen: seen.contains($0.view)) }
        for idea in passedOver(all: all, kept: places[view.view] ?? 0) { await putAway(views[Int(idea)].view) }
        await show(place)
        return .kept
    }
}

/// Those that are looked at together: whoever is under the finger leads, and the others follow.
final class Together {
    private var canvases: [Weak] = []
    /// Where the leader looks from, for one that comes later.
    private var last: Camera?

    private struct Weak { weak var canvas: ModelCanvas? }

    func join(_ canvas: ModelCanvas) {
        canvases.removeAll { $0.canvas == nil }
        canvases.append(Weak(canvas: canvas))
        if let last { canvas.begin(like: last) }
        canvas.onLead = { [weak self, weak canvas] camera in
            guard let self else { return }
            last = camera
            for other in canvases where other.canvas !== canvas { other.canvas?.follow(camera) }
        }
    }
}

/// One of several models that are looked at together. A finger turns it, and nothing in it can be picked or changed.
private struct ComparedModel: ViewOfSystem {
    let scene: ModelScene
    let title: String
    let box: (low: SIMD3<Float>, high: SIMD3<Float>)?
    let renderer: Renderer
    let turning: Together
    let lines: Bool
    let grid: Bool
    @Environment(\.colorScheme) private var colorScheme

    #if os(iOS)
    func makeUIView(context: Context) -> ModelCanvas { make() }
    func updateUIView(_ canvas: ModelCanvas, context: Context) { update(canvas) }
    static func dismantleUIView(_ canvas: ModelCanvas, coordinator: ()) { canvas.stop() }
    #else
    func makeNSView(context: Context) -> ModelCanvas { make() }
    func updateNSView(_ canvas: ModelCanvas, context: Context) { update(canvas) }
    static func dismantleNSView(_ canvas: ModelCanvas, coordinator: ()) { canvas.stop() }
    #endif

    private func make() -> ModelCanvas {
        let canvas = ModelCanvas(renderer: renderer, onShow: { _, _, _ in }, onDrawn: { _ in }, onSelect: { _ in {} })
        canvas.isOnlyTurned = true
        turning.join(canvas)
        return canvas
    }

    private func update(_ canvas: ModelCanvas) {
        canvas.say(name: "Model of \(title)", state: nil)
        canvas.box = box
        canvas.show(scene, selection: nil, parts: [], look: 0, sight: nil, palette: colorScheme == .dark ? .dark : .light, lines: lines, grid: grid)
    }
}
