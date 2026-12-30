import RealityKit
import RevZeroCore
import SwiftUI

/// The camera's picture with the model in it, and the hands on the model.
struct RoomLayer: View {
    let visit: RoomVisit
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    /// Points covered by the bar or a panel's sheet.
    var bottomInset: CGFloat = 0
    /// From the finger to the model's foot on the picture, while it is dragged.
    @State private var grip: CGSize?
    /// The finger holds a part of a trial.
    @State private var isPulling = false
    // The system can end a gesture without saying so. These fall back by themselves.
    @GestureState private var isDragging = false
    @GestureState private var isTurning = false
    @GestureState private var isPinching = false
    private var room: Room { visit.room }

    var body: some View {
        ZStack {
            Color.black
            if let camera = visit.camera {
                picture(camera).onChange(of: bottomInset, initial: true) { camera.bottomInset = bottomInset }
                    .onChange(of: brightness, initial: true) { camera.brighten(by: brightness) }
            }
        }
        .ignoresSafeArea()
        .onChange(of: document.id, initial: true) { room.trial.desk = document.trial }
        .onChange(of: document.scene?.id, initial: true) { show() }
        .onChange(of: document.selection) { show() }
        .onChange(of: document.parts) { show() }
        .onChange(of: document.isolated) { show() }
        .sensoryFeedback(.impact, trigger: room.phase) { $1 == .standing && $0 != .held }
        .sensoryFeedback(.impact(weight: .light), trigger: isPulling) { $1 }
        .sensoryFeedback(.selection, trigger: room.percent == 100) { $1 && !room.holdsSize }
    }

    /// Without the flag nobody could take it back.
    private var brightness: Double { app.flags.contains(.debugging) ? app.roomBrightness : 0 }

    private func show() { visit.show(document.shown, selection: document.marked.selection, parts: document.marked.parts) }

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
            // Over a camera's picture all controls are dark.
            TrialForce(desk: document.trial).environment(\.colorScheme, .dark).allowsHitTesting(false)
        }
        .ignoresSafeArea()
    }

    private var gestureHint: String {
        guard room.isPlaced else { return "Tap to set it down here" }
        return room.holdsSize ? "Drag to move, twist to turn, tap a part to select it" : "Drag to move, twist to turn, pinch to resize, tap a part to select it"
    }

    /// Pull at a part of a trial, or slide the model's foot over the surface, without a jump to the finger.
    private func drag(_ value: DragGesture.Value, _ camera: RoomCamera) {
        // With two fingers down it is not a drag, even while the size is held.
        guard !isTurning, !isPinching else { return letGo(camera) }
        if grip == nil, !isPulling { isPulling = room.take(at: value.startLocation, with: camera) }
        if isPulling { return room.trial.pull(to: value.location) }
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
        isPulling = false
        room.trial.letGo()
        room.letGo(with: camera)
    }

    private func tap(_ place: CGPoint, _ camera: RoomCamera) {
        guard room.isPlaced else { return room.setDown(with: camera) }
        guard let ray = camera.ray(at: place) else { return }
        let part = room.part(origin: ray.origin, direction: ray.direction)
        if part != nil { UISelectionFeedbackGenerator().selectionChanged() }
        document.select(part)
    }
}
