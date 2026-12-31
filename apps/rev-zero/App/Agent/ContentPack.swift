import Foundation
import Observation
import RevZeroCore
import os

/// What can change without a new build: how the assistant is instructed, which model it uses and the starters.
///
/// It is data only. Apple allows no downloaded code, and the app never runs any.
nonisolated struct ContentPack: Codable, Hashable, Sendable {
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

    /// How to talk to models that cannot take what every other model gets. What is left out is as it is for those.
    struct Profile: Codable, Hashable, Sendable {
        struct Example: Codable, Hashable, Sendable {
            var ask: String
            /// The JSON object that answers it, as text, because the order of its fields matters.
            var step: String
        }

        /// How their ids begin. The longest that fits a model is its profile.
        var `for`: String
        /// The line under the model's name.
        var description: String?
        /// In place of the pack's instructions and guides.
        var instructions: [String]?
        /// The names of the tools offered.
        var tools: [String]?
        /// Whether a tool that cannot work on what is open is left out.
        var narrow: Bool?
        /// How much of the open model is sent: `source`, `features` or `values`.
        var screen: String?
        /// `everything` of the request so far, or only its newest `step`.
        var keeps: String?
        /// Whether earlier requests are sent, when there is room.
        var history: Bool?
        var pictures: Bool?
        /// The longest reply, in tokens.
        var reply: Int?
        /// Whether Apple's model also reads the schema in words, which takes room.
        var schemaInPrompt: Bool?
        var temperature: Double?
        var examples: [Example]?
    }

    /// What an agent of one role begins with, where several share the work.
    struct Role: Codable, Hashable, Sendable {
        /// Which of the pack's `instructions` it reads, by their place.
        var blocks: [Int]
        /// What only this role reads, after those.
        var words: [String]
        var effort: String?
    }

    /// What a design goal asks for.
    struct Design: Codable, Hashable, Sendable {
        /// What everyone reads who works on the model or leads those who do.
        var aim: String
        /// What only those read who write models.
        var rules: String
    }

    /// The shape of this file. An app ignores a pack whose schema it does not know.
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
    /// How a model finds the name for a new project, while the assistant begins with the work. Without it the assistant
    /// makes the project by itself.
    var naming: [String]?
    /// How to use one tool well, by the tool's name. An app leaves out what is about a tool it does not have, so new
    /// tools can be explained here without misleading an older app.
    var guides: [String: String]?
    var starters: [Starter]
    /// By the names of `AgentRole`. Without all of them the assistant works alone. Under `lead`, what the assistant reads in
    /// place of `coordinator` where others do the work. Who does what is not in here: see `role_brief` in the core.
    var roles: [String: Role]?
    /// What the one that leads reads besides, by the name of the team the person chose (`AgentTopology`).
    /// Under `tasks`, what all others read about their list of tasks. An older app has no such list and passes this over.
    var teams: [String: String]?
    /// By the names of `DesignGoal`. An older app passes this over.
    var designs: [String: Design]?
    /// Only models on the device have one. Without it such a model is not offered.
    var profiles: [Profile]?

    /// The model to ask the service this app uses for.
    var currentModel: String { TauService.current == .staging ? stagingModel ?? model : model }

    func profile(for model: String) -> Profile? {
        guard let profiles else { return nil }
        return beginningFor(model: model, beginnings: profiles.map(\.for)).map { profiles[Int($0)] }
    }

    func pause(of model: String) -> Pause? {
        stagingPauses?.first {
            model.hasPrefix($0.models) && pauseHolds(isStaging: TauService.current == .staging, until: Int64($0.until.timeIntervalSince1970), now: Int64(Date.now.timeIntervalSince1970))
        }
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
        let isNewer = downloaded.map { packReplaces(version: Int64($0.version), inUse: Int64(bundled?.version ?? 0)) } == true
        pack = (isNewer ? downloaded : bundled ?? downloaded)
            // Only a damaged install gets here; the assistant then says it has no instructions.
            ?? ContentPack(schema: 1, version: 0, model: "", effort: "medium", maximumTokens: 16_000, instructions: [], starters: [])
    }

    /// Look for a newer pack, at most once an hour. A failure keeps the current one.
    func refresh() async {
        guard packIsDue(since: checkedAt.map { Int64(Date.now.timeIntervalSince($0)) }) else { return }
        checkedAt = .now
        do {
            let (data, response) = try await URLSession.shared.data(from: Configuration.contentPack)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
            guard let fresh = try Self.read(data), packReplaces(version: Int64(fresh.version), inUse: Int64(pack.version)) else { return }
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
        return packCounts(bytes: UInt64(data.count), schema: Int64(pack.schema), hasModel: !pack.model.isEmpty, hasInstructions: !pack.instructions.isEmpty) ? pack : nil
    }
}
