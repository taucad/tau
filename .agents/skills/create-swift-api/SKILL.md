---
name: create-swift-api
description: Designs a Swift package API with type-checked call-site sketches in a browser-viewable DX guide. Use for Swift or SwiftUI surfaces, observable state, async and typed-throws contracts, or a native host for a Tau wire protocol; compose create-api for shared review.
---

# Swift API design

Follow [create-api](../create-api/SKILL.md) and its [authoring contract](../create-api/authoring.md).
[Library API policy](../../../docs/policy/library-api-policy.md) is written for TypeScript; apply its
intent (named inputs, one concern per position, coded failures with a recovery) through Swift idioms.

- Write for the [Swift API Design Guidelines](https://www.swift.org/documentation/api-design-guidelines/).
  Changing things are `@Observable` state on a `@MainActor` reference type; failures are
  `async throws(ErrorType)` with one error type per package; discrete happenings are an
  `AsyncSequence`; inputs and results are `Sendable` values. A SwiftUI surface is a `View` that takes
  its model as an argument and reads appearance from the environment. Prefix a type only where it
  would collide with SwiftUI or Foundation (`View`, `Document`, `Error`).
- Put Swift sketches in `design/**/*.swift`. A proposed declaration has a stand-in body, labelled as
  one in the file's first comment. Use `// expect-error: <text>` immediately before a line the
  compiler must refuse. Run the common checker with `--swift <swiftc>` and record the compiler
  version; remove one expectation once to prove the compiler catches a real error.
- A Linux toolchain has no SwiftUI, AppKit, UIKit or WebKit. Guard those imports with `canImport` and
  keep compiler stand-ins for the declarations the call sites use in one `design/shared/` file that
  compiles to nothing where the real module exists. Say in the guide index which platform compiled
  the sketches, and leave the Apple-platform compile as an open verification item until it has run.
- For a native host of an existing wire feature, show the TypeScript side as compiled sketches
  against the real `@taucad/*` types, the Swift side as its mirror, and one JSON transcript.
- Swift Package Manager resolves a package from a repository root. Name the repository, the products
  and how any non-Swift payload reaches the app before the surface is approved.
