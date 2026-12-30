#if DEBUG
import SwiftUI
import UIKit

/// TRIAL: how the system takes a menu's face for the way back, with the glass in four places.
enum DemoLift {
    enum Way: String, CaseIterable { case inside, outside, style, system }

    static func run(in app: AppModel) async {
        // The app's own title first, as it is on the trunk.
        await look("title")
        for way in Way.allCases {
            let screen = UIHostingController(rootView: Trial(way: way))
            screen.modalPresentationStyle = .fullScreen
            Demo.present(screen)
            try? await Task.sleep(for: .seconds(1))
            await look("bar-\(way.rawValue)")
            await look("page-\(way.rawValue)", at: CGPoint(x: 200, y: 460))
            screen.dismiss(animated: false)
            try? await Task.sleep(for: .milliseconds(500))
        }
    }

    private static var windows: [UIWindow] { UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows) }

    private static func look(_ name: String, at point: CGPoint? = nil) async {
        guard let window = windows.first(where: \.isKeyWindow) else { return }
        let point = point ?? CGPoint(x: window.bounds.midX - 40, y: 84)
        var view = window.hitTest(point, with: nil)
        var trail: [String] = []
        while let here = view {
            trail.append("\(type(of: here)) \(here.convert(here.bounds, to: window)) clips \(here.clipsToBounds)")
            let holds = here.interactions.compactMap { $0 as? UIContextMenuInteraction }
            if let interaction = holds.first {
                print("lift: \(name): \(type(of: here)) at \(here.convert(here.bounds, to: window))") // lint: allow trial
                tell(name, interaction, in: window)
                if let control = here as? UIControl { control.performPrimaryAction() } else { print("lift: \(name): no control") } // lint: allow trial
                try? await Task.sleep(for: .seconds(1.5))
                for each in windows { each.layer.speed = 0.15 }
                interaction.dismissMenu()
                for number in 0..<8 {
                    try? await Task.sleep(for: .milliseconds(350))
                    shoot("\(name)-\(number)")
                    if number == 5 { for each in windows { dump(each, 0, name) } }
                }
                for each in windows { each.layer.speed = 1 }
                try? await Task.sleep(for: .seconds(1))
                return
            }
            view = here.superview
        }
        print("lift: \(name): no menu under \(point): \(trail.joined(separator: " < "))") // lint: allow trial
    }

    private static func tell(_ name: String, _ interaction: UIContextMenuInteraction, in window: UIWindow) {
        let configuration = UIContextMenuConfiguration(identifier: nil, previewProvider: nil, actionProvider: nil)
        let delegate = interaction.delegate
        for (what, preview) in [
            ("up", delegate?.contextMenuInteraction?(interaction, configuration: configuration, highlightPreviewForItemWithIdentifier: configuration.identifier)),
            ("back", delegate?.contextMenuInteraction?(interaction, configuration: configuration, dismissalPreviewForItemWithIdentifier: configuration.identifier)),
        ] {
            guard let preview = preview ?? nil else { print("lift: \(name): \(what): the system's own"); continue } // lint: allow trial
            print("lift: \(name): \(what): \(type(of: preview.view)) \(preview.view.bounds) size \(preview.size) path \(preview.parameters.visiblePath?.bounds.debugDescription ?? "none") shadow \(preview.parameters.shadowPath?.bounds.debugDescription ?? "none") ground \(preview.parameters.backgroundColor?.description ?? "none")") // lint: allow trial
        }
    }

    private static func dump(_ view: UIView, _ depth: Int, _ name: String) {
        guard depth < 40, !view.isHidden else { return }
        let shown = view.layer.presentation()?.frame ?? view.frame
        if shown.height < 120 || view is UIWindow {
            print("tree: \(name): \(String(repeating: " ", count: depth))\(type(of: view)) \(Int(shown.minX)),\(Int(shown.minY)) \(Int(shown.width))x\(Int(shown.height)) a\(view.alpha) c\(view.clipsToBounds) m\(view.layer.mask != nil) r\(view.layer.cornerRadius)") // lint: allow trial
        }
        for each in view.subviews { dump(each, depth + 1, name) }
    }

    private static func shoot(_ name: String) {
        guard let window = windows.first(where: \.isKeyWindow) else { return }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let picture = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            for each in windows { each.drawHierarchy(in: each.bounds, afterScreenUpdates: false) }
        }
        try? picture.jpegData(compressionQuality: 0.8)?.write(to: .documentsDirectory.appending(path: "lift-\(name).jpg"))
    }

    private struct Trial: View {
        let way: Way
        var body: some View {
            NavigationStack {
                ZStack {
                    Theme.canvas.ignoresSafeArea()
                    VStack { face.position(x: 200, y: 340) }
                }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { Button("Side", systemImage: "sidebar.left") {} }
                    ToolbarItem(placement: .principal) { face }
                    ToolbarItemGroup(placement: .topBarTrailing) { Button("Undo", systemImage: "arrow.uturn.backward") {} }
                }
                .toolbarTitleDisplayMode(.inline)
            }
        }

        private var words: some View {
            HStack(spacing: 6) {
                Text("Toy car").styled(.title).lineLimit(1)
                Image(systemName: "chevron.down").mark(beside: .detail)
            }
            .surface(.bar)
        }

        @ViewBuilder private var items: some View {
            Toggle("Lines on edges", isOn: .constant(true))
            Button("Rename", systemImage: "pencil") {}
            Button("Project settings", systemImage: "gearshape") {}
        }

        @ViewBuilder private var face: some View {
            let room = words.padding(.horizontal, 12).frame(minHeight: Theme.target).contentShape(.capsule)
            switch way {
            case .inside: Menu { items } label: { words.titlePill().frame(maxWidth: 200).contentShape(.rect) }.buttonStyle(.plain)
            case .outside: Menu { items } label: { room }.buttonStyle(.plain).glassEffect(.regular.interactive(), in: .capsule)
            case .style: Menu { items } label: { room }.buttonStyle(Glassy())
            case .system: Menu { items } label: { words }.buttonStyle(.glass)
            }
        }
    }

    private struct Glassy: ButtonStyle {
        func makeBody(configuration: ButtonStyleConfiguration) -> some View {
            configuration.label.glassEffect(.regular.interactive(), in: .capsule)
        }
    }
}
#endif
