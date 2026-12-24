import Foundation

/// Service addresses, from Info.plist so a staging build is a build setting.
nonisolated enum Configuration {
    static let api = url("RevZeroAPI", fallback: "https://api.tau.new")
    static let web = url("RevZeroWeb", fallback: "https://tau.new")
    static let contentPack = url("RevZeroContentPack", fallback: "https://raw.githubusercontent.com/taucad/tau/rev-zero/apps/rev-zero/content/pack.json")

    private static func url(_ key: String, fallback: StaticString) -> URL {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap { URL(string: $0) } ?? URL(string: "\(fallback)") ?? URL(filePath: "/")
    }
}
