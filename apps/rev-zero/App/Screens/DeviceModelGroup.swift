import SwiftUI

/// The models on this device, as a group of the model chooser. One that cannot answer stays in the list and says why.
struct DeviceModelGroup: View {
    /// As in `ModelChooser`.
    let project: UUID?
    let done: () -> Void
    /// Goes to where a model is downloaded.
    let open: (String) -> Void
    @Environment(AppModel.self) private var app

    private var own: Project? { project.flatMap { app.about($0) } }
    private var isOwn: Bool { own == nil || own?.model != nil }

    var body: some View {
        Section {
            ForEach(app.models.deviceModels) { model in
                let isApple = model.id == AppleProvider.id
                let trouble = isApple ? app.providers.apple.trouble(with: model.id) : app.deviceModels.trouble(with: model.id)
                ChoiceRow(
                    title: model.name, detail: detail(of: model, trouble: trouble), isOn: isOwn && model.id == app.models.choice(app.content.pack, in: own),
                    isPaused: trouble != nil, leads: trouble != nil && !isApple
                ) {
                    guard trouble == nil else { return open(model.id) }
                    app.choose(model.id, for: project)
                    done()
                }
                .listRowInsets(EdgeInsets())
            }
        } header: {
            Text("On this device").systemWords(on: .page, as: .detail)
        } footer: {
            Text(DeviceModelsPage.about).systemWords(on: .page, as: .detail)
        }
    }

    private func detail(of model: AssistantModel, trouble: String?) -> String? {
        guard let trouble else { return model.description }
        // What the page says of it, unless it is ready and something else is in the way.
        guard let row = app.deviceModels.row(of: model.id, about: model.description), !row.isReady else { return trouble }
        return row.words
    }
}
