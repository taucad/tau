import Foundation

/// Something that is off until the person turns it on, on the Feature flags page of the settings. One case adds one everywhere.
enum FeatureFlag: String, CaseIterable, Identifiable {
    case debugging, fastRoom, github, signatures, syncing

    var id: String { rawValue }
    var title: String {
        switch self {
        case .debugging: "Debugging"
        case .fastRoom: "Smoother room"
        case .github: "GitHub"
        case .signatures: "Signatures"
        case .syncing: "Syncing"
        }
    }

    var detail: String {
        switch self {
        case .debugging: "Adds a zip of the whole project to each project’s settings. With it, whoever looks into a fault can open the same model."
        case .fastRoom: "Shows your model in the room at up to 120 pictures a second, on a screen that has them. It counts from the next time you open the room."
        case .github: "Adds a page to these settings where you connect GitHub and open models from your repositories. You send changes back from the project’s settings."
        case .signatures: "Signs what you make with a key that only this device has, and adds a page with it to the settings."
        case .syncing: "Keeps your projects the same on every device you are signed in on, with Tau Cloud. Conversations stay on this device."
        }
    }

    private static let key = "flags"
    /// Those that are on. A flag that this version no longer has is forgotten.
    static var kept: Set<FeatureFlag> {
        get { Set((UserDefaults.standard.stringArray(forKey: key) ?? []).compactMap(FeatureFlag.init(rawValue:))) }
        set { UserDefaults.standard.set(newValue.map(\.rawValue).sorted(), forKey: key) }
    }
}
