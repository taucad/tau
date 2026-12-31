import PencilKit
import RevZeroCore
import SwiftUI

/// Pictures as large as the screen, one a swipe away from the next, with what they are called and "2 of 4" over them. The
/// person zooms in, draws on them and shares them. What a finger does when, `slide_step` in the core says (D580).
// CUSTOM: the system's viewer (Quick Look) has its own bars, which cannot say this. The pages, the zoom, the way in and out,
// the pens and the sharing are the system's.
final class Slideshow: UIPageViewController, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
    private(set) var slides: Slides
    private let files: [URL]
    /// What the small pictures are called that these grow out of (`PictureSource`).
    private let names: [String]
    private let name: String
    private let onClose: ([Int: PictureMarks]) -> Void
    private var marks: [Int: PictureMarks] = [:]
    private var bar: UIHostingController<SlideshowBar>?
    private lazy var pens: PKToolPicker = {
        // Red first: it is seen on nearly every model.
        let pens = PKToolPicker(toolItems: [
            PKToolPickerInkingItem(type: .pen, color: .systemRed, width: 5, identifier: nil),
            PKToolPickerInkingItem(type: .marker, color: .systemYellow, width: 16, identifier: nil),
            PKToolPickerEraserItem(type: .vector),
        ])
        pens.colorUserInterfaceStyle = .light
        return pens
    }()

    init(files: [URL], names: [String], title: String, start: Int, onClose: @escaping ([Int: PictureMarks]) -> Void) {
        (self.files, self.names, name, self.onClose) = (files, names, title, onClose)
        slides = slidesBegin(count: UInt32(files.count), place: UInt32(start))
        super.init(transitionStyle: .scroll, navigationOrientation: .horizontal, options: [.interPageSpacing: 16])
        delegate = self
        modalPresentationStyle = .fullScreen
        let options = UIViewController.Transition.ZoomOptions()
        // The system closes it by a pinch and a swipe to the side as well. Those belong to the pictures here.
        options.interactiveDismissShouldBegin = { [weak self] finger in
            guard let self else { return true }
            return finger.willBegin && slidesLeave(slides: slides, right: finger.velocity.dx, down: finger.velocity.dy)
        }
        options.alignmentRectProvider = { [weak self] _ in self?.page?.rest }
        // One that is scrolled out of its row shrinks to the middle of the screen.
        preferredTransition = .zoom(options: options) { [weak self] context in
            guard let self, let screen = context.sourceViewController.viewIfLoaded else { return nil }
            return PictureSource.place(of: self.names[Int(slides.place)], in: screen)
        }
    }

    required init?(coder: NSCoder) { nil }

    private var page: SlideshowPage? { viewControllers?.first as? SlideshowPage }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(Theme.canvas)
        dataSource = slidesTurn(slides: slides) ? self : nil
        if let first = page(at: Int(slides.place)) { setViewControllers([first], direction: .forward, animated: false) }
        let bar = UIHostingController(rootView: makeBar())
        self.bar = bar
        bar.view.backgroundColor = .clear
        bar.sizingOptions = .intrinsicContentSize
        bar.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(bar)
        view.addSubview(bar.view)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            bar.view.topAnchor.constraint(equalTo: safe.topAnchor),
            bar.view.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            bar.view.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        bar.didMove(toParent: self)
    }

    override var prefersStatusBarHidden: Bool { !slides.hasBar }
    override var prefersHomeIndicatorAutoHidden: Bool { !slides.hasBar }

    /// Also after a swipe down, and not when one was taken back.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed { take(.closed) }
    }

    override func accessibilityPerformEscape() -> Bool {
        close()
        return true
    }

    private func take(_ event: SlideEvent) {
        let (before, step) = (slides, slideStep(slides: slides, event: event))
        slides = step.slides
        if step.effect == .handOver, !marks.isEmpty { onClose(marks) }
        guard slides != before, !slides.isClosed else { return }
        if slides.isDrawing != before.isDrawing { hold(slides.isDrawing) }
        bar?.rootView = makeBar()
        guard slides.hasBar != before.hasBar, let bar = bar?.view else { return }
        bar.isUserInteractionEnabled = slides.hasBar
        bar.accessibilityElementsHidden = !slides.hasBar
        UIView.animate(withDuration: 0.2) {
            bar.alpha = self.slides.hasBar ? 1 : 0
            // With nothing round it the picture stands on black, as in Photos.
            self.view.backgroundColor = self.slides.hasBar ? UIColor(Theme.canvas) : .black
            self.setNeedsStatusBarAppearanceUpdate()
            self.setNeedsUpdateOfHomeIndicatorAutoHidden()
        }
    }

    /// The pens come and go. While they are out a swipe turns no page.
    private func hold(_ isDrawing: Bool) {
        dataSource = slidesTurn(slides: slides) ? self : nil
        guard let page else { return }
        page.draw(isDrawing)
        pens.setVisible(isDrawing, forFirstResponder: page.canvas)
        if isDrawing {
            pens.addObserver(page.canvas)
            page.canvas.becomeFirstResponder()
        } else {
            page.canvas.resignFirstResponder()
            pens.removeObserver(page.canvas)
        }
    }

    private func makeBar() -> SlideshowBar {
        SlideshowBar(
            title: name, number: slidesNumber(slides: slides), count: slides.count, isDrawing: slides.isDrawing, canUndo: marks[Int(slides.place)] != nil,
            close: { [weak self] in self?.close() }, undo: { [weak self] in self?.page?.canvas.undoManager?.undo() },
            pencil: { [weak self] in self?.pencil() }, share: { [weak self] in self?.share() }
        )
    }

    private func close() { dismiss(animated: true) }

    func pencil() { take(.pencil) }

    #if DEBUG
    /// For the demos, as a finger does it.
    func tap() { take(.tapped) }
    #endif

    /// With what was drawn on it.
    private func share() {
        take(.shared)
        let place = Int(slides.place)
        let (file, drawn) = (files[place], marks[place])
        Task { [weak self] in
            let shared = await Self.shared(file, with: drawn)
            // One tap is enough, and a second one finds it open.
            guard let self, !(presentedViewController is UIActivityViewController), !slides.isClosed else { return }
            let sheet = UIActivityViewController(activityItems: [shared], applicationActivities: nil) // NATIVE
            sheet.popoverPresentationController?.sourceView = bar?.view
            if let bounds = bar?.view.bounds { sheet.popoverPresentationController?.sourceRect = CGRect(x: bounds.maxX - 48, y: bounds.minY, width: 32, height: bounds.height) }
            present(sheet, animated: true)
        }
    }

    /// The picture itself stays as it was, so that a line can be taken back afterwards.
    @concurrent private nonisolated static func shared(_ file: URL, with marks: PictureMarks?) async -> URL {
        guard let data = await marks?.picture(of: file) else { return file }
        let folder = file.deletingLastPathComponent().appending(path: "Drawn on", directoryHint: .isDirectory)
        let copy = folder.appending(path: file.lastPathComponent)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: copy)
            return copy
        } catch { return file }
    }

    private func page(at place: Int) -> SlideshowPage? {
        guard files.indices.contains(place) else { return nil }
        let page = SlideshowPage(files[place], place: place, marks: marks[place])
        page.onTap = { [weak self] in self?.take(.tapped) }
        page.onZoom = { [weak self, weak page] isLarger in if let self, self.page === page { take(.zoomed(isLarger: isLarger)) } }
        page.onDraw = { [weak self] drawn in
            guard let self else { return }
            marks[place] = drawn
            bar?.rootView = makeBar()
        }
        return page
    }

    func pageViewController(_ pages: UIPageViewController, viewControllerBefore page: UIViewController) -> UIViewController? {
        (page as? SlideshowPage).flatMap { self.page(at: $0.place - 1) }
    }

    func pageViewController(_ pages: UIPageViewController, viewControllerAfter page: UIViewController) -> UIViewController? {
        (page as? SlideshowPage).flatMap { self.page(at: $0.place + 1) }
    }

    func pageViewController(_ pages: UIPageViewController, didFinishAnimating finished: Bool, previousViewControllers: [UIViewController], transitionCompleted: Bool) {
        guard transitionCompleted, let page else { return }
        for case let last as SlideshowPage in previousViewControllers where last !== page { last.settle() }
        take(.turned(place: UInt32(page.place)))
    }

    #if DEBUG
    /// For the demos: whether the picture is there and as large as it gets, so that it can be drawn on, and whether something was.
    var isThere: Bool { !isBeingPresented && (page?.canvas.bounds.width ?? 0) > 0 }
    var isMarked: Bool { !marks.isEmpty }

    /// For the demos: a red ring, as somebody would draw it.
    func drawRing() {
        guard let canvas = page?.canvas else { return }
        let (middle, radius) = (CGPoint(x: canvas.bounds.width * 0.36, y: canvas.bounds.height * 0.62), canvas.bounds.width * 0.16)
        let points = (0...40).map { step in
            let angle = Double(step) / 40 * 2 * .pi
            return PKStrokePoint(
                location: CGPoint(x: middle.x + radius * cos(angle), y: middle.y + radius * sin(angle)), timeOffset: Double(step) / 40,
                size: CGSize(width: 5, height: 5), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2
            )
        }
        canvas.drawing = PKDrawing(strokes: [PKStroke(ink: PKInk(.pen, color: .systemRed), path: PKStrokePath(controlPoints: points, creationDate: .now))])
    }
    #endif

    /// The copies have the project's name, which is what a shared picture is called. Those of the
    /// last time make room.
    @concurrent nonisolated static func copies(of pictures: [URL], named name: String) async throws -> [URL] {
        let copies = try places(for: pictures.count, named: name)
        for (picture, copy) in zip(pictures, copies) { try FileManager.default.copyItem(at: picture, to: copy) }
        return copies
    }

    /// The same for pictures that are not sent yet, which have no files.
    @concurrent nonisolated static func copies(of pictures: [Attachment], named name: String) async throws -> [URL] {
        let copies = try places(for: pictures.count, named: name)
        for (picture, copy) in zip(pictures, copies) { try picture.data.write(to: copy) }
        return copies
    }

    private nonisolated static func places(for count: Int, named name: String) throws -> [URL] {
        let files = FileManager.default
        let folder = URL.temporaryDirectory.appending(path: "Slideshow", directoryHint: .isDirectory)
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        return (1...max(1, count)).map { folder.appending(path: count == 1 ? "\(name).jpg" : "\(name) \($0).jpg") }
    }
}

/// The way out, what is seen, and what can be done with it.
private struct SlideshowBar: View {
    let title: String
    /// Missing for a picture alone.
    let number: UInt32?
    let count: UInt32
    let isDrawing: Bool
    let canUndo: Bool
    let close: () -> Void
    let undo: () -> Void
    let pencil: () -> Void
    let share: () -> Void

    var body: some View {
        PanelHeader(close: close) {
            VStack(spacing: 0) {
                Text(title).styled(.title).truncationMode(.middle)
                if let number { Text("\(number) of \(count)").styled(.count) }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .padding(.vertical, 4)
            .titlePill()
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        } actions: {
            ButtonGroup {
                if isDrawing { GroupButton("Undo", symbol: "arrow.uturn.backward", action: undo).disabled(!canUndo) }
                GroupButton(isDrawing ? "Stop drawing" : "Draw on it", symbol: "pencil", isOn: isDrawing, action: pencil)
                GroupButton("Share", symbol: "square.and.arrow.up", action: share)
            }
        }
        .padding(.vertical, 4)
        .animation(Theme.quick, value: isDrawing)
    }
}

extension AppModel {
    /// Show pictures of the open project as large as the screen, from the one that was tapped. Old ones may be gone.
    func show(_ pictures: [URL], from first: URL) async {
        let there = await store.there(pictures)
        guard let start = there.firstIndex(of: first), let title = document?.about.name else { return }
        let names = there.map { $0.deletingPathExtension().lastPathComponent }
        await present(names, of: title, from: start) { try await Slideshow.copies(of: there, named: ExportedFile.safe(title)) } onClose: { [weak self] drawn in
            self?.attach(drawn.map(\.picture))
        }
    }

    /// Show the pictures of a message that is still being written, from the one that was tapped. One that the person draws
    /// on is changed where it stands, because nothing has been sent that has to stay as it was.
    func show(_ pictures: Binding<[Attachment]>, from first: Attachment) async {
        let shown = pictures.wrappedValue
        guard let start = shown.firstIndex(of: first) else { return }
        let title = document?.about.name ?? "Picture"
        await present(shown.map(\.id.uuidString), of: title, from: start) { try await Slideshow.copies(of: shown, named: ExportedFile.safe(title)) } onClose: { [weak self] drawn in
            for (place, changed) in drawn {
                guard let changed else {
                    self?.problem = "A picture you drew on could not be read."
                    continue
                }
                if let now = pictures.wrappedValue.firstIndex(of: shown[place]) { pictures.wrappedValue[now] = changed }
            }
        }
    }

    /// `onClose` gets those that were drawn on, with their places. One that could not be read is missing.
    private func present(
        _ names: [String], of title: String, from start: Int, making: () async throws -> [URL], onClose: @escaping ([(place: Int, picture: Attachment?)]) async -> Void
    ) async {
        guard let screen = Self.front, !(screen is Slideshow) else { return }
        do {
            let copies = try await making()
            // A second tap may have been faster.
            guard let screen = Self.front, !(screen is Slideshow) else { return }
            let show = Slideshow(files: copies, names: names, title: title, start: start) { marks in
                Task {
                    var drawn: [(place: Int, picture: Attachment?)] = []
                    for (place, marks) in marks.sorted(by: { $0.key < $1.key }) {
                        var picture: Attachment?
                        if let data = await marks.picture(of: copies[place]) { picture = await Attachment.make(from: data) }
                        drawn.append((place, picture))
                    }
                    await onClose(drawn)
                }
            }
            screen.present(show, animated: true)
        } catch {
            problem = "The pictures could not be opened."
        }
    }

    /// What the person drew on goes into the message they write next, where it can be taken out again. The picture in the
    /// conversation stays as it was.
    func attach(_ marked: [Attachment?]) {
        let new = marked.compactMap(\.self)
        // The card to write in lies under it.
        drawer = nil
        document?.check.showsFindings = false
        let room: Int
        // A worker is not written to, so its pictures go to the assistant.
        if let session, session.role == .thread {
            room = Attachment.limit - session.draft.pictures.count
            session.draft.pictures += new.prefix(max(0, room))
        } else {
            room = Attachment.limit - agent.draft.pictures.count
            agent.draft.pictures += new.prefix(max(0, room))
        }
        if new.count < marked.count {
            problem = "A picture you drew on could not be read."
        } else if new.count > room {
            problem = "A message holds \(Attachment.limit) pictures, so not all that you drew on were added."
        }
    }

    #if DEBUG
    /// The one that is open, for the demos.
    static var slideshow: Slideshow? { front as? Slideshow }
    #endif

    /// What lies over everything else.
    private static var front: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var front = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow?.rootViewController
        while let next = front?.presentedViewController, !next.isBeingDismissed { front = next }
        return front
    }
}
