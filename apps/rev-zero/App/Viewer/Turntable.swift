import RevZeroCore
import SwiftUI

/// A model from every side, as small pictures drawn once and played in the project list. The parts of an
/// assembly turn the same way in their panel.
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

/// Pictures of a thing from every side, played one after another. They rest after a minute, and stand still with Reduce
/// Motion, in Low Power Mode and out of sight.
struct Turning<Subject: Equatable, Content: View>: View {
    /// What is shown. Another one starts the turning again.
    let subject: Subject
    /// Its sides, or one picture where there are none.
    let pictures: @MainActor () async -> (sides: [Data], still: UIImage?)
    /// Shows a picture, and is told which side it is, counted from the one the viewer begins with.
    @ViewBuilder let content: (UIImage?, Int) -> Content
    @State private var image: UIImage?
    @State private var side = 0
    @State private var isSaving = ProcessInfo.processInfo.isLowPowerModeEnabled
    @Environment(\.accessibilityReduceMotion) private var isCalm
    @Environment(\.scenePhase) private var phase

    private struct Play: Equatable {
        var subject: Subject
        var turns: Bool
    }

    private var turns: Bool { !isCalm && !isSaving && phase == .active }

    var body: some View {
        content(image, side)
            .frame(width: Theme.picture, height: Theme.picture)
            .accessibilityHidden(true)
            .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in
                isSaving = ProcessInfo.processInfo.isLowPowerModeEnabled
            }
            .task(id: Play(subject: subject, turns: turns)) { await play() }
    }

    private func play() async {
        let (sides, still) = await pictures()
        guard !Task.isCancelled else { return }
        guard !sides.isEmpty else {
            (image, side) = (still, 0)
            return
        }
        guard turns else {
            // The side it stopped at stays, drawn as the thing is now.
            let rest = isCalm ? 0 : side % sides.count
            if let next = await Turntable.unpack(sides[rest]), !Task.isCancelled { (image, side) = (next, rest) }
            return
        }
        let end = Date.timeIntervalSinceReferenceDate + Turntable.patience
        while !Task.isCancelled, Date.timeIntervalSinceReferenceDate < end {
            let step = Turntable.step(at: Date.timeIntervalSinceReferenceDate)
            if let next = await Turntable.unpack(sides[step % sides.count]), !Task.isCancelled { (image, side) = (next, step % sides.count) }
            let wait = Double(step + 1) / Turntable.picturesPerSecond - Date.timeIntervalSinceReferenceDate
            do { try await Task.sleep(for: .seconds(max(wait, 0.01))) } catch { return }
        }
    }
}

/// A project's model in the project list.
struct TurningPicture: View {
    let project: UUID
    let store: ProjectStore
    /// Rises when the pictures are written.
    let version: Int
    /// Its still picture, for a project that is not on this device yet.
    let away: Stills.Want?
    /// The open project. Going to another starts the rows again.
    let open: UUID?

    private struct Subject: Equatable {
        var project: UUID
        var version: Int
        var away: Stills.Want?
        var open: UUID?
    }

    var body: some View {
        Turning(subject: Subject(project: project, version: version, away: away, open: open)) {
            let sides = await Turntable.read(store.turntable(of: project))
            return (sides, sides.isEmpty ? await Turntable.still(away?.file ?? store.thumbnail(of: project)) : nil)
        } content: { image, side in
            ZStack {
                if let image {
                    Image(uiImage: image).resizable().scaledToFit()
                } else {
                    Image(systemName: "cube").placeholder(in: Theme.picture)
                }
            }
            .frame(width: Theme.picture, height: Theme.picture)
            .modifier(PickedUp(piece: .project(project), place: .list, image: image, step: side))
        }
    }
}

/// One part of the open assembly, by itself.
///
/// Its pictures are drawn when its row comes into sight and go with the row, so they need no cache. A change to the model
/// draws only the parts that look different after it.
struct TurningPart: View {
    let name: String
    /// The pieces it is drawn in.
    let pieces: [Instance]
    let scene: ModelScene
    /// The parts the person tapped. Another one starts the rows again.
    let selected: Set<String>
    @Environment(AppModel.self) private var app
    @State private var sides: [Data] = []
    /// Rises when they are drawn.
    @State private var version = 0
    /// What they show.
    @State private var drawn: Look?
    @Environment(\.accessibilityReduceMotion) private var isCalm
    @Environment(\.scenePhase) private var phase

    private struct Look: Equatable {
        var pieces: [Instance]
        /// Only the first side, which is all that Reduce Motion shows.
        var isStill: Bool
    }

    private struct Drawing: Equatable {
        var look: Look
        var isActive: Bool
    }

    private struct Subject: Equatable {
        var version: Int
        var selected: Set<String>
    }

    var body: some View {
        Turning(subject: Subject(version: version, selected: selected)) {
            (sides, nil)
        } content: { image, _ in
            ZStack {
                if let image { Image(uiImage: image).resizable().scaledToFit() }
            }
        }
        .task(id: Drawing(look: Look(pieces: pieces, isStill: isCalm), isActive: phase == .active)) { await draw() }
    }

    private func draw() async {
        let look = Look(pieces: pieces, isStill: isCalm)
        // The system takes the GPU away from an app that has left the screen.
        guard phase == .active, drawn != look, let renderer = app.renderer else { return }
        // A value under a finger changes the part many times a second. What it looked like before turns on meanwhile.
        if !sides.isEmpty {
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
        }
        let all = await renderer.turntable(of: scene, part: name, sides: isCalm ? 1 : Turntable.count) { first in
            if sides.isEmpty { show([first]) }
        }
        guard let all, !Task.isCancelled else { return }
        drawn = look
        show(all)
    }

    private func show(_ pictures: [Data]) {
        sides = pictures
        version += 1
    }
}
