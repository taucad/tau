---
title: 'Embedding Tau in a Swift app'
description: 'Draft contract for an official Swift package (TauKit), the published offline embed bundle and the tau-host/1 wire protocol. Proposed; nothing here ships yet.'
status: draft
created: '2026-12-17'
updated: '2026-12-17'
related:
  - docs/research/swift-embedding-api.md
  - docs/architecture/runtime-topology.md
  - docs/policy/library-api-policy.md
---

# Embedding Tau in a Swift app

## Status

**Proposed. Nothing on this page ships.** It is the draft of a contract, written so that it can be reviewed in a pull request. The [research document](../research/swift-embedding-api.md) owns the options, the scores, the open questions and the owner's rulings, and its API guide holds the compiled sketches this page quotes. When the protocol ships, this page becomes its normative specification and loses this section.

## Why

Tau runs in a Swift app only inside a web view, and nothing between `@taucad/runtime` and that web view is published. The first native integration (a macOS SwiftUI app on the tscircuit kernel, `0.1.0-beta.10`) wrote about 2,700 lines of TypeScript and CSS and a Swift bridge before its first feature. Each of its steps is something every native host would repeat.

## Before and after

### Before: 15 steps

| #   | The app's developer                                                                                                         | Because                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Adds Node 22 and npm to the Mac and to CI                                                                                   | Nothing prebuilt is published; a Swift app builds a web bundle                                                                        |
| 2   | Creates a web project and pins five `@taucad` packages to one exact beta, with the viewer's prerelease peers                | The packages release as one fixed group                                                                                               |
| 3   | Writes the runtime definition and worker entry; sets esbuild's acquisition to `'locked'` and tscircuit's parts to `'local'` | The defaults fetch from the network                                                                                                   |
| 4   | Patches `tauRuntime()` for Vite 8 and hand-maintains `optimizeDeps` lists                                                   | The plugin throws on virtual module ids ([source](../../packages/runtime/src/vite/runtime-ssr-assets.vite-plugin.ts))                 |
| 5   | Makes the build relocatable: `base: './'`, ES module workers, no service worker                                             | The bundle is served from a custom URL scheme                                                                                         |
| 6   | Finds the Content Security Policy by trial: `'unsafe-eval'`, `'wasm-unsafe-eval'`, `blob:` scripts and workers              | An embind build calls `new Function`; esbuild output runs through `import(blob:)`                                                     |
| 7   | Designs a bridge protocol: envelopes, ids, error codes, cancellation, event sequencing                                      | Tau has no contract between a native host and a bundle                                                                                |
| 8   | Writes a document registry over `createRuntimeClient` (545 lines)                                                           | `useRuntime` follows one view and drops issue locations                                                                               |
| 9   | Evaluates a throwaway model at startup                                                                                      | The capabilities manifest does not declare a kernel's views and exports ([source](../../packages/runtime/src/types/runtime.types.ts)) |
| 10  | Writes a one-shot render over a view subscription                                                                           | A view is a live subscription; one artifact as data needs a wrapper                                                                   |
| 11  | Builds the surface: panes, layout, an SVG view with pan and zoom, the model viewer                                          | Only the 3D viewer is a published component                                                                                           |
| 12  | Rebuilds the code editor from CodeMirror 6 and copies Tau's highlighter                                                     | `@taucad/editor-ui` and `@taucad/grammars` are private                                                                                |
| 13  | In Swift: a `WKWebView`, a URL scheme handler with a MIME table, a message handler                                          | `file://` blocks module scripts and workers                                                                                           |
| 14  | In Swift: handshake, timeouts, a watchdog, crash recovery with document replay, typed errors                                | A web view can die or hang at any time                                                                                                |
| 15  | Wires the build: `npm ci`, an Xcode copy phase, a headless check of a 53 MB bundle                                          | Nothing upstream proves a bundle works offline in a web view                                                                          |

### After: 3 steps

| #   | The app's developer                                  | Replaces           |
| --- | ---------------------------------------------------- | ------------------ |
| 1   | Adds the Swift package, product `TauKit`             | 1 to 6 and 15      |
| 2   | Creates a `TauRuntime()` and opens the source files  | 7 to 10, 13 and 14 |
| 3   | Places `TauView` and `TauEditor` in a SwiftUI layout | 11 and 12          |

```swift
import SwiftUI
import TauKit

struct CircuitPane: View {
    @State private var tau = TauRuntime()
    @State private var document: TauDocument?
    let source: String

    var body: some View {
        HSplitView {
            TauView(document, view: "schematic")
            TauEditor(document)
        }
        .task { document = try? await tau.open(.file("main.tsx", source)) }
    }
}
```

No Node, no web project, no bridge code. Upgrading is raising the package version: the bundle, the protocol and the Swift surface are one release.

## Contract

1. A `TauRuntime` owns one engine: Tau's prebuilt offline web bundle, shipped with the package, in a web view the package creates, loads, watches and recovers. An app never touches the web view, the bundle or the protocol.
2. A `TauDocument` is a set of source files open in that runtime. Its status, issues, views, exports and parameters are observable state. A source that does not evaluate is state, never a thrown error.
3. `TauView` and `TauEditor` are SwiftUI views of one document. The app lays them out with SwiftUI, and they take their theme (colour scheme, accent colour, text size, Reduce Motion) from the environment.
4. Everything that can fail is `async throws(TauError)`. Every `TauError` has a stable string code and names its recovery. What the user typed arrives as an `AsyncSequence`.
5. The package and the bundle speak `tau-host/1`. The bundle declares its kernels, views and exports in a manifest, so a host knows them before any document is evaluated.
6. TauKit names no kernel. View and export ids are open typed strings that the manifest and each document declare.

## Swift surface (first release)

Abridged from the guide's compiled sketch; argument labels and types are as proposed there.

```swift
@MainActor @Observable
public final class TauRuntime {
    public init(configuration: Configuration = Configuration())
    public var state: State { get }                 // .idle, .starting, .ready(Info), .recovering(attempt:), .failed(TauError)
    public func start() async throws(TauError)      // optional preload; `open` starts the engine on first use
    public func open(_ source: TauSource, parameters: [String: JSONValue] = [:]) async throws(TauError) -> TauDocument
    public func restart() async throws(TauError)
    public var log: AsyncStream<LogEntry> { get }
}

@MainActor @Observable
public final class TauDocument: Identifiable {
    public var source: TauSource { get }            // always the latest text, editor edits included
    public var status: Status { get }               // .evaluating, .ready, .error, .closed
    public var issues: [TauIssue] { get }           // severity, message, code, file, line, column
    public var views: [ViewOffer] { get }
    public var exports: [ExportOffer] { get }
    public var parameters: TauParameters { get }    // JSON Schema, defaults, values

    public func settled() async -> Status
    public func update(files: [String: String] = [:], parameters: [String: JSONValue]? = nil) async throws(TauError)
    public func render(_ view: TauViewID) async throws(TauError) -> TauFile
    public func export(_ export: TauExportID) async throws(TauError) -> [TauFile]
    public func reveal(_ location: TauIssue.Location)
    public func close()
    public var edits: AsyncStream<Edit> { get }
}

public struct TauView: View   { public init(_ document: TauDocument?, view: TauViewID? = nil) }
public struct TauEditor: View { public init(_ document: TauDocument?, file: String? = nil, isEditable: Bool = true) }
```

Values: `TauSource` (`.file`, `.files(_:entry:)`), `TauViewID` and `TauExportID` (string-literal typed ids), `TauFile` (name, MIME type, data), `TauIssue`, `TauParameters`, `JSONValue`.

| Capability                 | Call                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------- |
| Open a document from files | `tau.open(.files(["main.tsx": a, "lib/divider.tsx": b], entry: "main.tsx"))`        |
| Select a kernel view       | `TauView(document, view: "schematic")`; `document.views` lists what is offered      |
| Parameters                 | `document.parameters`; `document.update(parameters: ["resistance": 4700])`          |
| Export, or a view as data  | `document.export("circuit")`; `document.render("schematic").text`                   |
| Events and diagnostics     | `document.status`, `document.issues`, `document.edits`, `tau.state`, `tau.log`      |
| Editor                     | `TauEditor(document)`; `document.update(files:)`; `document.reveal(issue.location)` |
| Theme                      | The SwiftUI environment: `.environment(\.colorScheme, .dark)`, `.tint(_:)`          |

## Failures

| Code                | When                                                                 | Recovery                                                            |
| ------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `START_TIMEOUT`     | The engine did not report ready in time                              | `restart()`; `tau.log` has what the page printed                    |
| `ENGINE_TERMINATED` | The web process died with this call in flight                        | Retry; the runtime is already reopening every document              |
| `CRASH_LOOP`        | The engine died three times within a minute                          | Offer a reload that calls `restart()`                               |
| `DOCUMENT_CLOSED`   | A call on a document after `close()`                                 | Open the source again                                               |
| `VIEW_UNKNOWN`      | A view the document's kernel does not offer                          | The message lists the offered ids; a `TauView` draws it in place    |
| `EXPORT_UNKNOWN`    | An export the document's kernel does not offer                       | The message lists the offered ids                                   |
| `EXPORT_FAILED`     | The export, or the evaluation it needed, failed in the user's source | Show the attached issues; each has a location `reveal` accepts      |
| `TIMEOUT`           | A request ran longer than the configured limit                       | Retry or raise the limit; the operation was cancelled in the engine |
| `CANCELLED`         | The Swift task was cancelled                                         | None                                                                |

## Wire protocol: `tau-host/1`

Every message is one JSON string in one of four shapes, in both directions:

```ts
type Envelope =
  | { protocol: 1; kind: 'request'; id: string; method: string; params: unknown }
  | { protocol: 1; kind: 'response'; id: string; ok: true; result: unknown }
  | {
      protocol: 1;
      kind: 'response';
      id: string;
      ok: false;
      error: { code: string; message: string; issues?: Issue[]; retryable?: boolean };
    }
  | { protocol: 1; kind: 'event'; sequence: number; name: string; payload: unknown };
```

The bundle has two page roles. One **engine page** per runtime owns the worker and every document and draws nothing. One **surface page** per `TauView` or `TauEditor` draws one pane and holds no runtime; the host passes it the artifact the engine rendered.

| Page    | Methods                                                                                                                                                               | Events                                                                         |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Engine  | `runtime.describe`, `runtime.ping`, `document.open`, `document.update`, `document.status`, `document.render`, `document.export`, `document.close`, `operation.cancel` | `ready` (the manifest), `document.status`, `document.rendered`, `log`, `fault` |
| Surface | `surface.show`, `surface.setAppearance`, `editor.reveal`                                                                                                              | `ready`, `editor.changed`, `log`, `fault`                                      |

Unknown event names and unknown fields are ignored. Additions within `protocol: 1` are additive only.

## Bundle and manifest

`@taucad/embed` publishes the prebuilt standard bundle and `@taucad/embed/protocol` (types and schemas). The bundle runs offline, from relative URLs, under a Content Security Policy that Tau owns and tests. `tau-bundle.json` sits beside the pages and is repeated in the engine's `ready` event:

```json
{
  "name": "tau-embed",
  "version": "0.1.0",
  "tau": "0.1.0",
  "protocol": 1,
  "pages": { "engine": "engine.html", "surface": "surface.html" },
  "kernels": [
    {
      "id": "tscircuit",
      "extensions": ["tsx", "jsx"],
      "views": [{ "id": "schematic", "title": "Schematic", "mimeType": "image/svg+xml" }],
      "exports": [{ "id": "circuit", "title": "Circuit JSON", "mimeType": "application/json", "extension": "json" }]
    }
  ]
}
```

For the manifest to carry views and exports without a warm-up evaluation, a kernel registration in the runtime's capabilities manifest declares them. That is the one change this proposal needs in `@taucad/runtime`'s contract.

## Not in the first release

Each is an addition to the surface above, not a change to it.

- **Custom bundles**: kernels the standard bundle leaves out, and an app's own methods (`TauBundle`, `tau.call`, `createEmbed`, `defineEmbedMethod`, `tauEmbed()`).
- **Native field rendering**: an optional sibling product that draws a `@taucad/wgsl` field model on the GPU outside the web view, from `document.render("field")`.
- View and export options and instances, deleting a file, selection events, binary source files, camera control, agent and chat embedding.

## Open questions

Seven, each with options and a recommendation in the guide: one view per pane or one surface per runtime; where the Swift package lives; how the bundle reaches an app; which kernels the standard bundle contains; `TauError` as an enum or a struct; the `Tau` prefix on type names; the platforms of the first release.

## Verification

The Swift sketches behind this page type-check with `swiftc` 6.4.4 in Swift 6 mode on Linux, against stand-ins for the SwiftUI names they use, and the protocol sketch compiles against `@taucad/runtime/client`. No Apple toolchain has compiled them, and nothing here is implemented.
