import AuthenticationServices
import Foundation
import Observation
import os
import RevZeroCore

/// The person's GitHub accounts and the repositories they let Tau see.
///
/// Tau keeps the connection and reads the lists. Which answer may still be shown, and which address completes a
/// connection, is decided by `readingStep` and `connectAnswer`, which are proved in `core/proofs`.
@Observable
final class GitHub {
    nonisolated struct Connection: Identifiable, Hashable, Sendable {
        var id: String
        var login: String
        /// GitHub's number for the account.
        var subject: Int?
        /// GitHub does not accept it any more, so its repositories cannot be read.
        var hasEnded = false
    }

    nonisolated struct Repository: Identifiable, Hashable, Sendable {
        var id: Int
        var name: String
        var owner: String
        var detail: String?
        var isPrivate: Bool
        var offer: RepositoryOffer
        var connection: Connection.ID
    }

    private(set) var connections: [Connection] = []
    private(set) var repositories: [Repository] = []
    private(set) var needsSignIn = false
    private(set) var problem: String?
    /// The browser sheet is open, or what it came back with is on its way to Tau.
    private(set) var isBusy = false
    private var state = ReadingState(epoch: 0, reading: false, shown: false)

    var isReading: Bool { state.reading }
    /// Something is known, even if it is that there is no connection.
    private(set) var isLoaded = false

    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private let account: Account
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "github")

    init(account: Account) { self.account = account }

    // MARK: - Reading

    private struct Page {
        var connections: [Connection]
        var repositories: [Repository] = []
    }

    /// Read everything again. What is on screen stays until the first of it is there.
    func read() async {
        step(.asked)
        await reading?.value
    }

    /// One of the connections, also before the page of them was ever opened.
    func connection(_ id: Connection.ID) async -> Connection? {
        if let known = connections.first(where: { $0.id == id }) { return known }
        let answer = try? await account.answer(to: "v1/github/connections")
        return answer?.array?.compactMap(Connection.init).first { $0.id == id }
    }

    /// What was read belongs to somebody who has signed out.
    func forget() { step(.cleared) }

    private func step(_ event: ReadingEvent, page: Page? = nil, problem: String? = nil) {
        let result = readingStep(state: state, event: event)
        state = result.next
        switch result.effect {
        case .none: break
        case .fetch(let epoch):
            (self.problem, needsSignIn) = (nil, false)
            reading?.cancel()
            reading = Task { [weak self] in await self?.fetch(epoch) }
        case .replace:
            (connections, repositories, isLoaded) = (page?.connections ?? [], page?.repositories ?? [], true)
        case .add:
            guard let page else { break }
            connections = page.connections
            // Two accounts can see the same repository.
            let known = Set(repositories.map(\.id))
            repositories += page.repositories.filter { !known.contains($0.id) }
        case .report: self.problem = problem
        case .forget:
            reading?.cancel()
            (connections, repositories, isLoaded, self.problem, needsSignIn) = ([], [], false, nil, true)
        }
    }

    private func fetch(_ epoch: UInt64) async {
        do {
            var found = (try await account.answer(to: "v1/github/connections").array ?? []).compactMap(Connection.init)
            step(.arrived(epoch: epoch, isLast: found.isEmpty), page: Page(connections: found))
            for index in found.indices {
                do {
                    try await fetch(of: found[index].id) { step(.arrived(epoch: epoch, isLast: false), page: Page(connections: found, repositories: $0)) }
                } catch AccountError.failed(let name) where Self.endings.contains(name) {
                    found[index].hasEnded = true
                }
            }
            if !found.isEmpty { step(.arrived(epoch: epoch, isLast: true), page: Page(connections: found)) }
        } catch AccountError.signedOut {
            step(.cleared)
        } catch {
            log.notice("GitHub was not read: \(error, privacy: .public)")
            step(.failed(epoch: epoch), problem: Self.words(for: error))
        }
    }

    private func fetch(of connection: Connection.ID, arrived: ([Repository]) -> Void) async throws {
        for owner in try await pages("installations", ["connectionId": connection]) {
            guard owner["suspended"]?.bool != true, let id = owner["id"]?.whole else { continue }
            _ = try await pages("repositories", ["connectionId": connection, "installationId": "\(id)"]) { page in
                arrived(page.compactMap { Repository($0, connection: connection) })
            }
        }
    }

    /// Every page of a list, a hundred at a time.
    private func pages(_ list: String, _ query: [String: String], arrived: ([JSONValue]) -> Void = { _ in }) async throws -> [JSONValue] {
        var all: [JSONValue] = []
        for number in 1... {
            try Task.checkCancellation()
            let answer = try await account.answer(to: "v1/github/\(list)", query.merging(["page": "\(number)"]) { $1 })
            let page = answer[list]?.array ?? []
            all += page
            arrived(page)
            if page.isEmpty || all.count >= answer["totalCount"]?.whole ?? 0 { break }
        }
        return all
    }

    // MARK: - Changing

    /// GitHub asks the person, and Tau keeps the connection.
    func connect() async {
        await work {
            let start = try await self.account.answer(to: "v1/github/connections/start", sending: ["completionMode": "app"])
            guard let attempt = start["attemptId"]?.string, let page = start["authorizationUrl"]?.string.flatMap({ URL(string: $0) }) else {
                throw AccountError.unreachable
            }
            let address = try await self.account.browse(to: page)
            let back = URLComponents(url: address, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func value(_ name: String) -> String? { back.first { $0.name == name }?.value }
            switch connectAnswer(isOurs: value("attempt") == attempt, hasProof: value("proof") != nil, hasError: value("error") != nil) {
            case .complete: break
            case .foreign: throw AccountError.refused("That answer from GitHub was not for this app. Try again.")
            case .declined: throw AccountError.failed(value("error") ?? "")
            }
            _ = try await self.account.answer(to: "v1/github/connections/complete", sending: ["attemptId": .string(attempt), "proof": .string(value("proof") ?? "")])
        }
    }

    /// GitHub's own page, where the person chooses which repositories Tau may see.
    func choose() async {
        await work {
            let answer = try await self.account.answer(to: "v1/github/configuration")
            guard let page = answer["installUrl"]?.string.flatMap({ URL(string: $0) }) else { throw AccountError.unreachable }
            // GitHub hands the state on, by which Tau's page knows to come back here. Closing the sheet does as well.
            do { _ = try await self.account.browse(to: page.appending(queryItems: [URLQueryItem(name: "state", value: "rev0")])) } catch where Self.isClosing(error) {}
        }
    }

    func disconnect(_ connection: Connection) async {
        await work { _ = try await self.account.answer(to: "v1/github/connections/\(connection.id)", method: "DELETE") }
    }

    private func work(_ body: () async throws -> Void) async {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        problem = nil
        do {
            try await body()
        } catch where Self.isClosing(error) {
            return
        } catch AccountError.signedOut {
            return step(.cleared)
        } catch {
            log.notice("GitHub was not changed: \(error, privacy: .public)")
            problem = Self.words(for: error)
            return
        }
        await read()
    }

    // MARK: - Words

    private nonisolated static let endings: Set<String> = ["GITHUB_RECONNECT_REQUIRED", "GITHUB_CONNECTION_NOT_FOUND"]

    /// Closing the sheet is a choice, not a fault.
    private nonisolated static func isClosing(_ error: any Error) -> Bool { (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin }

    nonisolated static func words(for error: any Error) -> String {
        guard case AccountError.failed(let name) = error else { return message(for: error) }
        return switch name {
        case "GITHUB_CONSENT_DENIED": "GitHub was not connected, because access was not allowed there."
        case "GITHUB_CONNECTION_UNAVAILABLE": "Tau cannot connect to GitHub just now."
        case "GITHUB_RATE_LIMITED": "GitHub has had too many requests. Try again in a few minutes."
        case "GITHUB_SSO_REQUIRED": "Your organization asks for its own sign-in first. Sign in to it on GitHub, then try again."
        case "GITHUB_COMPLETION_EXPIRED", "GITHUB_CALLBACK_EXPIRED": "That took too long. Connect again."
        default: "GitHub could not be reached. Try again."
        }
    }
}

private nonisolated extension GitHub.Connection {
    init?(_ answer: JSONValue) {
        guard let id = answer["id"]?.string, let login = answer["login"]?.string else { return nil }
        self.init(id: id, login: login, subject: answer["subject"]?.whole)
    }
}

private nonisolated extension GitHub.Repository {
    init?(_ answer: JSONValue, connection: GitHub.Connection.ID) {
        guard let id = answer["id"]?.whole, let name = answer["name"]?.string, let owner = answer["owner"]?["login"]?.string else { return nil }
        let access: RepositoryAccess = switch answer["access"]?.string {
        case "write": .write
        case "read": .read
        default: .unknown
        }
        let detail = answer["description"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.init(
            id: id, name: name, owner: owner, detail: detail?.isEmpty == false ? detail : nil, isPrivate: answer["visibility"]?.string != "public",
            offer: repositoryOffer(access: access, isArchived: answer["archived"]?.bool ?? false, isDisabled: answer["disabled"]?.bool ?? false),
            connection: connection
        )
    }
}

private nonisolated extension JSONValue {
    var whole: Int? { number.flatMap { Int(exactly: $0) } }
}
