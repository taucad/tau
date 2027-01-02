import RevZeroCore
import SwiftUI

/// What stands at the right of the model: one of its panels, a session, or the page of all sessions. It is a column of its own
/// beside the model's, with its own row of buttons at the top, level with the model's (D1110).
// CUSTOM: the system's inspector dims the model and lies over it when an iPad is upright.
struct PanelColumn: View {
    let document: ModelDocument
    let beside: RightColumn
    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        content
            .frame(width: Theme.panelWidth)
            .frame(maxHeight: .infinity)
            .background(Theme.canvas)
            // The room is dark, whatever the phone's own appearance, and so is what stands beside it.
            .environment(\.colorScheme, app.isRoomOpen ? .dark : colorScheme)
            .animation(Theme.quick, value: beside)
            .accessibilityElement(children: .contain)
            .accessibilityAction(.escape, leave)
    }

    @ViewBuilder private var content: some View {
        switch beside {
        case .nothing: EmptyView()
        case .one(let panel):
            PanelContent(panel: panel, document: document).headed { PanelTop(document: document, panel: panel) }
        case .sessions:
            if let team = app.agent.team { SessionsColumn(team: team) }
        }
    }

    /// One step, as the arrow or the cross.
    private func leave() {
        if app.isAtSessions { app.goBack() } else { app.panel = nil }
    }
}

/// The row of a panel. It follows the parts and the parameters by itself, which change with every step of a slider, so that
/// the columns are not laid out again each time.
private struct PanelTop: View {
    let document: ModelDocument
    let panel: Panel
    @Environment(AppModel.self) private var app

    var body: some View {
        let row = panelRow(beside: .one(panel: panel), wantsWhole: SmallWholeModel.isWanted(in: panel, of: document), hasParameters: !document.parameters.isEmpty)
        PanelHeader(panel.title) { app.panel = nil } actions: {
            if row.wholeModel { RoundWholeModelButton(document: document) }
            if row.resetAll {
                ResetAll(document: document) { ask in
                    RoundButton("Reset all", symbol: "arrow.counterclockwise", action: ask).opacity(document.hasChangedParameters ? 1 : 0.4)
                }
            }
        }
    }
}
