import CryptoKit
import Foundation
import RevZeroCore

/// Somewhere a project's versions are sent to and come from: a repository with one branch that every device brings on.
nonisolated protocol VersionPlace: Sendable {
    /// Send Git a request, as `RevZeroCore` writes it, and get its answer. Without a request it answers with its branches.
    /// `nil` when the repository has no version yet.
    func ask(_ service: GitService, _ body: Data?) async throws -> Data?
}

nonisolated enum GitService: String {
    /// For fetching.
    case upload = "git-upload-pack"
    /// For sending.
    case receive = "git-receive-pack"
}

/// Why a place gave no answer, by what can be done about it.
nonisolated enum PlaceError: LocalizedError, Equatable {
    /// Nothing is wrong with the project. Try again, not sooner than this.
    case later(Duration)
    /// The project was deleted there.
    case deleted
    /// It is not there for this account. Never a reason to remove anything: somebody else may be signed in.
    case unknown
    /// It takes no more, in its own words.
    case full(String)
    /// What was asked cannot be done, in its own words.
    case refused(String)
    /// The account may not send there, or its plan has no syncing.
    case notAllowed(String)

    var errorDescription: String? {
        switch self {
        case .later: "Tau Cloud cannot be reached now. Try again in a moment."
        case .deleted: "This project was deleted on another device."
        case .unknown: "This project is not in your account any more."
        case .full(let words), .refused(let words), .notAllowed(let words): words
        }
    }
}

/// A project's repository in Tau Cloud.
nonisolated struct TauPlace: VersionPlace {
    /// What the project is called there.
    let project: String
    /// The project's name, for the list on other devices. Tau keeps the first it hears.
    let name: String
    let cloud: TauCloud

    /// Tau's own form of a project's id. It comes from the id on the device, so two phones that were set up from one backup
    /// have one project, not two.
    static func id(of project: UUID) -> String {
        let letters = Array("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")
        // Each byte below 248 is a letter with the same chance. A hash has 32 bytes and 21 are needed, so one is nearly
        // always enough; the next one is of the one before.
        var digest = Data(SHA256.hash(data: Data("rev0 project \(project.uuidString)".utf8)))
        var id = ""
        while id.count < 21 {
            for byte in digest where byte < 248 && id.count < 21 { id.append(letters[Int(byte) % 62]) }
            digest = Data(SHA256.hash(data: digest))
        }
        return "proj_\(id)"
    }

    /// Where a project of this device is. One that came from there, or had to start again, says so itself.
    static func id(of project: Project) -> String { project.cloudProject ?? id(of: project.id) }

    func ask(_ service: GitService, _ body: Data?) async throws -> Data? {
        do {
            return try await send(service, body)
        } catch PlaceError.unknown {
            // The first time, Tau has to hear of the project. If it is somebody else's, this fails too.
            try await cloud.register(project, name)
            return try await send(service, body)
        }
    }

    private func send(_ service: GitService, _ body: Data?) async throws -> Data? {
        guard let body else {
            return try await cloud.request(
                "v1/git/\(project).git/info/refs", method: "GET", query: [URLQueryItem(name: "service", value: service.rawValue)],
                accepts: "application/x-\(service.rawValue)-advertisement"
            )
        }
        return try await cloud.request(
            "v1/git/\(project).git/\(service.rawValue)", method: "POST", body,
            type: "application/x-\(service.rawValue)-request", accepts: "application/x-\(service.rawValue)-result"
        )
    }
}

/// A project as Tau Cloud lists it.
nonisolated struct CloudProject: Decodable, Equatable, Sendable {
    let id: String
    let name: String
    private let updatedAt: String
    private let role: String
    private let cloudState: String
    /// Which app made it. Missing means that Tau Cloud does not say so yet.
    private let origin: String?
    /// Not when it is somebody else's.
    let canDeleteCloud: Bool

    /// Whether it was made in Rev0, if that is known. One made in Tau stays in Tau.
    var isOurs: Bool? { origin.map { $0 == TauCloud.origin } }
    /// Whether this device can bring it on.
    var isOpen: Bool { isOurs == true && role != "read" && cloudState == "active" }
    var changed: Date { (try? Date(updatedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ?? .distantPast }

    /// A project that another device made has the same id on every device, so opening it twice does not make two.
    var here: UUID {
        var bytes = Array(SHA256.hash(data: Data("rev0 device \(id)".utf8)).prefix(16))
        // As RFC 9562 wants an id of one's own making.
        bytes[6] = bytes[6] & 0x0f | 0x80
        bytes[8] = bytes[8] & 0x3f | 0x80
        return bytes.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    }
}

nonisolated extension Project {
    /// One that is not on this device, for the list.
    init(_ there: CloudProject, of account: String?) {
        self.init(name: there.name)
        id = there.here
        (createdAt, updatedAt) = (there.changed, there.changed)
        (cloudAccount, cloudProject) = (account, there.id)
    }
}

/// An account's projects in Tau Cloud.
nonisolated struct TauCloud: Sendable {
    let account: Account

    /// What Tau Cloud calls a project made in Rev0.
    static let origin = "rev0"

    /// Tell Tau of a project made in Rev0. Again for one that it knows as made in Tau, because older versions did not say so.
    func register(_ project: String, _ name: String) async throws {
        _ = try await request("v1/projects/\(project)", method: "PUT", JSONEncoder().encode(["name": name, "origin": Self.origin]))
    }

    func projects() async throws -> [CloudProject] {
        try JSONDecoder().decode([CloudProject].self, from: await request("v1/projects", method: "GET") ?? Data("[]".utf8))
    }

    func delete(_ project: String) async throws { _ = try await request("v1/projects/\(project)", method: "DELETE") }

    /// Whether the owner deleted it. A project that is only missing in the list may be another account's.
    func isDeleted(_ project: String) async throws -> Bool {
        struct Answer: Decodable { let state: String }
        do {
            let answer = try await request("v1/projects/\(project)/deletion", method: "GET") ?? Data()
            return try JSONDecoder().decode(Answer.self, from: answer).state != "active"
        } catch PlaceError.deleted { return true } catch PlaceError.unknown { return false }
    }

    func request(
        _ path: String, method: String, _ body: Data? = nil, query: [URLQueryItem] = [], headers: [String: String] = [:], type: String = "application/json", accepts: String = "application/json"
    ) async throws -> Data? {
        let url = Configuration.api.appending(path: path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query))
        request.httpMethod = method
        request.httpBody = body
        if body != nil { request.setValue(type, forHTTPHeaderField: "Content-Type") }
        request.setValue(accepts, forHTTPHeaderField: "Accept")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        // One retry, for an access token that ended early.
        for attempt in 0..<2 {
            let token = try await account.accessToken()
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let (data, response) = try await URLSession.shared.data(for: request)
            let answer = response as? HTTPURLResponse
            let status = answer?.statusCode ?? 0
            if (200..<300).contains(status) { return data }
            if status == 401, attempt == 0 {
                await account.reject(token)
                continue
            }
            let problem = try? JSONDecoder().decode(JSONValue.self, from: data)
            // The project is known, and nothing was ever sent.
            if problem?["code"]?.string == "GIT_REPOSITORY_NOT_FOUND" { return nil }
            if status != 404, problem?["code"]?.string?.hasPrefix("ARTIFACT") == true { throw PlaceError.refused(problem?["message"]?.string ?? "") }
            throw Self.error(status, problem?["message"]?.string ?? "", wait: answer?.value(forHTTPHeaderField: "Retry-After").flatMap(Int.init))
        }
        throw PlaceError.later(.seconds(60))
    }

    private static func error(_ status: Int, _ words: String, wait: Int?) -> PlaceError {
        switch status {
        case 403: .notAllowed(words)
        case 404: .unknown
        case 410: .deleted
        // Something is there that was not to be replaced.
        case 412: .refused(words)
        case 413: .full(words)
        default: .later(.seconds(wait ?? 30))
        }
    }
}
