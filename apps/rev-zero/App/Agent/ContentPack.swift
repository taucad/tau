import Foundation
import Observation
import os

/// What can change without a new build: how the assistant is instructed, which model it uses and the starters.
///
/// It is data only. Apple allows no downloaded code, and the app never runs any.
nonisolated struct ContentPack: Codable, Hashable, Sendable {
    /// The shape of this file. An app ignores a pack whose schema it does not know.
    static let schema = 1

    struct Starter: Codable, Hashable, Identifiable, Sendable {
        var title: String
        var symbol: String
        var prompt: String
        var id: String { title }
    }

    /// Some models that cannot answer for now, and why, for the list to say.
    struct Pause: Codable, Hashable, Sendable {
        /// How their names begin.
        var models: String
        /// When they are back. The app stops saying it by itself.
        var until: Date
        var reason: String
    }

    /// A model Auto may pick. Their order is the order of preference.
    struct Route: Codable, Hashable, Sendable {
        /// The heaviest work it is for: `quick`, `standard` or `demanding`. An app leaves out a word it does not know.
        var suits: String
        var model: String
        /// How long it may think, when that is not the pack's `effort`.
        var effort: String?
    }

    var schema: Int
    /// Higher wins. Raise it with every change.
    var version: Int
    var model: String
    /// The model to use on Tau's staging service instead, while staging cannot answer with `model`.
    var stagingModel: String?
    /// Models that cannot answer on staging for a while.
    var stagingPauses: [Pause]?
    /// What Auto picks from. Without it every request goes to `currentModel`.
    var routes: [Route]?
    var effort: String
    var maximumTokens: Int
    var instructions: [String]
    /// How the voice of a spoken conversation behaves. Without it there is none.
    var conversation: [String]?
    /// How to use one tool well, by the tool's name. An app leaves out what is about a tool it does not have, so new
    /// tools can be explained here without misleading an older app.
    var guides: [String: String]?
    var starters: [Starter]

    /// The model to ask the service this app uses for.
    var currentModel: String { TauService.current == .staging ? stagingModel ?? model : model }

    func pause(of model: String) -> Pause? {
        guard TauService.current == .staging else { return nil }
        return stagingPauses?.first { model.hasPrefix($0.models) && $0.until > .now }
    }
}

/// Picks the newest valid pack: the bundled one, the last good download, or a fresh one.
@Observable
final class ContentLibrary {
    private(set) var pack: ContentPack
    @ObservationIgnored private var checkedAt: Date?
    @ObservationIgnored private let saved: URL = .applicationSupportDirectory.appending(path: "pack.json")
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "content")

    init() {
        let bundled = Bundle.main.url(forResource: "pack", withExtension: "json").flatMap { try? Self.read(Data(contentsOf: $0)) }
        let downloaded = try? Self.read(Data(contentsOf: saved))
        pack = [bundled, downloaded].compactMap(\.self).max { $0.version < $1.version }
            // Only a damaged install gets here; the assistant then says it has no instructions.
            ?? ContentPack(schema: 1, version: 0, model: "", effort: "medium", maximumTokens: 16_000, instructions: [], starters: [])
    }

    /// Look for a newer pack, at most once an hour. A failure keeps the current one.
    func refresh() async {
        if let checkedAt, checkedAt.timeIntervalSinceNow > -3_600 { return }
        checkedAt = .now
        do {
            let (data, response) = try await URLSession.shared.data(from: Configuration.contentPack)
            guard (response as? HTTPURLResponse)?.statusCode == 200, data.count < 256 << 10 else { return }
            guard let fresh = try Self.read(data), fresh.version > pack.version else { return }
            try FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
            try data.write(to: saved, options: .atomic)
            pack = fresh
            log.info("Content pack \(fresh.version, privacy: .public) is in use")
        } catch {
            log.notice("Content pack not refreshed: \(error, privacy: .public)")
        }
    }

    private static func read(_ data: Data) throws -> ContentPack? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let pack = try decoder.decode(ContentPack.self, from: data)
        return pack.schema == ContentPack.schema && !pack.model.isEmpty && !pack.instructions.isEmpty ? pack : nil
    }
}
