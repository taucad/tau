import Foundation
import Observation
import RevZeroCore

/// A model that can answer, as Tau's own list describes it.
nonisolated struct AssistantModel: Codable, Hashable, Identifiable, Sendable {
    struct Maker: Codable, Hashable, Sendable { var name: String }

    var id: String
    var name: String
    var description: String?
    var recommended: Bool?
    var provider: Maker
}

/// The model for one request.
struct ModelPick {
    var model: String
    var effort: String
    /// Why it is not the model that was wanted.
    var reason: String?
}

/// Which model answers. Auto picks one for each request, until the person picks one for all.
///
/// The list is Tau's own, so a new model appears here without a new build.
@Observable
final class ModelCatalog {
    /// Those whose wire this app speaks.
    private(set) var models: [AssistantModel]
    private var chosen = UserDefaults.standard.string(forKey: ModelCatalog.key) {
        didSet { UserDefaults.standard.set(chosen, forKey: Self.key) }
    }
    /// The model that answered last.
    private(set) var last: String?
    /// Models that failed, and when Auto may try them again.
    @ObservationIgnored private var resting: [String: Date] = [:]
    @ObservationIgnored private var checkedAt: Date?

    private static let key = TauService.current.key("assistant-model")
    private static let saved: URL = .applicationSupportDirectory.appending(path: "\(TauService.current.key("models")).json")

    init() {
        models = (try? Self.read(Data(contentsOf: Self.saved))) ?? []
    }

    /// Look for a newer list, at most once an hour. A failure keeps the last one.
    func refresh() async {
        if let checkedAt, checkedAt.timeIntervalSinceNow > -3_600 { return }
        guard let (data, response) = try? await URLSession.shared.data(from: Configuration.api.appending(path: "v1/models")),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count < 1 << 20,
              let fresh = try? Self.read(data), !fresh.isEmpty
        else { return }
        checkedAt = .now
        models = fresh
        try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
        try? data.write(to: Self.saved, options: .atomic)
    }

    private static func read(_ data: Data) throws -> [AssistantModel] {
        try JSONDecoder().decode([AssistantModel].self, from: data).filter { Gateway.speaks(to: $0.id) }
    }

    /// The person's own choice, while it can answer. `nil` is Auto. A choice that is gone or paused gives way to Auto, so
    /// nobody is left on a model that cannot answer.
    func choice(_ pack: ContentPack) -> String? {
        chosen.flatMap { absence(of: $0, pack) == nil ? $0 : nil }
    }

    /// Pass `nil` for Auto.
    func choose(_ id: String?) { chosen = id }

    /// The model for a request. The person's choice comes first, then `wanted`, then the routes of the pack.
    func pick(for demand: Demand, _ pack: ContentPack, preferring wanted: String? = nil) -> ModelPick {
        if let choice = choice(pack) { return ModelPick(model: choice, effort: pack.effort) }
        return substitute(for: demand, pack, preferring: wanted)
    }

    /// The same, whatever the person chose.
    func substitute(for demand: Demand, _ pack: ContentPack, preferring wanted: String? = nil) -> ModelPick {
        var reason: String?
        if let wanted {
            reason = trouble(with: wanted, pack)
            if reason == nil { return ModelPick(model: wanted, effort: pack.effort) }
        }
        let routes = (pack.routes ?? []).compactMap { route in Demand(route.suits).map { (route, $0) } }
        let offers = routes.map { ModelOffer(suits: $1, canAnswer: trouble(with: $0.model, pack) == nil) }
        guard let place = pickModel(offers: offers, demand: demand) else {
            return ModelPick(model: pack.currentModel, effort: pack.effort, reason: reason)
        }
        let route = routes[Int(place)].0
        return ModelPick(model: route.model, effort: route.effort ?? pack.effort, reason: reason)
    }

    /// Why a model cannot answer now, or `nil` when nothing speaks against it.
    func trouble(with id: String, _ pack: ContentPack) -> String? {
        if let reason = absence(of: id, pack) { return reason }
        return resting[id].flatMap { $0 > .now ? "It did not answer a moment ago." : nil }
    }

    /// Leave a model alone for ten minutes, after it failed. The person's own choice is still asked.
    func rest(_ id: String) { resting[id] = .now + 600 }

    func answered(_ id: String) {
        last = id
        resting[id] = nil
    }

    private func absence(of id: String, _ pack: ContentPack) -> String? {
        if !models.isEmpty, !models.contains(where: { $0.id == id }) { return "Tau does not offer it now." }
        return pack.pause(of: id)?.reason
    }

    func name(of id: String) -> String {
        if let model = models.first(where: { $0.id == id }) { return model.name }
        // Before the first list arrives: “openai-gpt-6.2-sol” reads “GPT-6.2 Sol”.
        let words = id.split(separator: "-").dropFirst().filter { $0 != "claude" }.map { $0 == "gpt" ? "GPT" : $0.capitalized }
        return words.joined(separator: " ").replacing("GPT ", with: "GPT-")
    }
}

private extension Demand {
    init?(_ word: String) {
        switch word {
        case "quick": self = .quick
        case "standard": self = .standard
        case "demanding": self = .demanding
        default: return nil
        }
    }
}

/// How new models are made. A model that exists keeps the kernel it is written in.
nonisolated enum Kernel: String, CaseIterable, Identifiable, Sendable {
    case auto, openscad, replicad

    var id: String { rawValue }

    var title: String {
        switch self {
        case .auto: "Auto"
        case .openscad: "OpenSCAD"
        case .replicad: "Replicad"
        }
    }

    var detail: String {
        switch self {
        case .auto: "Picks the best kernel for what you ask"
        case .openscad: "Simple prints. Follows the parameters fastest"
        case .replicad: "Precise engineering. True curves, fillets and STEP files"
        }
    }

    var symbol: String {
        switch self {
        case .auto: "sparkles"
        case .openscad: "cube"
        case .replicad: "circle.square"
        }
    }

    /// For the assistant, beside what the person sees.
    var brief: String? {
        switch self {
        case .auto: nil
        case .openscad: "The person chose OpenSCAD for new models: write a new model with write_model, and the parts of a new assembly as .scad files."
        case .replicad: "The person chose exact models, Replicad, for new models: write a new model with write_exact_model, and the parts of a new assembly as .ts files."
        }
    }
}
