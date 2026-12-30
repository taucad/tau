import SwiftUI

/// The model's stay in the room, from the moment the camera is asked for until the viewer has it back.
///
/// The room is not another screen. It lies behind the viewer, which fades once the camera gives a picture and the model
/// in the room looks exactly as the viewer shows it. The bar, the buttons and the panels stay where they are.
@Observable
final class RoomVisit {
    let room = Room()
    private(set) var camera: RoomCamera?
    /// There is no picture of the room, and none to wait for.
    var isBlind: Bool { hasFailed || camera?.isBlind == true }
    private var hasFailed = false
    /// The room is what is seen, and what takes the touches.
    private(set) var isOpen = false
    /// The viewer has to be drawn: always, but for the time that the room covers it.
    private(set) var needsViewer = true
    @ObservationIgnored private let viewpoint: Viewpoint
    @ObservationIgnored private let isStill: Bool
    @ObservationIgnored private let measurements: Measurements
    /// Pictures drawn since the model took the viewer's place. The first may still lack its meshes.
    @ObservationIgnored private var drawn = 0
    @ObservationIgnored private var resting: Task<Void, Never>?

    /// `isStill` is for people who asked for less motion: the pictures fade, and the model does not travel.
    init(viewpoint: Viewpoint, isStill: Bool, measurements: Measurements) {
        self.viewpoint = viewpoint
        self.isStill = isStill
        self.measurements = measurements
        #if DEBUG
        Self.newest = self
        #endif
    }

    #if DEBUG
    /// The newest visit, for the demos.
    static weak var newest: RoomVisit?
    #endif

    func start() {
        guard camera == nil else { return }
        come()
        let camera = RoomCamera.make(showing: room.anchor) { [weak self] camera, time in self?.update(camera, time) }
        guard let camera else {
            hasFailed = true
            return
        }
        camera.moment = { [weak room = self.room] in room?.moment ?? RoomMoment() }
        camera.onReport = { [weak self] in
            // Before that the viewer is what is seen, and it counts its own.
            guard let self, isOpen else { return }
            measurements.counted($0)
        }
        self.camera = camera
    }

    func show(_ scene: ModelScene?, selection: Range<UInt32>?, parts: Set<String>) {
        let began = ContinuousClock.now
        room.show(scene, selection: selection, parts: parts)
        if isOpen { measurements.counted(.changed(milliseconds: (ContinuousClock.now - began) / .milliseconds(1))) }
    }

    private func come() {
        drawn = 0
        if !isStill { room.enter { [viewpoint] in viewpoint.camera } }
    }

    private func update(_ camera: RoomCamera, _ time: TimeInterval) {
        guard camera.isSeeing, let sight = camera.sight else { return }
        // Nothing moves on before the viewer begins to fade.
        room.update(with: camera, after: isOpen ? time : 0)
        guard !isOpen, !isLeaving else { return }
        drawn += 1
        // Seen from as near as the phone will show it. ARKit's focus changes the angle a hair, which is not worth a move.
        if !isStill, drawn == 1 { viewpoint.widen(to: sight.rise) }
        // About a second at most, whatever the viewer is busy with.
        if drawn > 3, viewpoint.isSettled || drawn > 60 { open() }
    }

    private func open() {
        withAnimation(.easeInOut(duration: Double(Room.fade))) { isOpen = true }
        #if DEBUG
        // For the photograph of both pictures at once.
        if Demo.view == "room-entering" { return }
        #endif
        resting = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(Double(Room.fade) + 0.2)) } catch { return }
            self?.needsViewer = false
        }
    }

    // MARK: - Leaving

    @ObservationIgnored private var isLeaving = false

    /// The model goes back to where the viewer has it, and the viewer's picture comes up over it.
    func leave(onEnd: @escaping () -> Void) {
        resting?.cancel()
        needsViewer = true
        isLeaving = true
        let onEnd = { [viewpoint] in
            viewpoint.widen(to: nil)
            onEnd()
        }
        guard isOpen else { return onEnd() }
        let fade = { [weak self] in
            guard let self, isLeaving else { return }
            withAnimation(.easeInOut(duration: Double(Room.fade))) { self.isOpen = false }
            resting = Task {
                do { try await Task.sleep(for: .seconds(Double(Room.fade) + 0.05)) } catch { return }
                onEnd()
            }
        }
        // A camera that has lost its place, or gives no picture, cannot take the model along.
        guard !isStill, let camera, camera.isSeeing, camera.sense != .lost else { return fade() }
        room.leave(to: { [viewpoint] in viewpoint.camera }, onEnd: fade)
    }

    /// Asked for again on the way out.
    func comeBack() {
        guard isLeaving else { return }
        resting?.cancel()
        isLeaving = false
        if let camera { room.placeAgain(with: camera) }
        come()
        if isOpen { open() }
    }
}
