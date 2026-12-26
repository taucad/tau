import RealityKit
import RevZeroCore
import SwiftUI

/// The model in the room, with everything the model's own screen has: the assistant, parameters, parts and the
/// conversation.
struct RoomScreen: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.horizontalSizeClass) private var width
    @State private var room = Room()
    @State private var camera: RoomCamera?
    @State private var isRefused = false
    /// From the finger to the model's foot on the picture, while it is dragged.
    @State private var grip: CGSize?
    /// The room the system keeps at the top. An iPad keeps almost none.
    @State private var top: CGFloat = 0
    // The system can end a gesture without saying so. These fall back by themselves.
    @GestureState private var isDragging = false
    @GestureState private var isTurning = false
    @GestureState private var isPinching = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let camera { picture(camera) } else if isRefused { refusal }
            if isTalking {
                ConversationPanel(document: document)
                    // Below the controls, which stay in reach.
                    .safeAreaPadding(.top, Theme.target + Theme.pad)
                    .transition(.opacity)
                    .accessibilityAction(.escape) { app.panel = nil }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { top = $0 }
        .overlay(alignment: .top) { controls }
        .overlay(alignment: .trailing) { if isWide, !isTalking, let panel = app.panel { side(panel) } }
        .safeAreaInset(edge: .bottom) { if !isCovered { AgentBar(actions: AgentBar.panels(of: app)) } }
        .animation(Theme.quick, value: app.panel)
        // Controls float over a camera picture, whatever the phone's own appearance.
        .environment(\.colorScheme, .dark)
        .statusBarHidden()
        .sheet(isPresented: Binding(get: { isCovered }, set: { if !$0, isCovered { app.panel = nil } })) {
            // Low enough to watch the model change above it.
            PanelSheet(document: document, height: .fraction(0.42)).preferredColorScheme(.dark)
        }
        .task {
            guard camera == nil else { return }
            guard await RoomCamera.isAllowed() else { return isRefused = true }
            let camera = RoomCamera(showing: room.anchor) { [room, measurements = document.measurements] camera, time in
                room.update(with: camera, after: time)
                measurements.showedRoom(after: time)
            }
            self.camera = camera
            app.roomPicture = { [weak camera] in await camera?.picture() }
        }
        .onDisappear { app.roomPicture = nil }
        .onChange(of: document.schedule.shown, initial: true) { show() }
        .onChange(of: document.selection) { show() }
        .onChange(of: document.part) { show() }
        .sensoryFeedback(.impact, trigger: room.phase) { $1 == .standing && $0 != .held }
        .sensoryFeedback(.selection, trigger: room.scale == 1) { $1 && !room.holdsSize }
    }

    private func show() { room.show(document.scene, selection: document.selection, part: document.part) }

    private var isWide: Bool { width == .regular }
    private var isTalking: Bool { app.panel == .conversation }
    private var isCovered: Bool { app.panel != nil && !isTalking && !isWide }

    /// Beside the model, over the camera picture.
    private func side(_ panel: Panel) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(panel.title).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                RoundButton("Done", symbol: "xmark") { app.panel = nil }
            }
            .padding(Theme.pad)
            PanelContent(panel: panel, document: document)
        }
        .frame(width: 360)
        // CUSTOM: paper, not glass, because it holds words to read.
        .background(Theme.canvas, in: .rect(cornerRadius: Theme.cardRadius))
        .clipShape(.rect(cornerRadius: Theme.cardRadius))
        .padding(.trailing, Theme.pad)
        .padding(.top, topPadding + Theme.target + Theme.gap)
        .padding(.bottom, Theme.pad)
        .transition(.move(edge: .trailing).combined(with: .opacity))
    }

    // MARK: - Hands

    private func picture(_ camera: RoomCamera) -> some View {
        ZStack {
            RoomPicture(camera: camera)
            // Touches are read above the camera picture, in the same coordinates.
            Color.clear.contentShape(.rect)
                .gesture(DragGesture(minimumDistance: 8).updating($isDragging) { _, isOn, _ in isOn = true }.onChanged { drag($0, camera) })
                .simultaneousGesture(RotateGesture().updating($isTurning) { _, isOn, _ in isOn = true }.onChanged { room.turn(by: Float($0.rotation.radians)) })
                .simultaneousGesture(MagnifyGesture().updating($isPinching) { _, isOn, _ in isOn = true }.onChanged { room.zoom(by: Float($0.magnification)) })
                .simultaneousGesture(SpatialTapGesture().onEnded {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    tap($0.location, camera)
                })
                .onChange(of: isDragging) { if !isDragging { letGo(camera) } }
                .onChange(of: isTurning) { if !isTurning { room.endTurn() } }
                .onChange(of: isPinching) { if !isPinching { room.endZoom() } }
                .accessibilityElement()
                .accessibilityLabel("Model in your room")
                .accessibilityHint(gestureHint)
                .accessibilityAction { if !room.isPlaced { room.setDown(with: camera) } }
        }
        .ignoresSafeArea()
    }

    private var gestureHint: String {
        guard room.isPlaced else { return "Tap to set it down here" }
        return room.holdsSize ? "Drag to move, twist to turn, tap a part to select it" : "Drag to move, twist to turn, pinch to resize, tap a part to select it"
    }

    /// Slide the model's foot over the surface, without a jump to the finger.
    private func drag(_ value: DragGesture.Value, _ camera: RoomCamera) {
        // With two fingers down it is not a drag, even while the size is held.
        guard !isTurning, !isPinching else { return letGo(camera) }
        if grip == nil {
            room.grasp(with: camera)
            guard room.phase == .held, let foot = camera.place(of: room.foot) else { return }
            grip = CGSize(width: foot.x - value.location.x, height: foot.y - value.location.y)
        }
        guard let grip else { return }
        room.slide(to: CGPoint(x: value.location.x + grip.width, y: value.location.y + grip.height), with: camera)
    }

    private func letGo(_ camera: RoomCamera) {
        grip = nil
        room.letGo(with: camera)
    }

    private func tap(_ place: CGPoint, _ camera: RoomCamera) {
        guard room.isPlaced else { return room.setDown(with: camera) }
        guard let ray = camera.ray(at: place) else { return }
        let part = room.part(origin: ray.origin, direction: ray.direction)
        if part != nil { UISelectionFeedbackGenerator().selectionChanged() }
        document.select(part)
    }

    // MARK: - Controls

    /// Clear of the edge, also where the system keeps nothing for itself.
    private var topPadding: CGFloat { top < 30 ? Theme.pad + 8 : 8 }

    private var controls: some View {
        VStack(spacing: Theme.gap) {
            HStack(spacing: Theme.gap) {
                RoundButton("Close", symbol: "xmark") { app.leaveRoom() }
                Spacer()
                sizing
                Spacer()
                RoundButton("Place again", symbol: "viewfinder") { if let camera { room.placeAgain(with: camera) } }
            }
            if let hint, !isTalking {
                Text(hint)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 10)
                    .glassEffect() // NATIVE: glass over the camera picture
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Theme.pad)
        .padding(.top, topPadding)
        .animation(Theme.quick, value: room.phase)
        .animation(Theme.quick, value: room.holdsSize)
        .animation(Theme.quick, value: hint)
    }

    /// The size, which a tap brings back to life size, and the lock that leaves only turning to two fingers.
    private var sizing: some View {
        HStack(spacing: 0) {
            Button { withAnimation(Theme.quick) { room.lifeSize() } } label: {
                Text(room.scale == 1 ? "Life size" : "\(Double(room.scale), format: .percent.precision(.fractionLength(0)))")
                    .font(.subheadline.weight(.medium))
                    .monospacedDigit().contentTransition(.numericText())
                    .lineLimit(1)
                    .padding(.leading, Theme.pad)
                    .frame(height: Theme.target)
                    .contentShape(.rect)
            }
            .accessibilityHint("Return to life size")
            Button { room.holdsSize.toggle() } label: {
                Image(systemName: room.holdsSize ? "lock.fill" : "lock.open")
                    .contentTransition(.symbolEffect(.replace))
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(room.holdsSize ? Theme.onAccent : .primary)
                    .frame(width: 34, height: 34)
                    .background(room.holdsSize ? Theme.accent : Color.clear, in: .circle)
                    .frame(width: Theme.target, height: Theme.target)
                    .contentShape(.rect)
            }
            .accessibilityLabel("Lock size")
            .accessibilityHint("Two fingers then only turn the model")
            .accessibilityAddTraits(room.holdsSize ? .isSelected : [])
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule) // NATIVE: glass over the camera picture
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .sensoryFeedback(.selection, trigger: room.holdsSize)
    }

    private var hint: String? {
        guard let camera else { return nil }
        if let problem = room.problem { return problem }
        if camera.isBlind { return "The camera is not giving a picture. Close this and open it again." }
        switch camera.sense {
        case .lost: return "Point at the place where the model stood, or place it again"
        case .hurried where !room.isPlaced: return "Move more slowly"
        case .blank: return "It is too dark or too plain to see here. Point at something with more detail."
        case .good, .hurried, .starting: break
        }
        if !room.isPlaced { return "Move your phone over a surface, or tap to place it here" }
        if room.isFloating { return "Move your phone over the surface under the model" }
        return document.selectedTitle
    }

    private var refusal: some View {
        ContentUnavailableView {
            Label("Camera is off", systemImage: "camera")
        } description: {
            Text("Allow the camera in Settings to see your model in the room.")
        } actions: {
            if let settings = URL(string: UIApplication.openSettingsURLString) { Link("Open Settings", destination: settings) }
        }
    }
}
