import Foundation
import Observation
import RevZeroCore

/// A model that can answer, as Tau's own list describes it.
nonisolated struct AssistantModel: Codable, Hashable, Identifiable, Sendable {
    struct Maker: Codable, Hashable, Sendable { var name: String }
    struct Support: Codable, Hashable, Sendable {
        struct Reasoning: Codable, Hashable, Sendable { var levels: [String]? }
        struct Kinds: Codable, Hashable, Sendable { var input: [String]? }
        var reasoning: Reasoning?
        var modalities: Kinds?
    }

    var id: String
    var name: String
    var description: String?
    var recommended: Bool?
    var provider: Maker
    var support: Support?

    /// How hard it can be asked to think, least first. Only what this app has a name for.
    var levels: [Effort] { (support?.reasoning?.levels ?? []).compactMap(Effort.init(rawValue:)).sorted() }

    /// Whether it takes pictures. Tau says so of each model; one it says nothing about does.
    var canSee: Bool { support?.modalities?.input?.contains("image") ?? true }

    /// One short line, as in a list of a few. A family that is new here has Tau's own words.
    var line: String? {
        for (family, line) in Self.lines where name.localizedCaseInsensitiveContains(family) { return canSee ? line : line + ". Cannot see pictures" }
        return description
    }
    private static let lines = [
        ("Opus", "For complex work and everyday tasks"), ("Fable", "For your toughest challenges"),
        ("Sonnet", "Most efficient for simpler tasks"), ("Haiku", "Fastest for quick changes"),
        ("Astra", "For whole assemblies and the hardest work"), ("Sol", "For complex work at a lower cost"),
        ("Terra", "Fast, and good at reading drawings"), ("Luna", "Fastest for quick changes"),
        ("Neon", "For complex work at a lower cost"), ("Argon", "Careful with complex shapes"),
        ("Carbon", "For long projects with many parts"), ("Hydrogen", "Fast, for everyday changes"),
        ("Helium", "Fast, for changes that take several steps"),
        ("Kimi", "An open model for complex work"), ("GLM 5.3 Flash", "A fast open model for quick changes"),
        ("GLM", "An open model for long work"), ("MiniMax", "A low-cost open model for many small steps"),
        ("DeepSeek", "An open model that plans complex shapes"),
    ]
}

/// How hard a model thinks before it answers, as the services name it.
nonisolated enum Effort: String, CaseIterable, Comparable, Identifiable, Sendable {
    case low, medium, high, xhigh, max

    var id: String { rawValue }
    var title: String { self == .xhigh ? "Extra" : rawValue.capitalized }
    /// How many steps above the least, as the core counts them.
    var step: UInt8 { UInt8(clamping: Self.allCases.firstIndex(of: self) ?? 0) }
    init(step: UInt8) { self = Self.allCases.dropFirst(Int(step)).first ?? .max }
    static func < (one: Effort, other: Effort) -> Bool {
        (allCases.firstIndex(of: one) ?? 0) < (allCases.firstIndex(of: other) ?? 0)
    }
}

/// The model for one request.
struct ModelPick {
    var model: String
    var effort: Effort
}

/// Which model answers. Auto picks one for each request, until the person picks one for all.
///
/// The list is Tau's own, so a new model appears here without a new build.
@Observable
final class ModelCatalog {
    /// Those whose wire this app speaks.
    private(set) var models: [AssistantModel]
    /// For new projects.
    private var chosen = UserDefaults.standard.string(forKey: ProjectSeed.modelKey) {
        didSet { UserDefaults.standard.set(chosen, forKey: ProjectSeed.modelKey) }
    }
    /// The model that answered last.
    private(set) var last: String?
    /// Models that failed, and when Auto may try them again.
    @ObservationIgnored private var resting: [String: Date] = [:]
    /// For new projects, and `nil` follows the content pack.
    private var chosenEffort = UserDefaults.standard.string(forKey: ProjectSeed.effortKey).flatMap(Effort.init(rawValue:)) {
        didSet { UserDefaults.standard.set(chosenEffort?.rawValue, forKey: ProjectSeed.effortKey) }
    }
    @ObservationIgnored private var checkedAt: Date?
    /// The companies that the person allowed to receive a request.
    var allowed = Set(UserDefaults.standard.stringArray(forKey: "allowed") ?? []) {
        didSet { UserDefaults.standard.set(allowed.sorted(), forKey: "allowed") }
    }
    /// Where the models on this device come from, and what is known of talking to them.
    @ObservationIgnored private var providers: Providers?
    @ObservationIgnored private var content: ContentLibrary?

    private static let saved: URL = .applicationSupportDirectory.appending(path: "\(TauService.current.key("models")).json")

    init() {
        models = (try? Self.read(Data(contentsOf: Self.saved))) ?? []
    }

    func join(_ providers: Providers, _ content: ContentLibrary) {
        self.providers = providers
        self.content = content
    }

    /// Whether the model runs on this device. No other model has such an id.
    nonisolated static func isOnDevice(_ id: String) -> Bool { answererOf(model: id) != .tau }

    /// Those that run on this device, also the ones that cannot answer now. `models` is Tau's list alone.
    var deviceModels: [AssistantModel] {
        (providers?.onDevice ?? []).flatMap(\.models).compactMap { model in
            guard let profile = content?.pack.profile(for: model.id) else { return nil }
            var model = model
            model.description = profile.description
            return model
        }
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

    /// The company that runs a model and so receives the request, which need not be the one that made it. Tau's list says
    /// so. Before the first list arrives, the id begins with it.
    func recipient(of id: String) -> String? {
        if let model = models.first(where: { $0.id == id }) { return model.provider.name }
        return companyById(model: id)
    }

    /// Every company that a request can go to now.
    var recipients: [String] { Set(models.map(\.provider.name)).sorted() }

    /// Auto passes over a company that was not allowed. While none is, the first request asks.
    func mayReceive(_ id: String) -> Bool {
        let company = recipient(of: id)
        return autoTakes(isOnDevice: Self.isOnDevice(id), isNamed: company != nil, isAllowed: company.map(allowed.contains) == true, allowsAny: !allowed.isEmpty)
    }

    /// The person's own choice, whether or not it can answer now. `nil` is Auto. Nothing takes its place behind their back:
    /// work on a model that cannot answer ends, and the card asks them for another.
    ///
    /// “Only this” comes first, then the project's own. Without a project it is the one that new projects begin with.
    func choice(_ pack: ContentPack, in project: Project?) -> String? {
        let model = choiceNow(project: choices(pack, in: project), thread: threadChoiceInitial()).model
        return model.isEmpty ? nil : model
    }

    /// What a project says about models, as the core reads it. Without one it is what a new one would say.
    func choices(_ pack: ContentPack, in project: Project?) -> ProjectChoice {
        ProjectChoice(
            usual: usual(in: project) ?? "", usualSince: project?.modelSince ?? 0, started: project?.threadsModel.map { $0 == Self.auto ? "" : $0 },
            startedSince: project?.threadsSince ?? 0, only: project?.onlyModel ?? "", onlySince: project?.onlySince ?? 0,
            said: project?.said ?? 0
        )
    }

    private func usual(in project: Project?) -> String? {
        let word = ProjectSeed.setting(\.model, \.model, of: project, now: chosen ?? Self.auto)
        return word == Self.auto ? nil : word
    }

    /// How hard the project's agents think, as one that starts now keeps it: a level, or `usual`.
    func effortKept(in project: Project?) -> String { ProjectSeed.setting(\.effort, \.effort, of: project, now: chosenEffort?.rawValue ?? Self.usual) }

    /// What a project keeps when Auto, or the usual effort, was chosen for it alone.
    nonisolated static let auto = "auto", usual = "usual"

    /// Whether the person chose a model on this device, and so was told that nothing leaves it.
    func isPrivate(_ pack: ContentPack, in project: Project?) -> Bool { choice(pack, in: project).map(Self.isOnDevice) ?? false }

    /// A model on this device that can answer now, to offer when Tau cannot.
    func standIn(_ pack: ContentPack) -> String? { deviceModels.first { trouble(with: $0.id, pack) == nil }?.id }

    /// Where a request with this pick goes. `nowhere` when the person chose a model on this device that cannot answer.
    func destination(of pick: ModelPick, _ pack: ContentPack, in project: Project?) -> RevZeroCore.Route {
        let isOnDevice = Self.isOnDevice(pick.model)
        return route(chosen: isPrivate(pack, in: project) || isOnDevice, named: isOnDevice, ready: isOnDevice && trouble(with: pick.model, pack) == nil)
    }

    /// The choice, or what Auto takes for ordinary work.
    func inUse(_ pack: ContentPack, in project: Project?) -> String { pick(for: .standard, pack, in: project).model }

    /// What new projects begin with. Pass `nil` for Auto.
    func choose(_ id: String?) {
        chosen = id
        if id.map(Self.isOnDevice) != true { LanguageHost.shared.rest() }
    }

    /// The model for a request. The person's choice comes first, then the routes of the pack. `level` is how hard the model is
    /// asked to think, when the person has not said.
    func pick(for demand: Demand, _ pack: ContentPack, in project: Project?, at level: String? = nil) -> ModelPick {
        if let choice = choice(pack, in: project) { return ModelPick(model: choice, effort: effort(in: pack, for: choice, of: project, route: level)) }
        return substitute(for: demand, pack, in: project, at: level)
    }

    /// The model for one agent among several, started by one of the role `starter`. `model` is the one in force for it
    /// (`choiceNow`), and empty where the app picks: then what its starter `wished` for comes first. The core decides who
    /// always thinks as little as it can.
    func pick(
        for role: AgentRole, startedBy starter: AgentRole, in topology: Topology, model: String, wished: String? = nil, effort asked: String? = nil,
        _ pack: ContentPack, in project: Project?
    ) -> ModelPick {
        let usual = pack.roles?[role.name]?.effort
        // It was started while the project left this to the work, and keeps that.
        var project = project
        if asked == Self.usual { project?.effort = Self.usual }
        func thinking(_ id: String) -> ModelPick { ModelPick(model: id, effort: effort(in: pack, for: id, of: project, route: usual)) }
        let taken: ModelPick = if !model.isEmpty {
            thinking(model)
        } else if let wished, mayName(wished, pack, in: project) {
            thinking(wished)
        } else {
            substitute(for: .standard, pack, in: project, at: usual)
        }
        let level = effortLevel(topology: topology, starter: starter.rawValue, role: role.rawValue, asked: asked.flatMap(Effort.init(rawValue:))?.step, usual: taken.effort.step)
        return ModelPick(model: taken.model, effort: accepted(Effort(step: level), by: taken.model, pack))
    }

    /// Whether an agent may have a model that another one names for it. It goes nowhere the person did not allow, and never
    /// replaces a model on this device.
    func mayName(_ id: String, _ pack: ContentPack, in project: Project?) -> Bool {
        mayBeNamed(isPrivate: isPrivate(pack, in: project), isOnDevice: Self.isOnDevice(id), isAllowed: mayReceive(id), canAnswer: trouble(with: id, pack) == nil)
    }

    /// Tau's models that the person can use: on the list, and from a company that they allowed.
    var usable: [AssistantModel] { models.filter { mayReceive($0.id) } }

    /// How a model is called where the person reads it. An empty name is Auto.
    func title(of model: String) -> String { model.isEmpty ? "Auto" : name(of: model) }

    /// The same, whatever the person chose.
    func substitute(for demand: Demand, _ pack: ContentPack, in project: Project?, at level: String? = nil) -> ModelPick {
        let routes = (pack.routes ?? []).compactMap { route in Demand(route.suits).map { (route, $0) } }
        let offers = routes.map { ModelOffer(suits: $1, canAnswer: trouble(with: $0.model, pack) == nil && mayReceive($0.model)) }
        guard let place = pickModel(offers: offers, demand: demand) else {
            return ModelPick(model: pack.currentModel, effort: effort(in: pack, for: pack.currentModel, of: project, route: level))
        }
        let route = routes[Int(place)].0
        return ModelPick(model: route.model, effort: effort(in: pack, for: route.model, of: project, route: level ?? route.effort))
    }

    /// What an agent may name for one it starts: for each kind of work, the first model of the pack's routes that Tau offers
    /// and the person allowed. The person's choice of a model is what an agent gets when none is named. Empty when they chose
    /// one on this device, which answers alone.
    func offers(_ pack: ContentPack, in project: Project?) -> [ContentPack.Route] {
        guard !isPrivate(pack, in: project) else { return [] }
        return ["quick", "standard", "demanding"].compactMap { kind in
            pack.routes?.first { $0.suits == kind && mayReceive($0.model) && absence(of: $0.model, pack) == nil }
        }
    }

    /// The model for something small that the person did not ask for by itself, thinking as little as it can. `nil` when
    /// the first of the pack's quick ones may not get a request: this never asks for permission.
    func pickForAside(_ pack: ContentPack, in project: Project?) -> ModelPick? {
        var pick = substitute(for: .quick, pack, in: project)
        let company = recipient(of: pick.model)
        guard !Self.isOnDevice(pick.model), requestGoes(isNamed: company != nil, isAllowed: company.map(allowed.contains) == true) == .goes,
              trouble(with: pick.model, pack) == nil
        else { return nil }
        pick.effort = levels(of: pick.model).first ?? .low
        return pick
    }

    /// Why a model cannot answer now, or `nil` when nothing speaks against it.
    func trouble(with id: String, _ pack: ContentPack) -> String? {
        if let reason = absence(of: id, pack) { return reason }
        return resting[id].flatMap { $0 > .now ? "It did not answer a moment ago." : nil }
    }

    /// Leave a model alone for a while after it failed, for as long as the core says (`model_rests`). The person's own
    /// choice is still asked.
    func rest(_ id: String, after error: any Error) {
        let seconds = modelRests(fault: error.answerFault, backIn: error.backIn)
        if seconds > 0 { resting[id] = .now + TimeInterval(seconds) }
    }

    func answered(_ id: String) {
        last = id
        resting[id] = nil
    }

    private func absence(of id: String, _ pack: ContentPack) -> String? {
        if Self.isOnDevice(id) {
            guard pack.profile(for: id) != nil, let providers else { return "Rev0 does not offer it now." }
            return providers.provider(for: id).trouble(with: id)
        }
        if !models.isEmpty, !models.contains(where: { $0.id == id }) { return "Tau does not offer it now." }
        return pack.pause(of: id)?.reason
    }

    func canSee(_ id: String) -> Bool { models.first { $0.id == id }?.canSee ?? true }

    func levels(of id: String) -> [Effort] { models.first { $0.id == id }?.levels ?? [] }

    /// What the content pack asks for.
    func usualEffort(_ pack: ContentPack) -> Effort { Effort(rawValue: pack.effort) ?? .medium }

    /// How hard this model is asked to think: the person's choice for the project, or without one their
    /// default, then the route's, then the pack's. A model that does not accept it gets the most below it.
    func effort(in pack: ContentPack, for id: String, of project: Project?, route: String? = nil) -> Effort {
        // A word that this app does not know, such as “usual”, leaves it to the work.
        let said = Effort(rawValue: effortKept(in: project)).map { SaidEffort.level(step: $0.step) } ?? .usual
        let wanted = wantedEffort(said: said, route: route.flatMap(Effort.init(rawValue:))?.step, usual: usualEffort(pack).step)
        return accepted(Effort(step: wanted), by: id, pack)
    }

    func accepted(_ wanted: Effort, by id: String, _ pack: ContentPack) -> Effort {
        Effort(step: acceptedEffort(wanted: wanted.step, takes: Data(levels(of: id).map(\.step)), usual: usualEffort(pack).step))
    }

    func choose(_ effort: Effort, usual: ContentPack) { chosenEffort = effort == usualEffort(usual) ? nil : effort }

    func name(of id: String) -> String {
        let known = Self.isOnDevice(id) ? (providers?.onDevice ?? []).flatMap(\.models) : models
        if let model = known.first(where: { $0.id == id }) { return model.name }
        // Before the first list arrives: “openai-gpt-6.2-sol” reads “GPT-6.2 Sol”.
        let words = id.split(separator: "-").dropFirst().filter { $0 != "claude" }.map { $0 == "gpt" ? "GPT" : $0.capitalized }
        return words.joined(separator: " ").replacing("GPT ", with: "GPT-").replacing(/\b(\d) (\d)\b/) { "\($0.1).\($0.2)" }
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

/// What a project's models are designed for.
nonisolated enum DesignGoal: String, CaseIterable, Codable, Identifiable, Sendable {
    case realistic
    case printing = "3d-printing"
    case resin = "resin-printing"
    case sheetMetal = "sheet-metal"
    case machining = "cnc-machining"
    case woodworking

    /// A project may come from a newer app that knows more of them.
    init(from decoder: any Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .realistic
    }

    var id: String { rawValue }

    /// As the core's rules know it.
    var rule: Design {
        switch self {
        case .realistic: .realistic
        case .printing: .printing
        case .resin: .resin
        case .sheetMetal: .sheetMetal
        case .machining: .machining
        case .woodworking: .woodworking
        }
    }

    var title: String {
        switch self {
        case .realistic: "Realistic"
        case .printing: "3D printing"
        case .resin: "Resin printing"
        case .sheetMetal: "Sheet metal"
        case .machining: "CNC machining"
        case .woodworking: "Woodworking"
        }
    }

    var detail: String {
        switch self {
        case .realistic: "Like the real product, in its real materials"
        case .printing: "Prints in layers of plastic: walls, overhangs and fits"
        case .resin: "Fine detail, with drains and room for supports"
        case .sheetMetal: "Cut from one sheet and bent, with its flat pattern"
        case .machining: "Cut from a block, where a cutter can reach"
        case .woodworking: "Timber and fittings from the shop, with a cut list"
        }
    }

    var symbol: String {
        switch self {
        case .realistic: "camera.aperture"
        case .printing: "square.3.layers.3d"
        case .resin: "drop"
        case .sheetMetal: "angle"
        case .machining: "cube"
        case .woodworking: "hammer"
        }
    }

    /// For the assistant, beside what the person sees.
    var brief: String {
        switch self {
        case .realistic: "Models here are designed to be realistic: like the real product, made as that is made."
        case .printing: "Models here are designed for 3D printing, in layers of melted plastic."
        case .resin: "Models here are designed for resin printing: liquid resin hardened by light."
        case .sheetMetal: "Models here are designed for sheet metal: cut from flat sheet and bent."
        case .machining: "Models here are designed for CNC machining: cut from a block or a bar."
        case .woodworking: "Models here are designed for woodworking: timber and plywood in the sizes that shops sell, sawn and joined with standard fittings."
        }
    }
}

/// The kernels for exact shapes. Which one builds a model is written in its first line.
nonisolated extension Maker {
    static let all: [Maker] = [.replicad, .solidGrad]

    init?(word: String) {
        guard let maker = Self.all.first(where: { $0.word == word }) else { return nil }
        self = maker
    }

    var word: String {
        switch self {
        case .replicad: "replicad"
        case .solidGrad: "solidgrad"
        }
    }

    var title: String {
        switch self {
        case .replicad: "Replicad"
        case .solidGrad: "SolidGrad"
        }
    }

    var detail: String {
        switch self {
        case .replicad: "The usual kernel, and the one that can do the most"
        case .solidGrad: "For testing. It builds the same models, slower, and says so when it cannot do a step"
        }
    }

    /// For the assistant, where it is not the usual kernel.
    func brief(isOpen: Bool) -> String? {
        guard self == .solidGrad else { return nil }
        let who = isOpen ? "The open model is built by SolidGrad" : "The person chose SolidGrad to build new models of exact shapes"
        return "\(who), a second kernel beside Replicad that is being tested. It runs the same TypeScript from 'replicad', without text, offsets of faces and solids made from faces. When it refuses a step, make the shape another way, or tell the person which step it was. Go to Replicad only when they agree."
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

nonisolated extension SecondOpinion {
    /// For the assistant.
    var report: String {
        let start = "Second kernel: \(second.title) built the model too, beside \(first.title)."
        if let gap { return "Second kernel: \(second.title) could not check the volumes. \(gap). That says nothing against the model." }
        let most = 20
        let doubtful = parts.filter { $0.agreement != .same }
        let lines = doubtful.prefix(most).map { part in
            let share = writtenNumber(number: abs(part.first - part.second) / max(part.first, part.second) * 100)
            let apart = part.agreement == .different ? ", \(share)% apart" : ""
            return "- \(part.title): \(writtenNumber(number: part.first)) mm³ by \(first.title), \(writtenNumber(number: part.second)) mm³ by \(second.title)\(apart)"
        } + (doubtful.count > most ? ["- and \(doubtful.count - most) more"] : [])
        switch whole {
        case .same: return "\(start) \(parts.count == 1 ? "The volume is" : "The volumes of all \(parts.count) parts are") the same, to 0.05%."
        case .different: return (["\(start) These parts differ, so one of the two may not have made them as the script says:"] + lines).joined(separator: "\n")
        case .notKnown: return (["\(start) These parts have no volume that can be compared:"] + lines).joined(separator: "\n")
        }
    }
}
