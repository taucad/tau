import QuickLook
import RevZeroCore
import SwiftUI

/// The reports of a project, or one of them, on top of what is open.
struct ReportsSheet: View {
    let place: ReportsInSight
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if let shown = place.shown { ShownArtifactPage(shown: shown) } else if let name = place.name { WrittenReportPage(project: place.project, name: name) } else { ReportsPage(project: place.project) }
            }
            .closes { dismiss() }
        }
        .problemAlert()
    }
}

/// Every report of a project, the newest first.
struct ReportsPage: View {
    let project: UUID
    @Environment(AppModel.self) private var app
    @State private var reports: [WrittenReport]?

    var body: some View {
        Filled(
            pageFill(rows: UInt32(clamping: reports?.count ?? 0), isLooking: reports == nil),
            or: Vacancy("No reports yet", symbol: "doc.richtext", words: "Ask the assistant to write one: what a shop needs to know, or what it found out about the model.")
        ) { rows }
        .page("Reports")
        .task(id: app.reportChanges) { reports = await app.store.reports(of: project) }
    }

    private var rows: some View {
        Form { // NATIVE
            ForEach(reports ?? []) { report in
                NavigationLink { WrittenReportPage(project: project, name: report.name, isFirst: false) } label: {
                    HStack(spacing: Theme.gap) {
                        ReportCover(file: report.pictures.first?.file, side: 128)
                            .frame(width: 56, height: 56)
                            .clipShape(.rect(cornerRadius: Theme.rowRadius))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(report.title)
                            Text(report.written, format: .dateTime.day().month().year()).styled(.detail)
                        }
                    }
                }
            }
        }
    }
}

/// One report: its pictures, its PDF, what is handed over with it, and who can see it.
struct WrittenReportPage: View {
    let project: UUID
    let name: String
    /// Whether there is no page before it to go back to.
    var isFirst = true
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var report: WrittenReport?
    @State private var isRead = false
    @State private var opened: URL?
    @State private var isRemoving = false

    var body: some View {
        Filled(pageFill(rows: report == nil ? 0 : 1, isLooking: !isRead), or: Vacancy("This report is gone", symbol: "doc.richtext")) { rows }
        .page(report?.title ?? "Report", isFirst: isFirst)
        // NATIVE: pictures as large as the screen, one after the other, and the PDF.
        .quickLookPreview($opened, in: opened == report?.pdf ? [report?.pdf].compactMap(\.self) : report?.pictures.map(\.file) ?? [])
        .task(id: app.reportChanges) {
            report = await app.store.reports(of: project).first { $0.name == name }
            isRead = true
        }
    }

    private var rows: some View {
        Form { // NATIVE
            if let report {
                if !report.pictures.isEmpty {
                    Section { ReportPictures(pictures: report.pictures) { opened = $0 } }
                        .listRowInsets(EdgeInsets())
                }
                Section {
                    Button { opened = report.pdf } label: { Label("Read the report", systemImage: "doc.richtext").contentShape(.rect) }
                    ShareLink(item: report.pdf) { Label("Share as a PDF", systemImage: "square.and.arrow.up") } // NATIVE
                        .dragsOut(report.pdf)
                } footer: {
                    Text("Written \(report.written.formatted(date: .long, time: .omitted)).").footnote()
                }
                if let project = app.project(project) {
                    ReportLinkSection(report: report, project: project)
                    ArtifactPlaceSection(name: project.name, project: project)
                }
                if !report.files.isEmpty {
                    Section("Files with it") {
                        ForEach(report.files, id: \.self) { file in
                            ShareLink(item: file) { Label(file.lastPathComponent, systemImage: "shippingbox").lineLimit(1).truncationMode(.middle) }
                                .dragsOut(file)
                        }
                    }
                }
                Section {
                    Button("Delete report", role: .destructive) { isRemoving = true }
                        .confirmationDialog("Delete “\(report.title)”?", isPresented: $isRemoving, titleVisibility: .visible) { // NATIVE
                            Button("Delete report", role: .destructive) { remove(report) }
                        } message: {
                            Text("A link to it stops working. Earlier versions of the project still have the report.")
                        }
                }
            }
        }
    }

    private func remove(_ report: WrittenReport) {
        guard let project = app.project(project) else { return }
        Task {
            do {
                try await app.remove(report, from: project)
                dismiss()
            } catch { app.problem = message(for: error) }
        }
    }
}

/// The pictures of a report, one at a time. A swipe or a button goes on, and a tap shows it as large as the screen.
private struct ReportPictures: View {
    let pictures: [WrittenReport.Picture]
    let open: (URL) -> Void
    @State private var shown: URL?

    private var place: Int { pictures.firstIndex { $0.file == shown } ?? 0 }

    var body: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            TabView(selection: Binding(get: { shown ?? pictures.first?.file }, set: { shown = $0 })) { // NATIVE
                ForEach(pictures) { large($0).tag(Optional($0.file)) }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .aspectRatio(1, contentMode: .fit)
            .frame(maxHeight: 420)
            #else
            // A Mac has no pages to swipe through. The buttons below go on.
            large(pictures[place]).id(pictures[place].file).aspectRatio(1, contentMode: .fit).frame(maxHeight: 420)
            #endif
            HStack(spacing: Theme.gap) {
                if pictures.count > 1 { step("Previous picture", "chevron.left", by: -1) }
                VStack(spacing: 2) {
                    if !pictures[place].caption.isEmpty { Text(pictures[place].caption).multilineTextAlignment(.center) }
                    if pictures.count > 1 { Text("\(place + 1) of \(pictures.count)").styled(.detail) }
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .combine)
                if pictures.count > 1 { step("Next picture", "chevron.right", by: 1) }
            }
            .padding(.horizontal, Theme.pad)
            .padding(.vertical, Theme.gap)
        }
    }

    private func large(_ picture: WrittenReport.Picture) -> some View {
        Button { open(picture.file) } label: { ReportCover(file: picture.file, side: 1_200) }
            .buttonStyle(.plain)
            .accessibilityLabel(picture.caption.isEmpty ? "Picture" : picture.caption)
            .accessibilityHint("Shows it larger")
    }

    private func step(_ title: String, _ symbol: String, by step: Int) -> some View {
        Button { withAnimation(Theme.quick) { shown = pictures[place + step].file } } label: {
            Image(systemName: symbol).symbol(in: Theme.target).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!pictures.indices.contains(place + step))
        .accessibilityLabel(title)
    }
}

/// A picture of a report, read and made small away from the screen's own work.
struct ReportCover: View {
    let file: URL?
    let side: CGFloat
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Theme.fill
            if let image { Image(uiImage: image).resizable().scaledToFit() } else if file == nil { Image(systemName: "doc.richtext").placeholder(in: 40) }
        }
        .task(id: file) {
            guard let file else { return }
            image = await UIImage(contentsOfFile: file.path(percentEncoded: false))?.byPreparingThumbnail(ofSize: CGSize(width: side, height: side))
        }
    }
}

/// Who can see a report: only who can open the project, until the person lets anyone with the link see it.
private struct ReportLinkSection: View {
    let report: WrittenReport
    let project: Project
    @Environment(AppModel.self) private var app
    @State private var shown: CloudArtifact?
    /// The link still shows what the report said before it was written again.
    @State private var isOlder = false
    @State private var isLooking = true
    @State private var isAtWork = false
    @State private var problem: String?

    var body: some View {
        let way = app.linkWay(of: project)
        Section {
            switch way {
            case .ready:
                Toggle(isOn: Binding(get: { shown?.link != nil }, set: { share($0) })) {
                    HStack {
                        Text("Anyone with the link")
                        Spacer()
                        if isLooking || isAtWork { Wheel().accessibilityLabel(isLooking ? "Looking who can see it" : "Changing who can see it") }
                    }
                }
                .tint(Theme.switchOn)
                .disabled(isLooking || isAtWork)
                if let link = shown?.link {
                    ShareLink("Share the link", item: link) // NATIVE
                    if isOlder { Button("Show the newest version") { share(true) }.disabled(isAtWork) }
                }
                if let problem { Text(problem).styled(.words, .back) }
            case .signIn: SignInButton().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
            case .syncing: Button("Turn on syncing") { app.turn(.syncing, on: true) }
            case .elsewhere: EmptyView()
            }
        } header: {
            Text("Link")
        } footer: {
            Text(hint(way)).footnote()
        }
        .task(id: "\(way) \(app.reportChanges)") {
            guard way == .ready else { return }
            defer { isLooking = false }
            do {
                let found = try await app.artifact(of: report, in: project)
                isOlder = if let found { await app.isNewest(found, of: report, in: project) == false } else { false }
                (shown, problem) = (found, nil)
            } catch { if !Task.isCancelled { problem = message(for: error) } }
        }
    }

    private func hint(_ way: ReportLink) -> String {
        switch way {
        case .ready where shown?.link == nil: "Only you, and people the project is shared with in Tau, can see this report."
        case .ready where isOlder: "The link shows an earlier version of this report."
        case .ready: "The link shows this report and its files, without signing in, and nothing else of the project. Turn it off and the link stops working for good."
        case .signIn: "Sign in to share this report as a link."
        case .syncing: "A link needs the project in Tau Cloud. Syncing keeps your projects there and the same on all your devices."
        case .elsewhere: "This project is not kept in Tau Cloud, so there is no link. Share the PDF instead."
        }
    }

    private func share(_ isShared: Bool) {
        guard !isAtWork else { return }
        isAtWork = true
        Task {
            defer { isAtWork = false }
            do {
                (shown, problem) = (try await isShared ? app.share(report, of: project) : app.takeBack(report, of: project), nil)
                isOlder = false
                app.reportsChanged()
            } catch { problem = message(for: error) }
        }
    }
}
