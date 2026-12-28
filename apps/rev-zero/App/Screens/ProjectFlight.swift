import SwiftUI

/// One picture of a project or an example on its way from its place to a card and on to the viewer, and back again.
/// After a tap it goes to the viewer without the card.
///
/// Out of the list it flies over the screen that comes back from the side, whose old model is gone by then. Meanwhile the
/// model itself is made ready, and drawn once as the viewer will draw it, so the picture is sharp before it lands.
///
/// The picture is never exchanged for another on the way. It grows from where a finger touched it, and ends as large and in
/// the same place as the viewer draws the same model from the same side. Only then does the viewer take over.
// CUSTOM: the system's menu under a hold has a preview of its own, and cannot hand it on to the screen it opens.
struct ProjectFlight: View {
    /// What the list takes of the window at the left.
    let side: CGFloat
    @Environment(AppModel.self) private var app

    var body: some View {
        GeometryReader { space in
            if let peek = app.peek, let piece = app.piece(peek.piece) {
                Flight(peek: peek, piece: piece, window: space.size, side: side).id(peek.id).transition(.opacity)
            }
        }
        .ignoresSafeArea()
        // Beyond this the card has no room for what it is there to show.
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
}

private struct Flight: View {
    let peek: Peek
    let piece: Piece
    let window: CGSize
    let side: CGFloat

    private enum Stage { case held, card, viewer }

    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var isCalm
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @State private var stage = Stage.held
    /// The screen beneath is there, and only the picture still stands in for the model.
    @State private var isThere = false
    /// The viewer has the model, and the picture goes.
    @State private var isOver = false
    /// The small picture from the list, which turns to the side that the viewer begins with.
    @State private var turning: UIImage?
    @State private var still: UIImage?
    /// The model as the viewer is going to draw it.
    @State private var sharp: UIImage?
    @State private var doomed: Project?
    @ScaledMetric(relativeTo: .subheadline) private var captionHeight: CGFloat = 60
    @ScaledMetric private var rowHeight = Theme.target

    var body: some View {
        ZStack(alignment: .topLeading) {
            Rectangle().fill(.ultraThinMaterial)
                .opacity(stage == .card ? 1 : 0)
                .onTapGesture(perform: close)
                .accessibilityHidden(true)
            ZStack(alignment: .topLeading) {
                surface.place(surfaceFrame)
                picture.place(pictureFrame).opacity(isSpinning ? 0 : 1)
                // Its size stays, because a view of the system does not follow an animated one.
                if peek.place == .page {
                    SpinPicture(piece: piece.id)
                        .frame(width: peek.spot.frame.width, height: peek.spot.frame.height)
                        .scaleEffect(pictureFrame.width / max(peek.spot.frame.width, 1))
                        .position(x: pictureFrame.midX, y: pictureFrame.midY)
                }
            }
            .mask { Rectangle().place(stage == .held ? peek.window ?? whole : whole) }
            .allowsHitTesting(false)
            PieceCaption(piece: piece)
                .padding(.horizontal, Theme.pad)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .place(CGRect(x: card.minX, y: card.maxY, width: card.width, height: captionHeight))
                .opacity(stage == .card ? 1 : 0)
                .accessibilityHidden(true)
            if stage == .card {
                Button(action: open) { Color.clear.contentShape(.rect(cornerRadius: Theme.cardRadius)) }
                    .buttonStyle(.plain)
                    .place(surfaceFrame)
                    .accessibilityLabel("Open \(piece.name)")
                actions
                    .place(actionsFrame)
                    .transition(.scale(scale: 0.8, anchor: isFlat ? .leading : .top).combined(with: .opacity))
            }
        }
        .allowsHitTesting(!isThere)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
        .onChange(of: app.turnedBack) { if $1 == peek.id { goBack() } }
        .task { await arrive() }
    }

    // MARK: - What is seen

    /// The model turns on the card, and is back at its first side by the time that the card is left.
    private var isSpinning: Bool { peek.place == .page && app.spinner.shows(piece.id) }

    private var surface: some View {
        RoundedRectangle(cornerRadius: stage == .viewer && !isCalm ? 0 : Theme.cardRadius, style: .continuous)
            .fill(stage == .viewer ? Theme.canvas : Theme.card)
            .shadow(color: .black.opacity(stage == .card ? 0.16 : 0), radius: 24, y: 8)
            .opacity(isThere || peek.place == .list && (stage == .held || peek.opens) ? 0 : 1)
            .allowsHitTesting(false)
    }

    private var picture: some View {
        ZStack {
            if let turning { Image(uiImage: turning).resizable() }
            if let still { Image(uiImage: still).resizable().transition(.opacity) }
            // There from the start, because a view that comes in on the way would be ahead of the others.
            Image(uiImage: sharp ?? UIImage()).resizable().opacity(sharp == nil ? 0 : 1)
            if turning == nil, still == nil, sharp == nil { Image(systemName: "cube").placeholder(in: Theme.tile) }
        }
        .opacity(isOver ? 0 : 1)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var actions: some View {
        VStack(spacing: 0) {
            Group {
                switch piece {
                case .project(let project):
                    PinButton(project: project)
                    Button("Project settings", systemImage: "gearshape") {
                        close()
                        app.projectInSettings = project
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
                        .foregroundStyle(.red)
                        .deletesProject($doomed)
                case .example:
                    Button("Open a copy", systemImage: "plus.square.on.square", action: open)
                }
            }
            .labelStyle(ActionLabel())
            .buttonStyle(.plain)
            .frame(height: rowHeight)
        }
        .padding(.vertical, 6)
        .glassEffect(.regular, in: .rect(cornerRadius: Theme.rowRadius)) // NATIVE: Liquid Glass
    }

    // MARK: - Where it is

    /// A phone on its side has no room beneath the card.
    private var isFlat: Bool { window.width > window.height && window.height < 560 }
    private var actionsSize: CGSize { CGSize(width: 240, height: rowHeight * (piece.isExample ? 1 : 3) + 12) }

    /// The picture on the card.
    private var card: CGRect {
        let side = min(280, window.width - 96, isFlat ? window.height - captionHeight - 96 : .infinity)
        let size = isFlat
            ? CGSize(width: side + Theme.gap + actionsSize.width, height: side + captionHeight)
            : CGSize(width: side, height: side + captionHeight + Theme.gap + actionsSize.height)
        return CGRect(x: (window.width - size.width) / 2, y: (window.height - size.height) / 2, width: side, height: side)
    }

    private var actionsFrame: CGRect {
        CGRect(
            origin: isFlat ? CGPoint(x: card.maxX + Theme.gap, y: card.minY) : CGPoint(x: card.minX, y: card.maxY + captionHeight + Theme.gap),
            size: actionsSize
        )
    }

    private var whole: CGRect { CGRect(origin: .zero, size: window) }
    private var region: CGRect { CGRect(x: side, y: 0, width: window.width - side, height: window.height) }

    private var pictureFrame: CGRect {
        guard !isCalm else { return card }
        return switch stage {
        case .held: peek.spot.frame
        case .card: card
        case .viewer: ModelView.square(in: region)
        }
    }

    private var surfaceFrame: CGRect {
        let plate = CGRect(x: card.minX, y: card.minY, width: card.width, height: card.height + captionHeight)
        guard !isCalm else { return plate }
        return switch stage {
        case .held: peek.spot.frame
        case .card: plate
        case .viewer: region
        }
    }

    // MARK: - Its way

    private func arrive() async {
        // A picture that does not turn is the large one already.
        if peek.spot.step == nil { still = peek.spot.image } else { turning = peek.spot.image }
        if peek.opens {
            open()
        } else {
            withAnimation(isCalm ? Theme.quick : .spring(duration: 0.4, bounce: 0.18)) { stage = .card }
            AccessibilityNotification.ScreenChanged().post()
        }
        #if DEBUG
        if Demo.view == "preview-landed" {
            Task {
                try? await Task.sleep(for: .seconds(1))
                open()
            }
        }
        #endif
        guard let step = peek.spot.step else { return }
        if peek.opens {
            // Drawn while the small one turns, so it is there as soon as both show the same side.
            async let model = arrival()
            await turn(from: step)
            return await sharpen(with: await model)
        }
        async let large = StillPicture.picture(of: piece.id, in: app)
        if !isCalm { await turn(from: step) }
        let picture = await large
        // Under the sharp picture the small one would only blur its edges.
        withAnimation(Theme.quick) { still = picture } completion: { if still != nil { turning = nil } }
    }

    /// The model as the viewer is going to draw it, or `nil` where nobody is making it.
    private func arrival() async -> UIImage? {
        // One that takes longer to build has its still picture stand in for it.
        let standIn = Task {
            do { try await Task.sleep(for: .seconds(0.25)) } catch { return }
            let picture = await StillPicture.picture(of: piece.id, in: app)
            if !Task.isCancelled { withAnimation(Theme.quick) { still = picture } }
        }
        let size = min(Int((ModelView.square(in: region).width * displayScale).rounded()), 2_048)
        guard case .project(let project) = piece, let renderer = app.renderer, let scene = await app.arrivingModel(of: project.id),
              let picture = await renderer.arrival(
                  of: scene, size: size, scale: Float(displayScale), palette: colorScheme == .dark ? .dark : .light, lines: app.showsLines
              )
        else {
            await standIn.value
            return nil
        }
        standIn.cancel()
        return picture
    }

    /// The model itself takes the place of its small picture on the way.
    private func sharpen(with picture: UIImage?) async {
        guard let picture else { return }
        // Under the sharp picture the small one would only blur its edges. It stays until the sharp one is really there: on
        // a busy phone that is later than the clock says.
        withAnimation(Theme.quick) { sharp = picture } completion: { (turning, still) = (nil, nil) }
        #if DEBUG
        Demo.sharpened = .now
        #endif
    }

    /// The shorter way round to the first side, in a quarter of a second. A busy phone shows fewer sides, and takes no longer.
    private func turn(from step: Int) async {
        // Only the list has pictures that turn.
        guard case .project(let project) = piece else { return }
        let pictures = await Turntable.read(app.store.turntable(of: project.id))
        guard pictures.count > 1 else { return }
        let start = step % pictures.count
        let way = start > pictures.count / 2 ? pictures.count - start : -start
        let count = min(abs(way), 12)
        let clock = ContinuousClock(), begin = clock.now
        var index = 0
        while index < count {
            index = min(max(index + 1, Int((clock.now - begin) / .milliseconds(20)) + 1), count)
            let side = (start + way * index / count + pictures.count) % pictures.count
            guard !Task.isCancelled, let next = await Turntable.unpack(pictures[side]) else { return }
            turning = next
            try? await Task.sleep(for: .milliseconds(20))
        }
    }

    private func close() {
        guard stage == .card else { return }
        goBack()
    }

    private func goBack() {
        app.spinner.letGo(piece.id)
        guard !isCalm else { return withAnimation(Theme.quick) { app.putDown(peek) } }
        withAnimation(Theme.slide) { stage = .held } completion: {
            withAnimation(.easeOut(duration: 0.12)) { app.putDown(peek) }
        }
    }

    private func open() {
        guard stage != .viewer else { return }
        app.spinner.letGo(piece.id)
        withAnimation(isCalm ? Theme.quick : Theme.slide) { stage = .viewer }
        // Out of the way by the time that the picture has arrived.
        app.isDrawerOpen = false
        Task {
            // Opening a project keeps the main thread busy, so it waits until nothing moves.
            try? await Task.sleep(for: .seconds(0.45))
            // Another one was tapped, or the list was pulled open again.
            guard app.peek?.id == peek.id, stage == .viewer else { return }
            let isOpen = peek.opens ? await app.land() : await app.visit(piece)
            guard app.peek?.id == peek.id else { return }
            guard isOpen else {
                // The list has closed by now, and there is no row to go back to.
                return peek.place == .page ? goBack() : app.putDown(peek)
            }
            withAnimation(Theme.quick) { isThere = true }
            await seesModel()
            #if DEBUG
            // For the photograph that is laid over the one of the viewer.
            if Demo.view == "preview-landed" { return }
            #endif
            // The viewer keeps the depth of the picture until the picture is gone, and then takes its own.
            withAnimation(Theme.quick) { isOver = true } completion: { app.putDown(peek) }
        }
    }

    /// Until the viewer shows the model, or something else needs the place.
    private func seesModel() async {
        let clock = ContinuousClock()
        var built: ContinuousClock.Instant?
        while let document = app.document, document.id == app.peek?.project, !document.isInSight, document.failure == nil, !document.isEmpty,
            app.panel == nil, !app.isDrawerOpen {
            if document.scene != nil { built = built ?? clock.now }
            // A viewer that cannot draw does not keep the picture for ever.
            if let built, clock.now - built > .seconds(3) { return }
            do { try await Task.sleep(for: .milliseconds(20)) } catch { return }
        }
    }
}

/// The words at the left and the symbol before them, over the whole width.
private struct ActionLabel: LabelStyle {
    func makeBody(configuration: LabelStyleConfiguration) -> some View {
        HStack(spacing: Theme.gap) {
            configuration.icon.frame(width: 24)
            configuration.title.lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Theme.pad)
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
    }
}

private extension View {
    func place(_ frame: CGRect) -> some View { self.frame(width: frame.width, height: frame.height).position(x: frame.midX, y: frame.midY) }
}
