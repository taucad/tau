import Foundation
import Observation
import RevZeroCore
#if os(iOS)
import UIKit
#endif

/// The still pictures of projects and examples in memory, as large as a tile, so that a page of them is there at once.
///
/// Those that come into sight together are read side by side and shown in one go, never one after another. The rest of
/// the page follows meanwhile, so that a scroll finds them ready.
@Observable
final class Stills {
    /// A picture to read. `version` rises when it is written again.
    nonisolated struct Want: Equatable, Sendable {
        let piece: Piece.ID
        let file: URL
        var version = 0
    }

    struct Still {
        /// `nil` where there is none.
        let image: UIImage?
        fileprivate let version: Int
    }

    private var stills: [Piece.ID: Still] = [:]
    /// The one read last comes last.
    @ObservationIgnored private var order: [Piece.ID] = []
    @ObservationIgnored private var inSight: Set<Piece.ID> = []
    @ObservationIgnored private var wanted: [Want] = []
    @ObservationIgnored private var ahead: [Want] = []
    @ObservationIgnored private var reading: Task<Void, Never>?
    /// How many are kept: an eighth of what the graphics may take, at a mebibyte each.
    @ObservationIgnored private let most = max(Int(memoryPlan(available: UInt64(max(0, EngineHost.available))).gpuBytes) / 8 / (Stills.size * Stills.size * 4), 24)

    /// Pixels along a side.
    nonisolated static let size = 512

    /// `nil` until it has been read. After a change the one before stays until the new one is there.
    subscript(piece: Piece.ID) -> Still? { stills[piece] }

    /// A tile has come into sight.
    func show(_ want: Want) {
        inSight.insert(want.piece)
        guard isNew(want) else { return }
        wanted.append(want)
        read()
    }

    func leave(_ piece: Piece.ID) { inSight.remove(piece) }

    /// What a page holds, in its order.
    func expect(_ wants: [Want]) {
        ahead = wants
        read()
    }

    /// Before a page is shown for the first time.
    func load(_ wants: [Want]) async { keep(await Self.images(of: wants), of: wants) }

    /// The system needs memory for something else.
    func release() {
        ahead = []
        trim(to: 0)
    }

    private func isNew(_ want: Want) -> Bool { stills[want.piece]?.version != want.version }

    private func read() {
        guard reading == nil else { return }
        // It starts once everything that appears now has asked.
        reading = Task { [weak self] in
            while let wants = self?.next() {
                let images = await Self.images(of: wants)
                self?.keep(images, of: wants)
            }
            self?.reading = nil
        }
    }

    private func next() -> [Want]? {
        defer { wanted = [] }
        if !wanted.isEmpty { return wanted }
        ahead.removeAll { !isNew($0) }
        let next = Array(ahead.prefix(min(8, max(most - stills.count, 0))))
        return next.isEmpty ? nil : next
    }

    private func keep(_ images: [UIImage?], of wants: [Want]) {
        var stills = self.stills
        for (want, image) in zip(wants, images) {
            stills[want.piece] = Still(image: image, version: want.version)
            order.removeAll { $0 == want.piece }
            order.append(want.piece)
        }
        // Once for all of them.
        self.stills = stills
        trim(to: most)
    }

    private func trim(to count: Int) {
        for piece in order where stills.count > count && !inSight.contains(piece) { stills[piece] = nil }
        order.removeAll { stills[$0] == nil }
    }

    @concurrent private nonisolated static func images(of wants: [Want]) async -> [UIImage?] {
        await withTaskGroup(of: (Int, UIImage?).self) { group in
            for (place, want) in wants.enumerated() { group.addTask { (place, await image(in: want.file)) } }
            var images = [UIImage?](repeating: nil, count: wants.count)
            for await (place, image) in group { images[place] = image }
            return images
        }
    }

    /// Unpacked at the size of a tile: a grid of full pictures is how a project list runs out of memory.
    @concurrent nonisolated static func image(in file: URL) async -> UIImage? {
        await UIImage(contentsOfFile: file.path(percentEncoded: false))?.byPreparingThumbnail(ofSize: CGSize(width: size, height: size))
    }
}
