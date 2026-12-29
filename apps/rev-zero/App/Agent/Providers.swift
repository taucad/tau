import Foundation
import Observation
import RevZeroCore

/// One way of getting an answer: Tau's gateway, Apple's model or a downloaded one.
protocol AssistantProvider {
    /// Whether this provider answers for the model.
    func answers(_ id: String) -> Bool
    /// Models it adds to Tau's list.
    var models: [AssistantModel] { get }
    /// Why the model cannot answer now, in words for the person. `nil` when it can.
    func trouble(with id: String) -> String?
    func capacity(of id: String) -> Capacity
    /// The same call for every model: a request body in, a `Reply` out.
    func reply(to body: JSONValue, for work: RequestOrigin, onText: @escaping @MainActor @Sendable (String) -> Void) async throws -> Reply
}

/// How much a model reads at once, and how to count it. Without a window there is nothing to plan.
nonisolated struct Capacity: Sendable {
    var window: Int?
    var count: @Sendable (String) async -> Int

    static let ample = Capacity(window: nil) { _ in 0 }

    /// Rather too high, for a runtime that cannot count.
    static func estimate(_ text: String) -> Int { Int(estimatedTokens(bytes: UInt32(clamping: text.utf8.count))) }
}

/// What a request is about, for Tau's records.
nonisolated struct RequestOrigin: Sendable {
    var project: UUID?
    /// The number of the agent that asks. `0` is the project's own conversation.
    var agent: UInt32 = 0
    var kernel: String
}

/// Every way of getting an answer. A model's id says which one is asked.
@Observable
final class Providers {
    let hosted: HostedProvider
    let apple: AppleProvider
    let downloaded: DownloadedProvider

    init(hosted: HostedProvider, apple: AppleProvider, downloaded: DownloadedProvider) {
        self.hosted = hosted
        self.apple = apple
        self.downloaded = downloaded
    }

    /// Those that answer without leaving the device, Apple's first.
    var onDevice: [any AssistantProvider] { [apple, downloaded] }

    /// A model on the device never reaches the hosted one: `downloaded` answers for every `device-` id but Apple's.
    func provider(for id: String) -> any AssistantProvider { onDevice.first { $0.answers(id) } ?? hosted }
}

/// Tau's gateway, on the signed-in account.
final class HostedProvider: AssistantProvider {
    private let account: Account

    init(account: Account) { self.account = account }

    func answers(_ id: String) -> Bool { !ModelCatalog.isOnDevice(id) }
    /// They are in the list Tau sends.
    var models: [AssistantModel] { [] }
    func trouble(with id: String) -> String? { nil }
    func capacity(of id: String) -> Capacity { .ample }

    func reply(to body: JSONValue, for work: RequestOrigin, onText: @escaping @MainActor @Sendable (String) -> Void) async throws -> Reply {
        // One retry, for an access token that ended early.
        for attempt in 0... {
            let token = try await account.accessToken()
            do {
                return try await Gateway.reply(to: body, token: token, for: work, onText: onText)
            } catch GatewayError.status(401, _) where attempt == 0 {
                account.reject(token)
            }
        }
        throw AccountError.signedOut
    }
}
