import SwiftUI

/// Everything in the zip of a project, and then the zip itself.
struct DebugZipPage: View {
    let project: UUID
    @Environment(AppModel.self) private var app
    @State private var zip: DebugZip?
    @State private var problem: String?
    @State private var isSharing = false

    var body: some View {
        Form { // NATIVE
            if let zip {
                Section {
                    ForEach(zip.rows) { LabeledContent($0.title, value: $0.value) }
                } header: {
                    Text("In the zip")
                } footer: {
                    Text("What you said, wrote and added in this project is in it word for word. Your account, how you sign in and your other projects are not.").footnote()
                }
                Section {
                    Button("Save or share zip", systemImage: "square.and.arrow.up") { isSharing = true }
                        // NATIVE: the system's own sheet, which can also save it to Files.
                        .sheet(isPresented: $isSharing) { ShareSheet(file: zip.url).environment(app) }
                } footer: {
                    Text("\(Int64(zip.bytes).formatted(.byteCount(style: .file))). It leaves this device only when you share it.").footnote()
                }
            } else if let problem {
                Section {
                    Text(problem)
                    Button("Try again") { self.problem = nil }
                }
            } else {
                Section { ProgressView("Putting it together") }
            }
        }
        .page("Debug zip", isFirst: false)
        .task(id: problem == nil) {
            guard zip == nil, problem == nil else { return }
            do { zip = try await app.debugZip(of: project) } catch {
                if !Task.isCancelled { problem = "The zip could not be made. \(message(for: error))" }
            }
        }
    }
}
