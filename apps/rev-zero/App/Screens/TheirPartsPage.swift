import RevZeroCore
import SwiftUI

/// Where there are parts beside the catalogue: in the person's other projects, and at a link that they paste.
struct OtherPartsPage: View {
    let document: ModelDocument
    let open: (PartsOrigin) -> Void
    @Environment(AppModel.self) private var app
    /// `nil` until they were looked for.
    @State private var projects: [ProjectWithParts]?
    @State private var link = ""
    @State private var problem: String?

    var body: some View {
        List { // NATIVE
            Section {
                ForEach(projects ?? []) { row($0) }
                if let projects, let words = partsProjectsSaid(hasAny: !projects.isEmpty, hasAway: !app.elsewhere.isEmpty) {
                    Text(words).styled(.words, .back).listRowBackground(Color.clear)
                }
            } header: { Text("Your projects").systemWords(on: .page, as: .detail) }
            Section { paste } header: { Text("At a link").systemWords(on: .page, as: .detail) } footer: {
                if let problem { Text(problem).footnote() }
            }
        }
        .page("From your projects", isFirst: false)
        .task { projects = await app.projectsWithParts(besides: document.id) }
    }

    private func row(_ one: ProjectWithParts) -> some View {
        Button { open(.project(one.id)) } label: {
            HStack(spacing: Theme.gap) {
                StillOfProject(id: one.id)
                VStack(alignment: .leading, spacing: 1) {
                    Text(one.project.name).styled(.name)
                    Text(one.parts).styled(.detail)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").mark(beside: .name)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Shows its parts")
        .listRowBackground(Theme.card)
    }

    private var paste: some View {
        HStack(spacing: Theme.gap) {
            TextField("Link to a project", text: $link, prompt: Text("Paste a link to a project"))
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif
                .submitLabel(.go)
                .onSubmit { follow(isAsked: true) }
                // A link comes in one piece, and then there is nothing more to say.
                .onChange(of: link) { before, now in if now.count > before.count + 1 { follow(isAsked: false) } else { problem = nil } }
            Button { follow(isAsked: true) } label: {
                Image(systemName: "arrow.right.circle.fill").mark(beside: .heading).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
            }
            .buttonStyle(.borderless)
            .disabled(link.isEmpty)
            .accessibilityLabel("Show the parts at this link")
        }
        .listRowBackground(Theme.card)
    }

    private func follow(isAsked: Bool) {
        let here = app.projects.filter { $0.id != document.id && app.elsewhere[$0.id] == nil }
        switch partsLead(text: link, open: TauPlace.id(of: document.project), here: here.map { TauPlace.id(of: $0) }) {
        case .nowhere(let words):
            problem = words
            if isAsked { AccessibilityNotification.Announcement(words).post() }
        case .here(let name):
            guard let project = here.first(where: { TauPlace.id(of: $0) == name }) else { return }
            (link, problem) = ("", nil)
            open(.project(project.id))
        case .link(let found):
            (link, problem) = ("", nil)
            open(.link(found))
        }
    }
}

/// A small picture of a project.
private struct StillOfProject: View {
    let id: UUID
    @Environment(AppModel.self) private var app
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image { Image(uiImage: image).resizable().scaledToFit() } else { Image(systemName: "cube").placeholder(in: Theme.picture) }
        }
        .frame(width: Theme.picture, height: Theme.picture)
        .accessibilityHidden(true)
        .task(id: id) { image = await StillPicture.picture(of: .project(id), in: app) }
    }
}

/// The parts that another project has. The plus puts one beside the model, with whatever it is made of. When the two projects do not
/// fit together the row says so, with a button for each way out.
struct TheirPartsPage: View {
    let document: ModelDocument
    let origin: PartsOrigin
    /// Called once a part is there.
    let done: () -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var theirs: TheirParts?
    @State private var goods: PartsGoods?
    /// Why nothing can be seen.
    @State private var lost: String?
    @State private var attempt = 0
    /// The part that is on its way.
    @State private var coming: String?
    @State private var clash: Clash?

    private struct Clash {
        let part: String
        let isUpdate: Bool
        let said: PartsClash
    }

    var body: some View {
        List { // NATIVE
            if let goods {
                Section {
                    ForEach(goods.parts, id: \.tile.part, content: row)
                    if let empty = goods.empty { Text(empty).styled(.words, .back).listRowBackground(Color.clear) }
                }
            }
        }
        .page(title, isFirst: false)
        .overlay { if goods == nil { waiting } }
        .task(id: attempt) { if goods == nil { await look() } }
    }

    private var title: String {
        if case .project(let id) = origin, let project = app.project(id) { return project.name }
        return theirs?.name ?? "At a link"
    }

    @ViewBuilder private var waiting: some View {
        if let lost {
            ContentUnavailableView { // NATIVE
                Label("No parts to see", systemImage: "shippingbox")
            } description: {
                Text(lost)
            } actions: {
                Button("Try again") {
                    self.lost = nil
                    attempt += 1
                }
            }
        } else {
            VStack(spacing: Theme.gap) {
                ProgressView()
                Text("Looking for its parts").styled(.words, .back)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func look() async {
        do {
            let found = switch origin {
            case .project(let id):
                if let project = app.filed(id) { TheirParts(try await app.partsSource(of: project), of: project) } else { throw LinkError.missing }
            case .link(let link): try await app.links.parts(of: link, in: app)
            }
            try Task.checkCancellation()
            theirs = found
            await read(found)
            #if DEBUG
            if let part = Demo.tapped, let one = goods?.parts.first(where: { $0.tile.part == part }) {
                Demo.tapped = nil
                bring(one, isUpdate: false)
            }
            #endif
        } catch {
            guard !Task.isCancelled else { return }
            lost = TheirParts.words(for: error, at: origin)
        }
    }

    /// Whether one that is here was changed there since shows only once its files are here as well.
    private func read(_ theirs: TheirParts) async {
        let first = await document.goods(of: theirs.source)
        let held = (first?.parts ?? []).filter { $0.goods == .held || $0.goods == .newer }.map(\.tile.part)
        guard !theirs.isWhole, !held.isEmpty, (try? await theirs.fetch(held)) != nil else { return goods = first }
        goods = await document.goods(of: theirs.source)
    }

    // MARK: - One part

    private func row(_ one: PartsGood) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: Theme.gap) {
                PartPicture(part: one.tile.part, kind: one.tile.kind)
                VStack(alignment: .leading, spacing: 1) {
                    Text(one.tile.title).styled(.name)
                    Text(one.tile.detail).styled(.detail).lineLimit(textSize.isAccessibilitySize ? nil : 2)
                    if let note = one.note { Text(note).styled(.detail) }
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
                if one.goods != .unfit { plus(one) }
            }
            if one.goods == .newer {
                Button("Update") { bring(one, isUpdate: true) }
                    .buttonStyle(.bordered) // NATIVE
                    .frame(minHeight: Theme.target)
                    .accessibilityLabel("Update \(one.tile.title)")
            }
            if let clash, clash.part == one.tile.part { trouble(clash, of: one) }
        }
        .disabled(coming != nil)
        .listRowBackground(Theme.card)
    }

    private func plus(_ one: PartsGood) -> some View {
        Button { bring(one, isUpdate: false) } label: {
            ZStack {
                if coming == one.tile.part { ProgressView() } else { Image(systemName: "plus.circle.fill").mark(beside: .heading) }
            }
            .frame(width: Theme.target, height: Theme.target)
            .contentShape(.rect)
        }
        // Each button of a row answers to its own tap, where a list would give the row's to all of them.
        .buttonStyle(.borderless)
        .accessibilityLabel("Add \(one.tile.title)")
        .accessibilityHint("Puts one beside the model")
    }

    private func trouble(_ clash: Clash, of one: PartsGood) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill").warningSign(beside: .detail).accessibilityHidden(true)
                Text(clash.said.words).styled(.detail).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(clash.said.ways, id: \.self) { way in
                VStack(alignment: .leading, spacing: 4) {
                    Text(way.words).styled(.detail).fixedSize(horizontal: false, vertical: true)
                    if way.tap != .nothing {
                        Button(way.title) { take(way, for: one, isUpdate: clash.isUpdate) }
                            .buttonStyle(.bordered) // NATIVE
                            .frame(minHeight: Theme.target)
                            .accessibilityHint(way.words)
                    }
                }
            }
        }
    }

    private func take(_ way: PartsWay, for one: PartsGood, isUpdate: Bool) {
        switch way.tap {
        case .adds: bring(one, isUpdate: isUpdate, by: way.remedy)
        case .opens:
            guard let id = theirs?.project, let project = app.project(id) else { return }
            done()
            Task { do { try await app.open(project) } catch { app.problem = message(for: error) } }
        case .nothing: break
        }
    }

    private func bring(_ one: PartsGood, isUpdate: Bool, by way: PartsRemedy? = nil) {
        guard let theirs else { return }
        let part = one.tile.part
        (coming, clash) = (part, nil)
        Task {
            let said = await brought(PartsBringing(source: theirs.source, part: part, way: way, isNear: theirs.project != nil), one, from: theirs, isUpdate: isUpdate)
            if let said {
                clash = Clash(part: part, isUpdate: isUpdate, said: said)
                AccessibilityNotification.Announcement(said.words).post()
            } else if isUpdate {
                await read(theirs)
            }
            coming = nil
            if said == nil, !isUpdate { done() }
        }
    }

    private func brought(_ bringing: PartsBringing, _ one: PartsGood, from theirs: TheirParts, isUpdate: Bool) async -> PartsClash? {
        // What is here stays as it is until somebody updates it.
        if !isUpdate, one.goods != .new { return await document.add(held: bringing.part, named: one.tile.title) }
        do {
            var parts = [bringing.part]
            if case .takeTogether(let together) = bringing.way { parts = together }
            try await theirs.fetch(parts)
        } catch { return PartsClash(words: TheirParts.words(for: error, at: origin), ways: []) }
        return isUpdate ? await document.update(bringing) : await document.add(bringing, named: one.tile.title)
    }
}
