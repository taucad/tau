import Foundation
import Observation

/// A model that can answer, as Tau's own list describes it.
nonisolated struct AssistantModel: Codable, Hashable, Identifiable, Sendable {
    struct Maker: Codable, Hashable, Sendable { var name: String }

    var id: String
    var name: String
    var description: String?
    var recommended: Bool?
    var provider: Maker
}

/// Which model answers: the content pack's, until the person picks another.
///
/// The list is Tau's own, so a new model appears here without a new build.
@Observable
final class ModelCatalog {
    /// Those whose wire this app speaks.
    private(set) var models: [AssistantModel]
    private var chosen = UserDefaults.standard.string(forKey: ModelCatalog.key) {
        didSet { UserDefaults.standard.set(chosen, forKey: Self.key) }
    }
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

    /// The model to ask. A choice that is gone or paused gives way to the pack's, so nobody is left on a model that
    /// cannot answer.
    func inUse(_ pack: ContentPack) -> String {
        guard let chosen, models.isEmpty || models.contains(where: { $0.id == chosen }), pack.pause(of: chosen) == nil
        else { return pack.currentModel }
        return chosen
    }

    func choose(_ id: String) { chosen = id }

    func name(of id: String) -> String {
        if let model = models.first(where: { $0.id == id }) { return model.name }
        // Before the first list arrives: “openai-gpt-6.2-sol” reads “GPT-6.2 Sol”.
        let words = id.split(separator: "-").dropFirst().filter { $0 != "claude" }.map { $0 == "gpt" ? "GPT" : $0.capitalized }
        return words.joined(separator: " ").replacing("GPT ", with: "GPT-")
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
