import RevZeroCore
import SwiftUI

/// Puts every parameter back, once the person has said so. The button is the bar's own or a round one.
struct ResetAll<Face: View>: View {
    let document: ModelDocument
    @ViewBuilder let face: (_ ask: @escaping () -> Void) -> Face
    @State private var isAsking = false

    var body: some View {
        face { isAsking = true }
            .disabled(!document.hasChangedParameters)
            .confirmationDialog("Reset all parameters?", isPresented: $isAsking, titleVisibility: .visible) { // NATIVE
                Button("Reset all", role: .destructive, action: document.resetParameters)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Every value goes back to what the model was made with.")
            }
    }
}

/// Parameters, parts, the conversation, the history or the bench.
struct PanelContent: View {
    let panel: Panel
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        Group {
            switch panel {
            case .parameters: ParametersPanel(document: document).disabled(document.isFixed)
            case .parts where document.about.isAssembly || !document.about.hasOutline && document.scene?.build.parts.isEmpty == false: AssemblyPanel(document: document).disabled(document.isFixed)
            case .parts: PartsPanel(document: document).disabled(document.isFixed)
            case .conversation: ConversationPanel(document: document)
            case .history: HistoryPanel(document: document)
            case .bench: BenchPanel(desk: document.bench)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: Bindable(app).showsThings) { ThingsPage(document: document).environment(app) }
        .sheet(isPresented: Bindable(app).showsCatalogue) { CataloguePage(document: document).environment(app) }
        .sheet(isPresented: Bindable(app).showsNeeded) { NeededPage(document: document).environment(app) }
        .onDisappear { (app.showsThings, app.showsCatalogue, app.showsNeeded) = (false, false, false) }
    }
}

nonisolated struct ExportedFile: Identifiable, Sendable {
    let url: URL
    var id: URL { url }

    /// Some models are many megabytes, and the screen goes on meanwhile.
    @concurrent static func write(data: Data, name: String, format: ExportFormat) async throws -> ExportedFile {
        let kind = switch format {
        case .stl: "stl"
        case .threeMf: "3mf"
        case .obj: "obj"
        case .step: "step"
        case .dxf: "dxf"
        case .usdz: "usdz"
        case .mjcf: "xml"
        }
        return try await write(data, name: name, kind: kind)
    }

    @concurrent static func write(_ data: Data, name: String, kind: String) async throws -> ExportedFile {
        let url = URL.temporaryDirectory.appending(path: "\(safe(name)).\(kind)")
        try data.write(to: url, options: .atomic)
        return ExportedFile(url: url)
    }

    /// A project's name as that of a file.
    static func safe(_ name: String) -> String {
        let safe = name.replacing(/[^\p{L}\p{N} _-]/, with: "").trimmingCharacters(in: .whitespaces)
        return safe.isEmpty ? "Model" : safe
    }
}
