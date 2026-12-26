import Foundation

/// Which Tau the app talks to: accounts, the assistant and the web pages Settings opens.
nonisolated enum TauService: String, Sendable {
    case production, staging

    /// Change this line, and nothing else, to move the app. Each service keeps its own sign-in.
    static let current = TauService.staging

    var api: URL {
        switch self {
        case .production: Self.url("https://api.tau.new")
        case .staging: Self.url("https://api.taucad.dev")
        }
    }

    var web: URL {
        switch self {
        case .production: Self.url("https://tau.new")
        case .staging: Self.url("https://taucad.dev")
        }
    }

    /// Where the files of downloaded models are, each named by its hash.
    var files: URL {
        switch self {
        case .production: Self.url("https://dependencies.tau.new")
        case .staging: Self.url("https://dependencies.taucad.dev")
        }
    }

    /// The name something of this service's is stored under. Production has the plain name.
    func key(_ name: String) -> String { self == .production ? name : "\(name).\(rawValue)" }

    private static func url(_ address: StaticString) -> URL { URL(string: "\(address)") ?? URL(filePath: "/") }
}

nonisolated enum Configuration {
    static let api = TauService.current.api
    static let web = TauService.current.web
    static let files = TauService.current.files
    /// From Info.plist. The same pack serves both services.
    static let contentPack = (Bundle.main.object(forInfoDictionaryKey: "RevZeroContentPack") as? String).flatMap { URL(string: $0) } ?? URL(filePath: "/")
}
