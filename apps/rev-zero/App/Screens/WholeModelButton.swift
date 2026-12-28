import SwiftUI

/// The way back from parts shown alone. There is one, in one of two places: with its words over the bar while the model
/// has the screen, and as a small button at the top right of the panel while one is open.
struct WholeModelButton: View {
    static let title = "Show whole model"
    static let symbol = "cube"

    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            if !document.isolated.isEmpty {
                Button(action: document.showWhole) {
                    WholeModelWords()
                        .padding(.horizontal, 20)
                        .frame(minHeight: Theme.target)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule) // NATIVE: Liquid Glass
                .background { SpotMark(spot: app.wayBack.bar) }
                .opacity(app.wayBack.isFlying ? 0 : 1)
                .padding(.top, Theme.gap)
                .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
        }
        .animation(Theme.quick, value: document.isolated.isEmpty)
    }
}

/// The same in a panel. The face is the system bar's own or a round one, as with "Reset all".
struct SmallWholeModelButton<Face: View>: View {
    let document: ModelDocument
    @ViewBuilder let face: (_ show: @escaping () -> Void) -> Face
    @Environment(AppModel.self) private var app

    var body: some View {
        face(document.showWhole)
            .disabled(document.isolated.isEmpty)
            .background { SpotMark(spot: app.wayBack.panel) }
            .opacity(app.wayBack.isFlying ? 0 : 1)
    }
}

enum SmallWholeModel {
    /// Among the parts it is always there, and pale while nothing is shown alone. Elsewhere it comes when it is needed.
    static func isWanted(in panel: Panel, of document: ModelDocument) -> Bool {
        !document.isolated.isEmpty || panel == .parts && document.listsSeveralParts
    }
}

private struct WholeModelWords: View {
    var body: some View { Text(WholeModelButton.title).font(.subheadline.weight(.medium)) }
}

/// Turns the button in one place into the one in the other when a panel comes or goes.
// CUSTOM: a sheet is a presentation of its own, and neither `matchedGeometryEffect` nor `glassEffectID` reaches from one
// into another. So a drawn copy goes from place to place above both, and the two buttons are hidden for that moment.
@Observable
final class WayBack {
    enum Place { case bar, panel }

    @ObservationIgnored let bar = Spot()
    @ObservationIgnored let panel = Spot()
    private(set) var isFlying = false
    /// The panel's sheet has been let go and slides away. The bar beneath it is there from this moment.
    var isPanelLeaving = false
    @ObservationIgnored private var flight: Task<Void, Never>?
    @ObservationIgnored private var course: Course?
    @ObservationIgnored private var sky: UIView?

    func fly(to place: Place, scheme: ColorScheme) {
        let (from, to) = place == .bar ? (panel, bar) : (bar, panel)
        // Turned round on its way, it goes on from where it is.
        let now = course?.point(at: .now)
        guard let window = from.window ?? to.window, let start = now?.frame ?? from.seen(as: place == .bar ? .panel : .bar) else { return land() }
        land()
        let course = Course(start: start, share: now?.share ?? (place == .bar ? 0 : 1), place: place, target: to)
        self.course = course
        isFlying = true

        let host = UIHostingController(rootView: Flyer(course: course))
        host.safeAreaRegions = []
        host.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        let sky: UIView = host.view
        sky.backgroundColor = .clear
        sky.isUserInteractionEnabled = false
        sky.accessibilityElementsHidden = true
        sky.frame = window.bounds
        // A sheet that comes is added later, and would cover it.
        sky.layer.zPosition = 1
        window.addSubview(sky)
        self.sky = sky

        flight = Task { [weak self] in
            // The other place exists a few frames after the panel has begun to move.
            for _ in 0..<60 where to.ahead(as: place) == nil {
                try? await Task.sleep(for: .milliseconds(8))
                if Task.isCancelled { return }
            }
            course.began = .now
            try? await Task.sleep(for: .seconds(Course.time))
            // Another flight may have taken its place.
            if !Task.isCancelled { self?.land() }
        }
    }

    #if DEBUG
    /// Where the drawn copy is, for CI.
    var place: (frame: CGRect, share: Double)? { course?.point(at: .now) }
    #endif

    private func land() {
        flight?.cancel()
        sky?.removeFromSuperview()
        (flight, sky, course) = (nil, nil, nil)
        if isFlying { isFlying = false }
    }
}

/// Where one of the two buttons is in its window.
final class Spot {
    fileprivate(set) weak var view: UIView?
    fileprivate(set) weak var window: UIWindow?
    fileprivate var last: CGRect?

    /// Where it is seen at this moment, also in the middle of an animation, or was seen last.
    fileprivate func seen(as place: WayBack.Place) -> CGRect? {
        guard let view, let window = view.window else { return last.map { shape($0, as: place) } }
        let layer = view.layer.presentation() ?? view.layer
        let frame = layer.convert(layer.bounds, to: window.layer.presentation() ?? window.layer)
        return frame.isEmpty ? nil : shape(frame, as: place)
    }

    /// Where it will be when everything has come to rest. Nothing before it is laid out.
    fileprivate func ahead(as place: WayBack.Place) -> CGRect? {
        guard let view, view.window != nil, !view.bounds.isEmpty else { return nil }
        return shape(view.convert(view.bounds, to: nil), as: place)
    }

    /// The system draws the disc of a button in its bar, and tells nobody how large it is.
    private func shape(_ frame: CGRect, as place: WayBack.Place) -> CGRect {
        guard place == .panel else { return frame }
        return CGRect(x: frame.midX - Theme.target / 2, y: frame.midY - Theme.target / 2, width: Theme.target, height: Theme.target)
    }
}

private struct SpotMark: UIViewRepresentable {
    let spot: Spot

    func makeUIView(context: Context) -> Mark {
        let mark = Mark()
        mark.spot = spot
        mark.isUserInteractionEnabled = false
        return mark
    }

    func updateUIView(_ mark: Mark, context: Context) {}

    final class Mark: UIView {
        var spot: Spot?

        override func willMove(toWindow window: UIWindow?) {
            super.willMove(toWindow: window)
            guard window == nil, self.window != nil, let spot, spot.view === self else { return }
            spot.last = convert(bounds, to: nil)
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window else { return }
            spot?.view = self
            spot?.window = window
        }
    }
}

/// The way between the two places. It reads the end again for every frame, because a sheet may still be finding its place.
private final class Course {
    /// When it has come to rest, to less than a point.
    static let time = 0.65
    private static let spring = Spring(duration: 0.42, bounce: 0)

    let start: CGRect
    /// How much of it is the large button, from 0 to 1.
    let share: Double
    let place: WayBack.Place
    let target: Spot
    var began: Date?

    init(start: CGRect, share: Double, place: WayBack.Place, target: Spot) {
        (self.start, self.share, self.place, self.target) = (start, share, place, target)
    }

    func point(at date: Date) -> (frame: CGRect, share: Double) {
        guard let began, let end = target.ahead(as: place) else { return (start, share) }
        let time = date.timeIntervalSince(began)
        let way = time >= Self.time ? 1 : min(max(Self.spring.value(target: 1.0, time: max(time, 0)), 0), 1)
        func between(_ from: CGFloat, _ to: CGFloat) -> CGFloat { from + (to - from) * way }
        let frame = CGRect(
            x: between(start.minX, end.minX), y: between(start.minY, end.minY),
            width: between(start.width, end.width), height: between(start.height, end.height)
        )
        return (frame, share + ((place == .bar ? 1 : 0) - share) * way)
    }
}

private struct Flyer: View {
    let course: Course

    var body: some View {
        TimelineView(.animation) { time in
            let point = course.point(at: time.date)
            ZStack {
                Image(systemName: WholeModelButton.symbol)
                    .font(.system(size: 17, weight: .medium))
                    .opacity(max(0, 1 - point.share * 2))
                WholeModelWords()
                    .fixedSize()
                    .opacity(max(0, point.share * 2 - 1))
            }
            .frame(width: point.frame.width, height: point.frame.height)
            .clipShape(.capsule)
            .glassEffect(.regular, in: .capsule) // NATIVE: Liquid Glass
            .position(x: point.frame.midX, y: point.frame.midY)
        }
        .ignoresSafeArea()
    }
}

/// Says when a sheet has been let go, by a button or by a finger, while it still slides. SwiftUI says so when it is gone.
struct Departure: UIViewControllerRepresentable {
    let leaves: () -> Void
    let stays: () -> Void

    func makeUIViewController(context: Context) -> Watcher { Watcher() }

    func updateUIViewController(_ watcher: Watcher, context: Context) {
        watcher.leaves = leaves
        watcher.stays = stays
    }

    final class Watcher: UIViewController {
        var leaves: () -> Void = {}
        var stays: () -> Void = {}

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            stays()
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            // Another screen over the sheet hides it too.
            var above: UIViewController? = self
            while let screen = above, !screen.isBeingDismissed { above = screen.parent }
            guard above != nil else { return }
            guard let coordinator = transitionCoordinator, coordinator.isInteractive else { return leaves() }
            coordinator.notifyWhenInteractionChanges { [weak self] context in
                if !context.isCancelled { self?.leaves() }
            }
        }
    }
}
