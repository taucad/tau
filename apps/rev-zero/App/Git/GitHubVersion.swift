import Foundation
import RevZeroCore

/// Reads one exact version of a repository straight from github.com. Nothing of it passes through Tau.
///
/// `VersionReader` in the core says what to ask for, and uses nothing whose hash is not the one it asked for.
nonisolated struct GitHubVersion: Sendable {
    /// Where the repository is now.
    struct Address: Hashable, Sendable {
        var owner: String
        var name: String
    }

    /// Something that opens the person's private repositories, as it is at that moment: it does not last long.
    typealias Token = @Sendable () async throws -> String?

    var address: Address
    var token: Token?

    /// More than the largest version that is opened, packed.
    private static let limit = 64 << 20

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 120
        configuration.httpShouldSetCookies = false
        return URLSession(configuration: configuration)
    }()

    /// The repository with this number, which it keeps when it is renamed.
    static func find(_ repository: String, token: Token? = nil) async throws -> GitHubVersion {
        guard let url = URL(string: "https://api.github.com/repositories/\(repository)") else { throw LinkError.missing }
        var request = URLRequest(url: url)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        if let token = try await token?() { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await session.data(for: request)
        try check(response)
        guard let answer = try? JSONDecoder().decode(JSONValue.self, from: data), let owner = answer["owner"]?["login"]?.string, let name = answer["name"]?.string else {
            throw LinkError.unreachable
        }
        return GitHubVersion(address: Address(owner: owner, name: name), token: token)
    }

    /// Everything the model needs of a version, or what stands in the way (`VersionReader.tree`).
    func read(_ version: String, folder: String) async throws -> VersionReader {
        let reader = try VersionReader(version: version, folder: folder)
        while let request = reader.request() {
            let answer = try await answer(to: request)
            try Task.checkCancellation()
            try reader.receive(answer: answer)
        }
        return reader
    }

    /// What GitHub says to a request in Git's own form. `service` is `git-receive-pack` for sending.
    func answer(to body: Data, from service: String = "git-upload-pack") async throws -> Data {
        let parts = [address.owner, "\(address.name).git", service]
        guard let host = URL(string: "https://github.com") else { throw LinkError.unreachable }
        var request = URLRequest(url: parts.reduce(host) { $0.appending(path: $1) })
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/x-\(service)-request", forHTTPHeaderField: "Content-Type")
        request.setValue("application/x-\(service)-result", forHTTPHeaderField: "Accept")
        // Sending has only the first version of the protocol.
        if service == "git-upload-pack" { request.setValue("version=2", forHTTPHeaderField: "Git-Protocol") }
        if let token = try await token?() {
            request.setValue("Basic \(Data("x-access-token:\(token)".utf8).base64EncodedString())", forHTTPHeaderField: "Authorization")
        }
        // By way of a file, so that an answer which is too large never fills the memory.
        let (file, response) = try await Self.session.download(for: request)
        defer { try? FileManager.default.removeItem(at: file) }
        try Self.check(response)
        guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= Self.limit else { throw VersionError.TooLarge }
        return try Data(contentsOf: file)
    }

    private static func check(_ response: URLResponse) throws {
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: break
        case 401, 404: throw LinkError.missing
        case 403, 429: throw LinkError.busy
        default: throw LinkError.unreachable
        }
    }
}

nonisolated enum LinkError: LocalizedError {
    case missing, busy, unreachable, noModel, obstructed(VersionFinding)

    var errorDescription: String? {
        switch self {
        case .missing: "This version is not on GitHub, or its repository is private."
        case .busy: "GitHub has had too many requests from this network. Try again in a few minutes."
        case .unreachable: "GitHub could not be reached. Try again."
        case .noModel: "This project is made in a way that Rev0 cannot open yet."
        case .obstructed(let finding):
            switch finding.obstacle {
            case .otherRepository: "“\(finding.path)” belongs to another repository, so this project cannot be opened from a link."
            case .pointer: "“\(finding.path)” only points at another file, so this project cannot be opened from a link."
            case .largeFile: "“\(finding.path)” is kept outside the project's versions, so this project cannot be opened from a link yet."
            case .name: "A file in this project has a name that cannot be used here."
            case .sameName: "Two files in this project have the same name but for capital letters, so it cannot be opened here."
            case .tooMany: "This project has too many files to open from a link."
            }
        }
    }
}
