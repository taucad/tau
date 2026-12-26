import DeviceModels
import Foundation

/// A model Tau supplies as a download, run by `LanguageHost`. It makes no network call.
final class DownloadedProvider: AssistantProvider {
    private let library: DeviceModels
    private let host: LanguageHost

    init(library: DeviceModels, host: LanguageHost) {
        self.library = library
        self.host = host
    }

    func answers(_ id: String) -> Bool { ModelCatalog.isOnDevice(id) && id != AppleProvider.id }

    var models: [AssistantModel] {
        library.offered.map { AssistantModel(id: $0.id, name: $0.name, provider: .init(name: $0.maker)) }
    }

    func trouble(with id: String) -> String? { library.trouble(with: id) }

    func capacity(of id: String) -> Capacity {
        // Without an entry it cannot answer, and `reply` says so.
        Capacity(window: library.entry(of: id)?.context ?? 0) { [host] text in await host.count(text, with: id) }
    }

    func reply(to body: JSONValue, for work: RequestOrigin, onText: @escaping @MainActor @Sendable (String) -> Void) async throws -> Reply {
        let request = DeviceRequest(body)
        if let trouble = trouble(with: request.model) { throw DeviceModelError.cannotAnswer(trouble) }
        guard let entry = library.entry(of: request.model), let folder = library.folder(of: request.model) else {
            throw DeviceModelError.cannotAnswer("This model is not on this device any more. Download it again or pick another model.")
        }
        let answer = try await host.answer(
            request.turns, with: entry, in: folder, schema: request.schema, limit: request.limit, temperature: Float(request.temperature),
            onText: { _ in !Task.isCancelled }
        )
        try Task.checkCancellation()
        guard answer.finished else { return Reply(stopReason: "max_tokens") }
        let reply = try Reply(step: answer.text, number: request.number)
        if !reply.text.isEmpty { onText(reply.text) }
        return reply
    }
}
