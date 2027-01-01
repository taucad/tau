#if DEBUG
import DeviceModels
import RevZeroCore
import SwiftUI

/// Models on this device in every state a row can have. No download is under way, so each state is set by hand.
extension Demo {
    static func showDeviceModels(in app: AppModel) async throws {
        guard let view else { return }
        await app.close()
        let giga: Int64 = 1_000_000_000
        // Another list of states for each photograph, because a page holds about four rows.
        switch view {
        case "device-models-arriving":
            await app.deviceModels.pose([
                record("a", .fetching, received: 420_000_000), record("b", .checking, received: 1_700_000_000),
                record("c", .paused, .asked, received: 420_000_000), record("d", .paused, .failed, received: 420_000_000),
            ], listed: [])
        case "device-models-waiting":
            await app.deviceModels.pose([
                record("a", .paused, .mobileData), record("b", .fetching, received: 420_000_000), record("c", .paused, .space, received: giga),
            ], listed: [], connection: .costly)
        case "device-models-offline":
            await app.deviceModels.pose([record("a", .fetching, received: 420_000_000)], listed: [], connection: .none)
        case "device-models-ready":
            await app.deviceModels.pose(
                [record("a", .ready), record("b", .ready), record("c", .damaged), record("d", .removing)], listed: [entry("b", revision: 2)]
            )
        case "device-models-chooser":
            await app.deviceModels.pose([record("b", .fetching, received: 420_000_000), record("c", .ready)], listed: [entry("a")])
            return await show(List { DeviceModelGroup(models: app.models.deviceModels, scope: ModelScope(app: app, project: nil), done: {}, open: { _ in }) }.navigationTitle("Select model"), in: app) // NATIVE
        default:
            await app.deviceModels.pose([], listed: [
                entry("a"), entry("b") { $0.needs.memory = 64 << 30 }, entry("c") { $0.needs.build = .max }, entry("d") { $0.needs.system = "99.0" },
            ])
        }
        await show(DeviceModelsPage(), in: app)
    }

    private static func show(_ page: some View, in app: AppModel) async {
        present(UIHostingController(rootView: NavigationStack { page.navigationBarTitleDisplayMode(.inline) }.environment(app)))
        try? await Task.sleep(for: .seconds(1))
        print("demo ready: \(view ?? "")") // lint: allow read by CI
    }

    /// Like the first model Tau lists, under names that differ.
    static func entry(_ letter: String, revision: Int = 1, change: (inout DeviceModelEntry) -> Void = { _ in }) -> DeviceModelEntry {
        let hash = String(repeating: "0", count: 64)
        var entry = DeviceModelEntry(
            id: "device-demo-\(letter)", name: "Qwen 3.5 2B \(letter.uppercased())",
            description: "The smaller download: changes sizes and makes simple shapes.", maker: "Alibaba", revision: revision,
            runtime: "mlx", tokenizer: "bpe", context: 8_192,
            chat: ChatFormat(system: ["", ""], user: ["", ""], assistant: ["", ""], stop: ["<|im_end|>"]),
            files: [.init(path: "LICENSE", bytes: 11_544, sha256: hash), .init(path: "model.safetensors", bytes: 1_742_298_912, sha256: hash)],
            needs: .init(memory: 2_576_980_378, build: 0, system: "26.0"),
            licence: .init(name: "Apache License 2.0", file: "LICENSE", notice: "Qwen3.5-2B by Alibaba Cloud. Converted to 4-bit weights for MLX by the MLX community."),
            source: "https://huggingface.co/mlx-community/Qwen3.5-2B-4bit", listed: true
        )
        change(&entry)
        return entry
    }

    private static func record(_ letter: String, _ phase: InstallPhase, _ hold: Hold = .none, received: Int64 = 0) -> ModelRecord {
        let entry = entry(letter)
        let kept: UInt32 = phase == .ready ? 2 : phase == .damaged || phase == .removing ? 0 : 1
        return ModelRecord(
            entry: entry, state: InstallState(phase: phase, hold: hold, files: 2, kept: kept, epoch: 1, failures: 0, mobileData: false),
            received: received
        )
    }
}
#endif
