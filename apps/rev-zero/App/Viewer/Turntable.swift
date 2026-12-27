import SwiftUI

/// A model from every side, as small pictures drawn once and played in the project list.
///
/// A model of its own in every row would keep the engine, meshes and GPU of every project busy. These pictures are drawn
/// when a model has been left alone, and playing them only unpacks one small picture for each row in sight at a time.
nonisolated enum Turntable {
    static let count = 96
    /// Pixels along a side, which is `Theme.picture` on the sharpest screen.
    static let size = 144
    static let picturesPerSecond = 12.0
    /// Seconds until a row nobody has asked for anything rests. An iPad can show the list all day.
    static let patience = 60.0

    static func pack(_ pictures: [Data]) throws -> Data {
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        return try encoder.encode(pictures)
    }

    /// Kept packed: unpacked, one turn would take eight megabytes.
    @concurrent static func read(_ file: URL) async -> [Data] {
        (try? PropertyListDecoder().decode([Data].self, from: Data(contentsOf: file))) ?? []
    }

    @concurrent static func unpack(_ picture: Data) async -> UIImage? {
        await UIImage(data: picture)?.byPreparingForDisplay()
    }

    @concurrent static func still(_ file: URL) async -> UIImage? {
        await UIImage(contentsOfFile: file.path(percentEncoded: false))?.byPreparingThumbnail(ofSize: CGSize(width: size, height: size))
    }

    /// Every row counts from the same moment, so all of them turn together and change the screen once.
    static func step(at time: TimeInterval) -> Int { Int(time * picturesPerSecond) }
}

/// A project's model, turning slowly. It rests after a minute, and stands still with Reduce Motion, in Low Power
/// Mode and out of sight.
struct TurningPicture: View {
    let project: UUID
    let store: ProjectStore
    /// Rises when the pictures are written.
    let version: Int
    /// The open project. Going to another starts the rows again.
    let open: UUID?
    @State private var image: UIImage?
    /// The side that it shows, counted from the one the viewer begins with.
    @State private var side = 0
    @State private var isSaving = ProcessInfo.processInfo.isLowPowerModeEnabled
    @Environment(\.accessibilityReduceMotion) private var isCalm
    @Environment(\.scenePhase) private var phase

    private struct Play: Equatable {
        var project: UUID
        var version: Int
        var open: UUID?
        var turns: Bool
    }

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                Image(systemName: "cube").font(.title3).foregroundStyle(.tertiary)
            }
        }
        .frame(width: Theme.picture, height: Theme.picture)
        .accessibilityHidden(true)
        .modifier(PickedUp(piece: .project(project), place: .list, image: image, step: side))
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in
            isSaving = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
        .task(id: Play(project: project, version: version, open: open, turns: !isCalm && !isSaving && phase == .active)) { await play() }
    }

    private func play() async {
        let pictures = await Turntable.read(store.turntable(of: project))
        guard let first = pictures.first else {
            (image, side) = (await Turntable.still(store.thumbnail(of: project)), 0)
            return
        }
        guard !isCalm, !isSaving, phase == .active else {
            // The side it stopped at stays, unless there is none yet.
            if image == nil || isCalm { (image, side) = (await Turntable.unpack(first), 0) }
            return
        }
        let end = Date.timeIntervalSinceReferenceDate + Turntable.patience
        while !Task.isCancelled, Date.timeIntervalSinceReferenceDate < end {
            let step = Turntable.step(at: Date.timeIntervalSinceReferenceDate)
            if let next = await Turntable.unpack(pictures[step % pictures.count]), !Task.isCancelled { (image, side) = (next, step % pictures.count) }
            let wait = Double(step + 1) / Turntable.picturesPerSecond - Date.timeIntervalSinceReferenceDate
            do { try await Task.sleep(for: .seconds(max(wait, 0.01))) } catch { return }
        }
    }
}
