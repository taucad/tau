import RevZeroCore
import SwiftUI
import simd

/// One picture of a result with everything needed to read it: what was asked, the colours, their scale and the worst spot.
struct CheckPicture: Identifiable, Equatable {
    let id: Int
    /// A JPEG.
    let file: URL
    /// Only the model, small, for the row, where the scale could not be read.
    let preview: UIImage
    let title: String
    /// In a sentence, for who cannot see it and for a report.
    let caption: String
}

/// Draws the pictures of a result, one after another, so that the screen keeps its pace.
enum CheckPictures {
    private static let side = 1_080
    /// The picture is laid out in points and drawn at twice that.
    fileprivate static let width: CGFloat = 540

    /// `next` gets each as soon as it is there.
    static func make(of outcome: CheckOutcome, on scene: ModelScene, renderer: Renderer, next: (CheckPicture) -> Void) async throws {
        let folder = URL.temporaryDirectory.appending(path: "Checks/\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let row = checkPictures(fields: seen(outcome))
        var missing: Missing?
        for (place, wanted) in row.enumerated() {
            let file = folder.appending(path: "\(place + 1).jpg")
            do {
                next(try await patiently(place) { try await picture(place, wanted, of: outcome, on: scene, renderer: renderer, file: file) })
            } catch let reason as Missing { missing = reason }
        }
        // The others are there, and nobody is left to think that they are all.
        if let missing { throw missing }
    }

    /// For the assistant that asked, and for the person who follows it: `see` gets each picture as soon as it is there. The first
    /// is the one of the field `first`, which this gives back for the assistant itself. `nil` when that could not be drawn.
    static func along(_ outcome: CheckOutcome, first: Int, on scene: ModelScene, renderer: Renderer, see: @MainActor (TakenPicture) async -> Void) async throws -> TakenPicture? {
        var shown: TakenPicture?
        for (place, wanted) in stepPictures(fields: seen(outcome), first: UInt32(clamping: first)).enumerated() {
            do {
                let taken = try await patiently(place) {
                    let (whole, _, shot) = try await laid(wanted, of: outcome, on: scene, renderer: renderer, scale: 1.5)
                    guard let data = await jpeg(whole) else { throw Missing.file }
                    let field = outcome.fields[Int(wanted.field)], finding = outcome.findings.first { $0.name == field.name }
                    return TakenPicture(data: data, title: title(field, finding, shot), words: caption(of: outcome, field, finding, shot))
                }
                try Task.checkCancellation()
                if Int(wanted.field) == first, place == 0 { shown = taken }
                await see(taken)
            } catch is Missing { continue }
        }
        return shown
    }

    /// What each field can be seen on.
    private static func seen(_ outcome: CheckOutcome) -> [CheckSeenOn] {
        outcome.fields.map { field in CheckSeenOn(surface: field.parts.contains { !$0.onSurface.isEmpty }, inside: field.inside != nil) }
    }

    /// The graphics processor gives up now and then, such as when the app has just come back.
    private static func patiently<Drawn>(_ place: Int, _ draw: @MainActor () async throws -> Drawn) async throws -> Drawn {
        for attempt in 1... {
            try Task.checkCancellation()
            do { return try await draw() } catch let reason as Missing {
                #if DEBUG
                print("check: picture \(place + 1) failed at \(reason), attempt \(attempt)") // lint: allow read by CI
                #endif
                if attempt == 3 { throw reason }
                try await Task.sleep(for: .milliseconds(200))
            }
        }
        throw Missing.drawing
    }

    private enum Missing: Error { case colours, drawing, layout, file }

    /// The model in its colours, and the same with the scale and the worst spot around it.
    private static func laid(_ wanted: CheckPictureOf, of outcome: CheckOutcome, on scene: ModelScene, renderer: Renderer, scale: CGFloat) async throws -> (whole: UIImage, model: CGImage, shot: Shot) {
        let field = outcome.fields[Int(wanted.field)], finding = outcome.findings.first { $0.name == field.name }
        guard let paint = await FieldPaint.make(field, of: outcome.meshes, finding: finding, on: scene, device: renderer.device) else { throw Missing.colours }
        let shot = Shot(paint, isCut: wanted.isCut, on: scene)
        guard let image = await renderer.picture(of: scene, in: paint, bending: shot.bending, camera: shot.camera, cut: shot.cut, size: side) else { throw Missing.drawing }
        let drawn = ImageRenderer(content: CheckPictureView(outcome: outcome, finding: finding, paint: paint, shot: shot, image: image))
        drawn.scale = scale
        guard let whole = drawn.uiImage else { throw Missing.layout }
        return (whole, image, shot)
    }

    private static func picture(_ place: Int, _ wanted: CheckPictureOf, of outcome: CheckOutcome, on scene: ModelScene, renderer: Renderer, file: URL) async throws -> CheckPicture {
        let field = outcome.fields[Int(wanted.field)], finding = outcome.findings.first { $0.name == field.name }
        let (whole, image, shot) = try await laid(wanted, of: outcome, on: scene, renderer: renderer, scale: 2)
        guard let preview = await UIImage(cgImage: image).byPreparingThumbnail(ofSize: CGSize(width: 480, height: 480)) else { throw Missing.layout }
        guard let data = await jpeg(whole) else { throw Missing.file }
        try data.write(to: file)
        try Task.checkCancellation()
        return CheckPicture(
            id: place, file: file, preview: preview, title: shot.cut == nil ? field.name : "\(field.name), cut open", caption: caption(of: outcome, field, finding, shot)
        )
    }

    @concurrent private nonisolated static func jpeg(_ picture: UIImage) async -> Data? { picture.jpegData(compressionQuality: 0.9) }

    /// Those of earlier results.
    static func forget() { try? FileManager.default.removeItem(at: URL.temporaryDirectory.appending(path: "Checks", directoryHint: .isDirectory)) }

    /// Under a small picture, where its scale cannot be read.
    private static func title(_ field: CheckField, _ finding: CheckFinding?, _ shot: Shot) -> String {
        if shot.cut != nil { return "\(field.name), cut open" }
        return finding.map { "\(field.name), at most \($0.amount)" } ?? field.name
    }

    private static func caption(of outcome: CheckOutcome, _ field: CheckField, _ finding: CheckFinding?, _ shot: Shot) -> String {
        var words = "\(field.name) with \(outcome.name)"
        if shot.cut != nil { words += ", in a cut" }
        if let finding { words += ". The most is \(finding.amount)" }
        if shot.bending > 1 { words += ". Bending is drawn \(Int(shot.bending)) times larger" }
        return words + "."
    }

    /// From where a picture is taken, so that the worst spot is in sight.
    struct Shot {
        var camera: Camera
        var bending: Float
        var cut: SIMD4<Float>?
        /// Where the worst spot is, as shares of the picture's sides. None when nothing shows it.
        var spot: CGPoint?

        @MainActor init(_ paint: FieldPaint, isCut: Bool, on scene: ModelScene) {
            bending = isCut || !paint.bends ? 0 : Float(paint.enlarged)
            var low = scene.build.bounds.flatMap { SIMD3<Float>($0.min) } ?? .zero, high = scene.build.bounds.flatMap { SIMD3<Float>($0.max) } ?? .zero
            if !paint.hasSurface, let corners = paint.field.inside?.corners { for corner in corners { (low, high) = (simd_min(low, corner), simd_max(high, corner)) } }
            let point = paint.worst?.place(enlarged: bending)
            func camera(_ yaw: Float, _ pitch: Float) -> Camera {
                var camera = Camera()
                (camera.yaw, camera.pitch) = (yaw, pitch)
                return camera.framing(low: low, high: high, aspect: 1)
            }
            if isCut {
                // What flows past is seen best from above.
                let side: ViewDirection = paint.hasSurface ? .insideFromFront : .insideFromTop
                let normal = side.cut ?? [0, -1, 0]
                // Through the worst spot, and a hair behind it, so that its value is on the face.
                let ends = (dot(low, normal), dot(high, normal)), room = abs(ends.1 - ends.0) * 0.02
                let through = min(max(dot(point ?? (low + high) / 2, normal), min(ends.0, ends.1) + room), max(ends.0, ends.1) - room)
                cut = SIMD4(normal, through)
                self.camera = camera(side.angles.yaw - (side == .insideFromTop ? 0 : 0.35), side == .insideFromTop ? 1.2 : 0.3)
                if let point, abs(dot(point, normal) - through) <= room { spot = self.camera.share(of: point) }
                return
            }
            let corner = ViewDirection.corner.angles
            // The usual corner first, then the others, from above and from below.
            let sides = [corner.pitch, -corner.pitch].flatMap { pitch in (0..<4).map { (corner.yaw + Float($0) * .pi / 2, pitch) } }
            let cameras = sides.map { camera($0.0, $0.1) }
            guard let point else {
                self.camera = cameras[0]
                return
            }
            let size = simd_distance(low, high), bending = bending
            let open = cameras.first { !paint.hides(point, from: $0.position, on: scene, enlarged: bending, cut: nil, size: size) }
            self.camera = open ?? cameras[0]
            spot = open?.share(of: point)
        }
    }
}

private extension Camera {
    /// Where a point is in a square picture, from the top left.
    func share(of point: SIMD3<Float>) -> CGPoint? {
        let seen = viewProjection(aspect: 1) * SIMD4(point, 1)
        guard seen.w > 0 else { return nil }
        return CGPoint(x: CGFloat(seen.x / seen.w + 1) / 2, y: CGFloat(1 - seen.y / seen.w) / 2)
    }
}

/// Always light, because it is shared and printed.
private struct CheckPictureView: View {
    let outcome: CheckOutcome
    let finding: CheckFinding?
    let paint: FieldPaint
    let shot: CheckPictures.Shot
    let image: CGImage

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image(decorative: image, scale: 2)
                .resizable()
                .frame(width: CheckPictures.width, height: CheckPictures.width)
                .overlay {
                    if let spot = shot.spot, let finding {
                        CheckSpot(words: "Most: \(finding.amount)", place: CGPoint(x: spot.x * CheckPictures.width, y: spot.y * CheckPictures.width))
                    }
                }
            VStack(alignment: .leading, spacing: 8) {
                Text("\(paint.field.name), \(paint.field.unit)").styled(.name)
                CheckBands(paint: paint)
                Text(note).styled(.detail).fixedSize(horizontal: false, vertical: true)
            }
            .padding(20)
        }
        .surface(.rows)
        .frame(width: CheckPictures.width)
        .background(Theme.canvas)
        .environment(\.colorScheme, .light)
        .environment(\.dynamicTypeSize, .large)
    }

    private var note: String {
        var notes = [outcome.name]
        if shot.cut != nil { notes.append("Cut open") }
        if shot.bending > 1 { notes.append("Bending drawn \(Int(shot.bending))×") }
        notes.append("An estimate")
        return notes.joined(separator: " · ")
    }
}

/// The pictures in a row over the numbers. A tap opens them as large as the screen, one a swipe away from the next.
struct CheckPicturesRow: View {
    private static let side: CGFloat = 180
    let desk: CheckDesk
    @Environment(AppModel.self) private var app

    var body: some View {
        ScrollView(.horizontal) { // NATIVE
            HStack(alignment: .top, spacing: Theme.gap) {
                ForEach(desk.pictures) { picture in
                    Button { Task { await app.show(desk.pictures.map(\.file), from: picture.file) } } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            Image(uiImage: picture.preview)
                                .resizable()
                                .frame(width: Self.side, height: Self.side)
                                .clipShape(.rect(cornerRadius: Theme.pictureRadius))
                                .opens(picture.file.deletingPathExtension().lastPathComponent, as: picture.preview, cornerRadius: Theme.pictureRadius)
                                .overlay { RoundedRectangle(cornerRadius: Theme.pictureRadius).strokeBorder(Theme.line) }
                            // Clear of the round corner that the list cuts off the row.
                            Text(picture.title).styled(.detail).padding(.horizontal, 8).padding(.bottom, 12).frame(width: Self.side, alignment: .leading)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(picture.caption)
                    .accessibilityHint("Opens the pictures")
                }
                if desk.isPicturing { ProgressView().frame(width: Self.side, height: Self.side) }
            }
        }
        .scrollIndicators(.hidden)
        .task { await desk.takePictures(with: app.renderer) }
    }
}
