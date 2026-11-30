---
title: 'Library API Policy'
description: 'Design rules for world-class JavaScript/TypeScript library APIs: factories, defineX, named operation inputs, max 3 params, naming, subpath exports, events, plugins, and lazy init.'
status: active
created: '2026-02-23'
updated: '2026-11-30'
related:
  - docs/policy/typescript-policy.md
  - docs/research/branded-ids-blueprint.md
  - docs/policy/api-evolution-policy.md
  - docs/policy/resource-cleanup-policy.md
  - docs/policy/runtime-api-policy.md
  - docs/research/typescript-overloads.md
  - docs/research/subpath-export-naming.md
  - docs/research/runtime-async-event-contract.md
---

# Library API Policy

Internal reference for designing world-class JavaScript/TypeScript library APIs. Distilled from analysis of Clerk JS, Vite, React Router, Vercel AI SDK, Stripe, and other high-DX libraries.

## Rationale

Consistent API design reduces cognitive load for consumers and plugin authors. These rules codify patterns from high-DX libraries so Tau packages feel familiar and predictable. Factory functions, flat options, and semantic naming enable discoverability without documentation. The max-3-params rule and same-concern smell tests prevent API drift that leads to placeholder parameters and inconsistent interfaces.

For versioning, stability tiers, and breaking change management, see [Version Policy](version-policy.md). For release mechanics, see [Release Policy](release-policy.md). For resource cleanup conventions (`Disposable`, `DisposableStore`, semantic cleanup names), see [Resource Cleanup Policy](resource-cleanup-policy.md). For API evolution, stability annotations, and advanced patterns, see [API Evolution Policy](api-evolution-policy.md).

## 0. Design the API Before the Implementation

A change to what a package exports, to a `defineX` contract or hook, to an operation input or outcome, to an error code, to a persisted or wire-visible name, or to an agent tool's name, schema or description starts as an **API design guide**, produced with the [`create-api`](../../.agents/skills/create-api/SKILL.md) workflow and its [TypeScript child](../../.agents/skills/create-ts-api/SKILL.md) and approved by the operator before implementation. The guide shows every audience's call site (consumer, plugin author, host, agent) as sketches that compile against Tau's real types, scores at least two options against the skill's review rubric, designs the failures, and lists the open questions. A blueprint work package that adds or reshapes an export is gated on its approved guide.

Internal refactors with no exported or agent-visible change are exempt. A rename caught in review, or a correction the policy already decides (a fourth positional parameter becoming a named input), needs no guide; a new concept does.

**Why**: The public surface is the part that is expensive to change; everything behind it is cheap. Reviewing prose about an API misses what a call site shows at a glance, and a sketch that compiles cannot describe a type that does not exist.

## 1. Factory Functions Over Classes

Use `createX()` factory functions for consumer-facing instances. Keep class internals hidden behind the returned interface.

```typescript
// CORRECT: factory returns an opaque interface
const client = createRuntimeClient({ transport });

// INCORRECT: exposing class constructors
const client = new RuntimeWorkerClient(worker, onLog); // leaks implementation
```

**Why**: Factories allow lazy initialization, hide constructor complexity, and support return-type narrowing without exposing class hierarchies.

## 2. Define Functions for Plugin Authors

Use `defineX()` functions for plugin implementation contracts. Runtime capability authoring uses `defineKernel`, `defineMiddleware`, `defineBundler`, `defineTranscoder`, `defineJobProvider`, and `defineMachine`: each returns the callable capability factory directly, and each factory call returns plain serializable metadata while carrying executable implementation through an internal non-enumerable slot owned by the worker or host runtime. Jobs and machines belong to host composition, not the CAD worker protocol. Extend the existing toolkit ABI explicitly when adding roles; never create an unversioned parallel plugin family.

`defineConfiguration` is a pure schema authoring/admission utility, not another executable capability role or a configuration client. Keep it in runtime's configuration module and focused subpaths. Job configuration is owned by its job definition; boot configuration and secrets stay host-local. A toolkit may provide several schema-bearing job kinds without introducing a generic `invoke` interface or redundant solver authoring primitive.

```typescript
export const myKernel = defineKernel({
  id: 'my-kernel',
  extensions: ['mycad'],
  name: 'MyKernel',
  version: '1.0.0',
  views: {},
  exports: {},
  async initialize(options, services) { ... },
  async resolve(input, services, context) { ... },
  async describe(input, services, context) { ... },
  async evaluate(input, services, context) { ... },
});
```

Do not create a second public wrapper helper for the same concern. A split between a lifecycle definition helper and a separate plugin wrapper helper forces authors to repeat IDs, schemas, extension metadata, and implementation wiring across files. If the public artifact is a plugin factory, the `defineX()` helper should create that factory in one step.

**Why**: `defineX` is a well-known pattern (Vite's `defineConfig`, Nuxt's `defineNuxtConfig`) that signals "this is a configuration/plugin definition" and enables full type inference on the generic context parameter. Returning the runtime plugin factory directly keeps authoring single-source-of-truth while preserving plain metadata for runtime composition.

## 3. Flat Options with Sensible Defaults

Prefer flat option objects over deeply nested configuration. Use optional fields with defaults, not required nested objects.

```typescript
import { replicadKernel } from '@taucad/replicad';

// CORRECT: flat, obvious defaults
replicadKernel({ wasm: 'single', withSourceMapping: true });

// INCORRECT: deeply nested, hard to read
replicadKernel({
  options: {
    exceptions: { enabled: true },
    mesh: { tolerances: { linear: 0.1 } },
  },
});
```

## 4. Parameter Design

Maximum **3 positional parameters**. Prefer fewer. Each positional parameter must represent a **distinct architectural concern**, not just a different piece of data.

### When to use 1, 2, or 3 parameters

**1 param (options object)** -- Default for factory functions, configuration, and any function where all arguments describe the same concern (operation data, config, etc.). Self-documenting at call sites, trivially extensible.

```typescript
// CORRECT: single object -- self-documenting, easy to extend
createRuntimeClient({ transport: workerTransport });
render({ source, parameters, renderOptions });

// INCORRECT: positional args for same-concern data
render(source, parameters, renderOptions);
```

### Evolving public operations use named input objects

Use a **named, exported, readonly object for evolving operation data**. I/O or a process/provider/plugin boundary makes cancellation, identity and preconditions important; it does not, by itself, require every argument to share one object. A stable subject or route discriminator may precede the named request when it improves call-site clarity or dependent inference, as in `export(format, input)`. Distinct framework-owned `runtime` or provider-owned `context` parameters may follow under the rules below. When the request's only current field is `signal`, keep it inside that request: an `AbortSignal` must not become the sole positional parameter.

| Semantic shape                                | Signature                            | Reason                                                             |
| --------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------ |
| Same-owner operation fields and controls      | `submit(input)`, `connect(input)`    | Identity, configuration and preconditions evolve together          |
| Stable subject/route plus evolving request    | `export(format, input)`              | The route discriminates inferred options; controls stay extensible |
| Operation, framework services, provider state | `evaluate(input, services, context)` | Three distinct ownership boundaries                                |
| Scalar semantic construction                  | `quantity('length')`                 | No request lifecycle or unrelated control fields                   |
| Standard event/lifecycle convention           | `on(event, handler)`, `close()`      | Preserve familiar stable contracts                                 |

Do not migrate a signature merely to reduce its arity. Verify inference, ownership and actual callers; a wire envelope can differ from the ergonomic local call. New job/machine operations with several identities and preconditions normally use one named request. Do not pre-add unused fields.

```typescript
export type MachineSnapshotInput = {
  readonly signal: AbortSignal;
};

// CORRECT: future freshness, consistency, or tracing controls can be added
getSnapshot(input: MachineSnapshotInput): Promise<MachineSnapshot>;

// INCORRECT: the next operation field requires a breaking signature change
getSnapshot(signal: AbortSignal): Promise<MachineSnapshot>;

// INCORRECT: technically extensible, but the public contract has no reusable name
getSnapshot(input: { readonly signal: AbortSignal }): Promise<MachineSnapshot>;
```

Add future fields to the same operation object only when they share that operation's ownership. Provider-owned option keyspaces remain nested under a named property as required by §21; do not flatten them beside runtime-owned fields.

This rule does not wrap conventional scalar utilities, standard callback/event shapes such as `on(event, handler)`, or zero-input lifecycle methods such as `close()` and `dispose()`. Those signatures are already stable conventions rather than evolving operation envelopes. The subject-plus-request form above is also valid for I/O operations; it still has one extensible operation-data object.

**Why**: A named object lets an operation acquire cancellation, freshness, pagination, request identity, tracing, or other same-concern controls without a breaking positional change. Naming the type also gives documentation, tests, transports, and adapters one contract to reference instead of repeating anonymous object shapes.

**2 params (primary + config)** -- When there is one clear "subject" and a bag of optional configuration. The first param answers "what", the second answers "how".

```typescript
// CORRECT: clear subject + optional config
exposeFileSystem(fileSystem, options?)
on(event, handler)
```

**3 params (distinct architectural concerns)** -- Only when each parameter represents a genuinely different concern in a consistent interface contract. All methods on the same interface must use the same positional convention.

```typescript
// CORRECT: each param is a different architectural layer
evaluate(input, services, context)
//              ^       ^        ^
//              |       |        └─ kernel state ("mine")
//              |       └────────── framework services ("theirs")
//              └────────────────── operation data ("what")

// CORRECT: standard middleware/interceptor pattern
wrapEvaluate(input, handler, services)
//                  ^       ^        ^
//                  |       |        └─ middleware context
//                  |       └────────── next-in-chain function
//                  └────────────────── operation data

// INCORRECT: all three are the same concern (operation input data)
evaluate(file, parameters, options?)
// Should be: evaluate({ entryPath: file, parameters, options })
```

**4+ params -- Never.** Refactor to an object pattern.

### Smell tests

Three signals that indicate a parameter design violation:

**1. Placeholder params.** If a developer writes underscored params (`_runtime, _ctx`) to skip past positions and reach the arg they need, the API has a positional problem. The arg they need should be accessible without dead code.

```typescript
// INCORRECT: developer must write _runtime, _ctx just to reach nativeHandle
async export({ exportId, options }, _services, _ctx, handle) {
  // Only uses the selected export, options, and handle

// CORRECT: handle is in the input object, no extra positional argument
async export({ exportId, options, handle }, _services, _ctx) {
  // Everything the developer needs is in the first param
```

**2. Same-concern params.** Group peer operation-data fields in one object regardless of count. A stable subject or route discriminator is the explicit exception above, not permission to split arbitrary data across positions. Three "input data" params is worse than one input object -- even though it's within max-3.

```typescript
// INCORRECT: all three are operation input data
evaluate(file, parameters, options?)

// CORRECT: single input object
evaluate({ entryPath: file, parameters, options })
```

**3. Inconsistent destructuring.** If you destructure the first param but pass others through as-is at the same conceptual level, the grouping is wrong. When params at the same level are split across positions, they should be merged.

### Ids are kinds, not strings

A published signature takes and returns id kinds, never `string`, for any id in scope of [TypeScript policy § 14](typescript-policy.md).

```typescript
// INCORRECT: any string is accepted, and a chat id passes where a project id belongs
export const openProject = (input: { readonly projectId: string }): Promise<Project> => {
  /* … */
};

// CORRECT: the caller parses at its boundary; two kinds meeting is a compile error
export const openProject = (input: { readonly projectId: ProjectId }): Promise<Project> => {
  /* … */
};
```

**Enforced by**: `tau-lint/branded-id-signature`.

### Consistency principle

Within a contract interface (`KernelDefinition`, `BundlerDefinition`, middleware hooks), every operation follows its declared positional pattern. A developer who learns `evaluate(input, services, context)` can predict `describe(input, services, context)`; middleware follows `(input, next, services)`. This consistency builds muscle memory and preserves each argument's ownership.

### Rationale: why (input, runtime, context) is 3 params, not 2

The `context` and `runtime` parameters represent different ownership boundaries:

- `**runtime`\*\* is "theirs" -- framework-provided services (filesystem, logger, tracer, bundler). The kernel author consumes these but doesn't own or create them.
- `**context**` is "mine" -- the kernel's own state, created during `initialize` and threaded through every subsequent call. The kernel author owns and mutates this.

Merging them into a single object would conflate ownership, require making `KernelServices` generic over every kernel's context type, and remove the visual signal at the call site that distinguishes framework services from kernel state. The 3-param pattern is also consistent with the middleware `(input, next, services)` pattern -- a standard composition model used by Express, Koa, and gRPC interceptors.

**Why**: Parameter conventions are enforced by `max-params: 3` in ESLint. The same-concern smell tests require semantic understanding and are enforced through code review and agentic documentation.

## 5. Naming Conventions

Names should describe **what** the code does, not **how** the framework routes it internally. A consumer reading `client.render()` understands the action; `client.renderEntry()` leaks an internal dispatch layer.

### Principles

**Describe the action, not the architecture.** Method names should tell the consumer what happens, not how the framework routes the call.

```typescript
// CORRECT: describes the action
client.render({ source: { path: 'main.ts' }, parameters });
worker.initialize(input);

// INCORRECT: leaks internal dispatch architecture
worker.renderEntry(input);
worker.initializeEntry(input);
```

**Describe the concept, not the container.** Type names should say what the object _is_, not where it lives in an array.

```typescript
// CORRECT: says what the object represents
type KernelRegistration = {
  id: string;
  extensions: string[];
};

// INCORRECT: says where it lives (an "entry" in a list)
type KernelWorkerEntry = {
  id: string;
  extensions: string[];
  workerKernelModule: string;
};
```

**No abbreviations in public API.** Use full words for exported symbols and parameters. Internal code follows the same principle for readability, with narrow exceptions for universally understood abbreviations (`id`, `url`, `fs`).

```typescript
// Good
(tessellation, context, module, buffer, path);

// Avoid
(tess, ctx, mod, buf, p);
```

**Avoid overloading terms.** If a word is already used for one concept, don't reuse it for another. For example, "entry" was previously overloaded as both "item in a registration list" (`MiddlewareEntry`) and "method entry point" (`renderEntry`), which motivated the rename to `MiddlewareRegistration` and `render()`.

**Keep logical identity, physical location, and content roles distinct.** An ID answers “which object?”, a locator answers “where was it observed?”, and a content field answers “what should a consumer open?”. Do not overload one string or options bag to mean all three, and do not reconstruct a physical path from a logical ID.

```typescript
// CORRECT: explicit roles and no ambient/defaulted location
type ProjectLocator = {
  storageRootKey: string;
  providerBasePath: string;
};

const entryPath = manifest.assets.main.entryPath;

// INCORRECT: one ambiguous string inferred differently by each caller
openProject(project.id);
```

Use a specific compound name where the shorter word is already overloaded. `entryPath` is clearer than `entry`, `file`, `source`, or `path` for the file that starts project evaluation. Exact-location operations require an explicit locator object; optional locator fields, inferred storage roots, and logical-ID path reconstruction are forbidden.

### Consistent prefixes by role

Each naming prefix signals a specific role:

| Prefix     | Role                            | Examples                                            |
| ---------- | ------------------------------- | --------------------------------------------------- |
| `create`\* | Factory function                | `createRuntimeClient`, `createBridgePort`           |
| `define*`  | Plugin definition               | `defineKernel`, `defineMiddleware`, `defineBundler` |
| `is*`      | Type guard                      | `isGeometryFile`, `isKernelPlugin`                  |
| `from*`    | Conversion constructor          | `fromNodeFs`, `fromMemoryFs`, `fromFsLike`          |
| `on*`      | Framework hook / event callback | `onInitialize`, `onLog`, `onProgress`               |

An id kind exports its schema as `<kind>Schema: IdSchema<Kind>` (`projectIdSchema`) and its mint as `generate<Kind>()` (`generateProjectId`). Export no guard for a kind (`isProjectId`); a caller uses `schema.safeParse`.

### Callback and hook naming

Use the `on*` prefix for callbacks and framework lifecycle hooks. Never use `*Callback` suffixes.

An operation hook declared by a plugin contract is named for the action every implementation performs. The runtime kernel contract uses `resolve`, `describe`, `evaluate`, `render`, and `export`, including non-geometric kernels. Sibling middleware uses `wrapDescribe`, `wrapEvaluate`, `wrapRender`, and `wrapExport`. Do not name a shared operation for one medium (`createGeometry`, `meshGeometry`) or retain an alias for the same hook. Lifecycle callbacks still use `onDispose`.

```typescript
// CORRECT: on* prefix for callbacks
client.on('progress', handler)
{ onLog: (entry) => console.log(entry) }

// CORRECT: on* prefix for framework hooks (subclass overrides)
protected abstract onInitialize(input, runtime): Promise<Context>;
protected abstract onEvaluate(input, services): Promise<Result>;

// INCORRECT: bare verbs or *Callback suffix
{ print: (msg) => console.log(msg) }
{ logCallback: (entry) => console.log(entry) }
```

**Why**: Consistent naming prefixes let developers predict API shape without reading docs. When every factory starts with `create`_, every type guard starts with `is_`, and every hook starts with `on\*`, the API becomes self-documenting.

### Filenames name the role

A module that defines a capability names its role in the filename, separated by a dot: `{name}.{role}.ts`, with `{name}.{role}.test.ts` and `{name}.{role}.test-d.ts` siblings. The plugin factory of package `@taucad/<p>` lives in `<p>.plugin.ts`.

```text
CORRECT                        INCORRECT
zoo.kernel.ts                  zoo-kernel.ts
image.transcoder.ts            image-transcoder.ts
esbuild.bundler.ts             esbuild-bundler.ts
geometry-cache.middleware.ts   geometry-cache-middleware.ts
replicad.plugin.ts             plugin.ts
replicad.plugin.test.ts        plugin.test.ts
```

Hyphens stay legal inside the name segment (`geometry-cache.middleware.ts`); only the role separator is a dot. Roles are `plugin`, `kernel`, `transcoder`, `middleware`, `bundler`, `job`, and `machine`. Helper, schema, and scenario modules carry no role marker (`assimp-backend.ts`, `replicad.schemas.ts`, `image-import-failure.test.ts`) and are not governed. Keep `tau-lint/plugin-capability-filename` and the plugin generator aligned with these roles for flat modules under `packages/plugins/*/src`.

**Why**: A capability is locatable by filename, and a test always sits next to the subject it covers instead of drifting one convention away from it.

## 6. Subpath Exports

Organize `package.json` exports by what each audience needs, not by internal file structure.

```text
@taucad/runtime                         -- createRuntimeClient, types (consumer)
@taucad/runtime/plugin                  -- definePlugin and derivation helpers (author)
@taucad/replicad                        -- Replicad toolkit and kernel factory (consumer)
@taucad/esbuild                         -- esbuild toolkit and bundler factory (consumer)
@taucad/middleware                      -- middleware toolkit and role factories (consumer)
@taucad/runtime/transport/web           -- selected browser worker transport (consumer)
@taucad/runtime-testing                 -- runtime test utilities (testing)
```

### Capability subpaths are dependency-graph boundaries

Runtime capability packages, transports, and framework adapters must expose selected dependency-graph boundaries. A consumer choosing Replicad imports its package, not a runtime-owned concrete barrel. Capability package roots stay descriptor-light and load heavy backends from capability `initialize()`.

CORRECT:

```typescript
import { replicadKernel } from '@taucad/replicad';
import { esbuildBundler } from '@taucad/esbuild';
import { geometryCache } from '@taucad/middleware';
import { webWorkerTransport } from '@taucad/runtime/transport/web';
```

INCORRECT for first-class examples:

```typescript
import { replicadKernel } from '@taucad/runtime/<concrete-kernel-barrel>'; // runtime does not own concrete capabilities
import { webWorkerTransport } from '@taucad/runtime/transport'; // broad barrel; may load unrelated transports
```

**Why**: Subpaths are not only naming structure; for capability-heavy packages they are bundler and runtime isolation boundaries. Convenience barrels may exist for advanced users, tests, or migration ergonomics, but they must not be the happy-path teaching surface when selected implementations have different dependencies or asset bootstraps.

### Examples are quickstarts, not test harnesses

First-class framework examples should stay copyable and test-agnostic. Do not put runner-specific configs, repository-only GLB inspection helpers, `data-testid` assertions, query-string test branches, or `window.__tau*` geometry probes in public example apps. Keep those artifacts in a dedicated e2e project such as `apps/react-e2e`, where maintainers can preserve framework transport coverage without making the example code look like CI scaffolding.

**Why**: A consumer opening an example should see the runtime integration topology, not Tau's regression-test strategy. Keeping test machinery out of examples makes the happy path easier to copy while preserving mature coverage in a purpose-built test surface.

### Singular subpath naming

For new packages, use **singular nouns** for subpath export segments. Subpaths are module namespaces that a developer imports from, not REST-style collection endpoints. The package name itself may be plural (it scopes a collection of modules), but every new subpath within it should be singular unless preserving an existing public contract.

**Why**: Singular authoring subpaths eliminate doubled-name stutter, while concrete capabilities use their own package identities.

CORRECT for new packages:

```typescript
import { defineKernel } from '@taucad/runtime/kernel';
import { defineBundler } from '@taucad/runtime/bundler';
import { defineMiddleware } from '@taucad/runtime/middleware';
```

INCORRECT:

```typescript
import { replicadKernel } from '@taucad/runtime/<concrete-kernel-barrel>'; // concrete runtime barrel is forbidden
import { esbuildBundler } from '@taucad/runtime/bundlers'; // concrete runtime barrel is forbidden
```

| Segment type              | Convention    | Examples                                   |
| ------------------------- | ------------- | ------------------------------------------ |
| Category barrel           | Singular      | `./kernel`, `./bundler`, `./middleware`    |
| Individual implementation | Own package   | `@taucad/replicad`, `@taucad/esbuild`      |
| Standalone module         | Singular      | `./transport`, `./filesystem`, `./testing` |
| Package name              | May be plural | `@taucad/runtime` (scopes a collection)    |

When an existing package already exposes a stable plural grouping segment, do not introduce a broad barrel to satisfy this naming preference. Prefer the concrete selected implementation subpath and treat any eventual singular rename as a separate package-surface migration.

For the full library survey, analysis, and trade-offs behind this convention, see [Subpath Export Naming Research](../research/subpath-export-naming.md).

### Package metadata subpath

Use `./metadata` as the canonical subpath for exposing package metadata (name, version) to external consumers. The internal source file may be named differently (e.g., `package-info.ts`), but the public subpath is always `./metadata`.

CORRECT:

```typescript
import { packageName, packageVersion } from '@taucad/runtime/metadata';
```

INCORRECT:

```typescript
import { packageVersion } from '@taucad/runtime/package-info'; // exposes internal file name
import { packageVersion } from '@taucad/runtime/version'; // ambiguous, conflicts with semver tools
```

**Why**: `./metadata` is explicit, unambiguous, and consistent with Node.js ecosystem patterns for package self-description. Exposing the internal source filename (`package-info`) as the subpath leaks implementation details into the public API surface.

## 7. Subscribe-Anytime Events

Use `.on(event, handler)` returning an unsubscribe function. Events should be subscribable at any point in the lifecycle.

```typescript
const off = client.on('progress', (phase) => console.log(phase));
// Later:
off();
```

**Why**: Works naturally with React's `useEffect` cleanup, avoids config-time binding, and follows the EventEmitter pattern without inheriting `EventEmitter`.

## 8. Plugin Factories Return Plain Metadata

Plugin selection functions return plain metadata objects, not class instances. Executable implementations belong to worker-owned runtime definitions; client-facing plugin objects must not expose loader URLs or implementation handles. In `@taucad/runtime`, the same `define*` call that authors an executable capability returns the public plugin factory, so there is no separate `create*Plugin` public layer.

```typescript
import { esbuild } from '@taucad/esbuild';
import { replicad } from '@taucad/replicad';

export const runtime = defineRuntime({
  plugins: [replicad(), esbuild()],
});
```

**Why**: Public plugin metadata remains inspectable and composable, while executable code stays in the process or worker that actually loads it.

## 9. Lazy Initialization for Expensive Resources

Defer Worker creation, WASM loading, and network connections until first use. The factory call itself should be instant.

```typescript
const client = createRuntimeClient({ transport }); // instant, no Worker created
await client.connect(); // Worker created here
await client.render({ source: { path: 'main.ts' }, parameters }); // auto-connects if needed
```

## 10. High-Level Wrappers with Low-Level Escape Hatches

Expose a simple high-level API for 90% of users. Export the lower-level primitives for advanced use cases.

```typescript
// High-level (most users)
import { createRuntimeClient } from '@taucad/runtime';

// Low-level (custom transport authors)
import { createWorkerTransport } from '@taucad/runtime/transport';
```

## 11. No Optional Interface Methods

All methods on a contract interface should be required. If a method is optional, the framework must handle the missing case, which adds complexity. Instead, require all methods and let the framework build higher-level operations from the primitives.

```typescript
// CORRECT: all required, framework builds ensureDirectoryExists internally
type RuntimeFileSystem = {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  // ... all required
};

// INCORRECT: optional methods that need fallback logic everywhere
type RuntimeFileSystem = {
  readFile(path: string): Promise<string>;
  mkdir?(path: string): Promise<void>; // optional = complexity
  ensureDirectoryExists?(path: string): void; // maybe exists, maybe not
};
```

When a capability is genuinely unavailable on some implementations and cannot be composed from required primitives, expose one required discriminated facet rather than an optional method:

```typescript
type StillCaptureCapability =
  | { readonly type: 'unsupported' }
  | {
      readonly type: 'supported';
      capture(input: CaptureStillInput): Promise<StillImage>;
    };

type MachineSession = {
  readonly stillCapture: StillCaptureCapability;
};
```

The discriminant makes absence explicit, gives consumers exhaustive narrowing, and leaves room for capability-specific metadata without multiplying optional properties.

## 12. TypeScript-First Design

- Export types separately using `export type`
- Use comprehensive generics for plugin context types
- Prefer `type` over `interface` (project convention)
- Use discriminated unions for message protocols

For advanced TypeScript patterns (overloaded function types, generic wrappers, factory assignability), see [TypeScript Overloads Research](../research/typescript-overloads.md).

## 13. JSDoc Standards

Every public export must include:

- A description (1-2 sentences explaining purpose)
- `@param` with description for each parameter
- `@returns` with description
- `@example` for factory functions and key utilities
- `@internal` for framework-only APIs
- `@deprecated` with migration path when deprecating

## 14. Environment-Aware Conditional Exports

Use `package.json` export conditions for environment-specific code:

```json
{
  "exports": {
    ".": {
      "types": "./dist/index.d.mts",
      "import": "./dist/index.mjs",
      "default": "./dist/index.mjs"
    }
  }
}
```

## 15. Toolkit Presets and Capability Options

Let each plugin toolkit provide a default preset and additional presets only for distinct capability sets. Configure a selected capability through role-nested plugin options derived from that capability factory; do not create a preset solely to bind an option value. Applications still compose their runtime explicitly; runtime exposes no global preset.

```typescript
import { createRuntimeClient } from '@taucad/runtime';
import { defineRuntime } from '@taucad/runtime/worker';
import { replicad } from '@taucad/replicad';
import { esbuild } from '@taucad/esbuild';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';

const runtime = defineRuntime({
  plugins: [replicad({ kernels: { default: { wasm: 'auto' } } }), esbuild()],
});
const client = createRuntimeClient({
  transport: inProcessTransport({ runtime }),
});
```

Every published plugin package declares `@taucad/runtime` in `peerDependencies`. Dynamic loaders resolve that manifest range, compare it with their bundled runtime through standard semver prerelease semantics, and warn on mismatch. Runtime composition never performs a package-version check; a path-loaded plugin without a resolvable manifest skips the check. Any future CLI, store, daemon, or project-package loader owns the same check.

Treat the five `Symbol.for('@taucad/runtime/...')` slot names and the shapes reachable through them as a frozen same-realm contract. Bump `runtimePluginAbiVersion` when either changes, and require the exact ABI integer on factory and instance brands. Do not send those brands over structured clone; validate the discriminated `CapabilitiesManifest.registrations` schema at worker and process boundaries.

## 16. Type-Safe Options Constants and Authored Config Files

Use TypeScript's native `satisfies` operator for options constants inside library and application code.

```typescript
import type { RuntimeClientOptions } from '@taucad/runtime';
import { defineRuntime } from '@taucad/runtime/worker';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { replicad } from '@taucad/replicad';

const runtime = defineRuntime({ plugins: [replicad()] });
const transport = inProcessTransport({ runtime });
const options = { transport } satisfies RuntimeClientOptions<typeof runtime, typeof transport>;
```

For a config file that users or agents author and a tool loads, such as `geospec.config.ts` or `tau.config.ts`, export a `defineConfig` helper from the package's config subpath. The default export of the file is `defineConfig({...})`. The helper is an identity at runtime. Its value is that `.ts`, `.mts`, `.js` and `.mjs` files are written the same way, and editors type-check all of them without a type-only import, a `satisfies` clause or a JSDoc `@type` annotation.

Type the parameter non-generically as the config type. This gives the same checks as `satisfies`: excess properties, wrong field types, and contextual typing for inline callbacks. Do not write `<const T extends Config>(config: T): T`. A generic parameter accepts unknown keys without an error. Use a generic only for the part of the config that needs literal inference, the way `defineRuntime` infers plugins, and keep the remaining fields checked against the declared type.

CORRECT:

```typescript
// geospec/config
export function defineConfig(config: GeoSpecConfig): GeoSpecConfig {
  return config;
}

// geospec.config.ts or geospec.config.mjs — identical source
import { defineConfig } from 'geospec/config';
export default defineConfig({ include: ['**/*.geospec.ts'], testTimeout: 120_000 });
```

INCORRECT:

```typescript
// Silently accepts { includes: [...] } typos: the generic absorbs excess keys
export function defineConfig<const T extends GeoSpecConfig>(config: T): T {
  return config;
}
```

A config helper is not a plugin definition (§2). It holds no hidden slot and returns no factory, and it is not a second name for the config type. Loaders still validate the exported value at runtime, because a `.js` file or a value built without the helper skips type-checking. Hosts that load config files in sandboxed or bundled environments must resolve the helper's specifier.

**Why**: `satisfies` is TypeScript-only syntax. A typed `defineConfig` (Vite, Vitest, Nuxt, ESLint) gives TS and JS authors one shape that copy-pastes between file extensions.

## 17. Options Override Patterns

When explicitly composing a runtime definition from an existing definition, apply these field-specific override patterns at the declaration site:

| Tier           | Field type                          | Strategy                                                                               | Rationale                                                                                               |
| -------------- | ----------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Plugin arrays  | `kernels`, `middleware`, `bundlers` | **ID-based merge**: match by `id`, replace in-place preserving order, append new items | Plugins have identity (`id`); consumers want to swap one plugin without rewriting the entire array      |
| Config objects | `tessellation`, nested settings     | **Deep merge**: recursively merge keys; absent keys preserve base                      | Config objects have structure (keys); consumers want to override one nested key without losing siblings |
| Opaque fields  | `transport`, `fileSystem`           | **Full replacement**: override replaces entirely                                       | Functional objects have unity (methods work as a set); deep merge would create broken hybrids           |

### Explicit plugin replacement

```typescript
import { replicadKernel } from '@taucad/replicad';

const debugRuntime = defineRuntime({
  ...defaultRuntime,
  kernels: defaultRuntime.kernels.map((kernel) =>
    kernel.id === 'replicad' ? replicadKernel({ withSourceMapping: true }) : kernel,
  ),
});
```

Runtime definitions are explicit enough that executable plugin variations should remain visible at the declaration site.

## 18. ES Module Asset Injection

When a factory option selects between heavy asset variants (e.g., WASM builds, large modules), use the **two-tier dynamic import pattern** to enable code-splitting and tree-shaking.

**Design the option as a discriminated union** of preset strings and a custom config object:

```typescript
type WasmOption = 'single' | 'single-exceptions' | { wasmUrl: string; wasmBindingsUrl: string };
```

This allows zero-config consumers to benefit from code-split presets, while advanced consumers can inject custom builds at runtime.

See [ES Module Policy](es-module-policy.md) for the full pattern, bundler compatibility matrix, serialization constraints, and anti-patterns.

## 19. Error Design

Errors in a library API should be predictable, debuggable, and actionable. Adapted from Stripe's error object design and Google Cloud's error model.

### Error Codes

Use string error codes rather than numeric codes or bare message strings. Error codes are stable across releases and can be referenced in documentation:

```typescript
type KernelError = {
  code: 'KERNEL_NOT_FOUND' | 'WASM_INIT_FAILED' | 'BUNDLER_ERROR' | 'RENDER_TIMEOUT';
  message: string;
  cause?: unknown;
};
```

### Actionable Messages

Error messages should tell the developer what to do, not just what went wrong:

```typescript
// CORRECT: actionable
throw new Error(
  `Kernel "${id}" not found. Available kernels: ${available.join(', ')}. ` +
    'Make sure the worker or in-process transport runtime includes that kernel.',
);

// INCORRECT: describes the problem without guidance
throw new Error(`Unknown kernel: ${id}`);
```

### Migration-Aware Errors

When an API is renamed or removed, the error message at the old call site should point to the replacement:

```typescript
// When a future flag obsoletes an old config name
if (config.future?.unstable_splitModules !== undefined) {
  throw new Error(
    '"future.unstable_splitModules" has been stabilized as "future.v2_splitModules". ' +
      'Please update your configuration.',
  );
}
```

For advanced error hierarchy patterns with `Symbol.for()` markers and cross-realm `isInstance()` checks, see [API Evolution Policy § Error Hierarchy](api-evolution-policy.md#5-error-hierarchy-with-symbol-markers).

## 20. Discriminated-Union Outcomes for Race-Prone Async APIs

When an async method may be **superseded** by a follow-up call before the
underlying work completes, do not silently drop the prior Promise or reject it
with a control-flow exception (a `RenderSupersededError`-style throw on
supersession is an anti-pattern: every consumer pays the cost of a try/catch
they do not care about — for context, the runtime previously exported
`RenderSupersededError` and has since deleted it in favour of the discriminated
outcome shown below). Instead, return a **discriminated-union outcome** so
callers can deterministically branch on supersession without ever throwing.

The pattern, distilled from `RuntimeClient.render` / `updateParameters` /
`setOptions` (`packages/runtime/src/client/runtime-client.ts`):

```typescript
export type RenderOutcome =
  | { readonly superseded: false; readonly geometry: HashedGeometryResult }
  | { readonly superseded: true };

const outcome = await client.render({ source: { path: 'main.ts' }, parameters });

if (outcome.superseded) {
  // A newer public command or an autonomous watched-filesystem preview took
  // ownership before this call settled. The selected preview's authoritative
  // geometry arrives over the event channel; this caller can safely no-op.
  return;
}

// outcome.geometry is HashedGeometryResult — typed and narrowed.
renderToScreen(outcome.geometry);
```

Rules of thumb for outcome-shaped APIs:

- **Do not throw on supersession.** Throwing means every consumer must wrap
  the call in `try/catch` even when supersession is the expected,
  benign outcome (e.g. user typing in a parameter slider).
- **Do throw on real errors.** `RenderTimeoutError`, `RuntimeTerminatedError`,
  and `RuntimeNotConnectedError` are still surfaced via Promise rejection —
  they are not normal control flow.
- **Make the discriminant a literal**, not an enum or symbol. `superseded:
true | false` lets TypeScript narrow without any runtime helper.
- **Carry the result on the success branch only.** Putting `geometry?:
HashedGeometryResult` on both branches forces every caller into a
  needless null check; the discriminant exists to avoid that.
- **Document every supersession trigger** in the JSDoc. Consumers need to
  know when autonomous work, not only a sibling public call, can invalidate an
  in-flight outcome. Do not promise a successor `RenderOutcome` when the
  successor can be event-only.

## 21. Keep Plugin-Owned Operation Options Nested

When a public operation combines runtime-owned structural fields with plugin-owned option schemas, keep those ownership domains separate. Runtime-owned fields live at the operation top level; plugin-owned keys live inside a named field such as `renderOptions` or `exportOptions`.

**Why**: Plugin keyspaces are open-ended and third-party owned. Flattening plugin options beside runtime fields (`source`, `parameters`, `signal`, `priority`) creates future collision risks and misleading errors.

CORRECT:

```typescript
await client.render({
  source: { files: { 'main.ts': code } },
  parameters,
  content: { includeEdges: true },
  renderOptions: { tessellation: { linearTolerance: 0.05 } },
});

await client.export('glb', {
  source: { files: { 'main.ts': code } },
  parameters,
  content: { includeEdges: true, includeTopology: false },
  exportOptions: { coordinateSystem: 'y-up' },
});
```

INCORRECT:

```typescript
await client.render({
  source: { files: { 'main.ts': code } },
  parameters,
  tessellation: { linearTolerance: 0.05 }, // plugin-owned key flattened beside runtime keys
});

await client.export('glb', {
  source: { files: { 'main.ts': code } },
  parameters,
  coordinateSystem: 'y-up', // belongs under exportOptions
});
```

This rule refines the flat-options preference in §3. Capability factory configuration stays flat (`replicadKernel({ wasm, withSourceMapping })`) because the capability owns that options object. A toolkit exposes the same flat bag under its role and selected capability path (`replicad({ kernels: { default: { wasm, withSourceMapping } } })`); it must derive that shape from the capability factory rather than duplicate it. Operation inputs are different: the runtime owns the operation envelope, while kernels/transcoders own nested option bags.

Framework-wide semantic requirements belong in a stable runtime-owned parent such as `content`, not in plugin option bags and not as phase selectors. Each property is independently capability-declared and route-inferred: supporting `includeEdges` does not imply support for `includeTopology`. Unsupported keys must disappear from exact inferred operation types and be rejected by runtime validation. Authors declare what a route can fulfill; consumers never choose an internal source phase.

Provider capability declarations are positive-only. Omit an unsupported declaration instead of spelling a negative value; use a non-empty literal tuple only when the route fulfills content. The `defineX` boundary validates declarations once, rejecting empty tuples, duplicates, and unknown keys.

CORRECT:

```typescript
views: { model: { title: 'Model', mimeType: 'model/gltf-binary', content: ['includeEdges'] } },
exports: {
  glb: { title: 'GLB', mimeType: 'model/gltf-binary', extension: 'glb', optionsSchema: glbSchema, content: ['includeEdges'] },
  step: { title: 'STEP', mimeType: 'model/step', extension: 'step', optionsSchema: stepSchema },
},
```

INCORRECT:

```typescript
views: { model: { title: 'Model', mimeType: 'model/gltf-binary', content: [] } },
exports: {
  glb: { title: 'GLB', mimeType: 'model/gltf-binary', extension: 'glb', content: ['includeEdges', 'includeEdges'] },
},
```

Provider hook inputs follow the same contract: when a provider declares no content, its method input omits `content`; this is distinct from the consumer envelope, where requesting an unsupported property is a type and runtime error. Do not add empty capability objects or arrays to advertise absence.

Hook return objects follow the same ownership rule and must avoid reserved-word member names when consumers are expected to destructure the result. Kernel hooks use `export` to produce declared export artifacts. Object methods may use reserved-word property names. Destructurable consumer return objects use a binding name such as `exportModel`, because `const { export } = useRuntime()` is a syntax error.

## 22. Temporal Values

All numeric **operational timing** values — timeouts, retry delays, debounces, cache ages, polling cadences and wall-clock durations — are in **milliseconds**. Existing coherent-SI APIs retain their units unless explicitly migrated: physical time and simulation time are **seconds**, speed is metres per second, and frequency is inverse seconds. The runtime manifest owns each parameter's declared unit, quantity semantics, constraints and defaults. A durable parameter record stores only user-authored values and unit choices; it does not copy those declarations. Geometry and world-space coordinates remain metres. Never encode the unit in the identifier (no `Ms`, `Sec`, `S`, `Min`, `Seconds`, `Hours` suffixes; no `ms`/`s`/`min` prefixes), except the external-contract allowlist below.

Classify the semantic value, not its name: a solver's simulated duration is physical time, while its execution deadline is operational timing. Numeric defaults, bounds and examples use the unit selected by the owning contract. Convert explicitly at geometry/world-space, native-provider, external-protocol and legacy-model boundaries; do not reinterpret existing stored numbers merely by adding quantity metadata. Presentation unit preferences do not change the stored unit.

**Why**: Operational timing follows JavaScript's millisecond APIs (`setTimeout`, `Date.now`, `performance.now`, `AbortSignal.timeout`). Runtime manifests keep producer semantics current, while the record's explicit marker distinguishes conversion from relabeling and explicit coherent-SI and geometry boundaries keep their established contracts.

CORRECT:

```typescript
type CacheOptions = {
  /** Evict entries older than this. */
  maxAge: number;
  /** Delay between retry attempts. */
  retryDelay: number;
  /** Reject the render after this duration. */
  renderTimeout: number;
};

await sleep(250);
client.setRenderTimeout(60_000);
```

INCORRECT:

```typescript
type CacheOptions = {
  maxAgeMs: number; // suffix duplicates the canonical unit
  retryDelaySeconds: number; // breaks the single-unit rule
  renderTimeoutMin: number; // forces consumer-side conversion
};

await sleep(0.25); // ambiguous: seconds or milliseconds?
client.setRenderTimeout(30_000); // `setRenderTimeoutMs` would be forbidden
```

### Documenting the unit

Because the identifier carries no suffix, every public operational timing field must declare `Milliseconds.` in its JSDoc — a single word on its own sentence. Existing coherent-SI physical time declares `Seconds.` and its quantity semantics. Explicit parameter declarations carry their unit and quantity semantics in the runtime manifest. When either is absent, only the owning versioned runtime resolution profile may infer supported semantics; retain per-field provenance in that manifest and let declared-only consumers reject inferred results. Consumers must not guess semantics locally from field names.

A record's `units[p]` is the unit the person chose. When `sourceUnits[p]` repeats that unit, the stored number is in the chosen unit and the runtime passes it as unit-bearing text for conversion at the kernel boundary. A `units`-only choice relabels the number without conversion. Public request documentation must state that a unit-bound field accepts either a number in its declared unit or unit-bearing text.

The standalone public `@taucad/units` package owns unit parsing, conversion and quantity semantics. Runtime and other packages consume that owner rather than copying registries or conversion logic.

CORRECT:

```typescript
type RuntimeClientOptions = {
  /**
   * Reject the render with `RenderTimeoutError` after this duration. Milliseconds.
   *
   * @defaultValue 60000
   */
  renderTimeout?: number;
};
```

### Allowlisted exceptions

Three narrow categories may retain a `Ms` suffix because the identifier is bound to an external contract that we cannot rename:

| Category                        | Examples                                                             | Why exempt                                            |
| ------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| Node.js `fs.Stats` time fields  | `mtimeMs`, `atimeMs`, `ctimeMs`, `birthtimeMs` (and prefixed copies) | Stdlib API surface                                    |
| Persisted JSON contracts        | `responseTimeMs`, `durationMs`, `p95Ms`, `reasoningStartedAtMs`, …   | Wire format read by dashboards / runbooks / consumers |
| Internal millisecond formatters | `formatMs(n: number): string`                                        | The suffix is the function's purpose, not a unit hint |

The full allowlist lives in `libs/oxlint/src/rules/no-time-unit-suffix.js`. Adding a new entry requires a wire-protocol or stdlib justification — internal renames are never allowlisted.

### Branded duration types

If a future API genuinely needs to accept multiple temporal units (e.g., a CLI surface that takes `--timeout 30s`), introduce a branded `Milliseconds` type and a converter (`seconds(30)` → `Milliseconds`). Do not solve unit ambiguity by reintroducing suffixes.

**Enforced by**: `tau-lint/no-time-unit-suffix` (forbids unit suffixes except its explicit allowlist) and `tau-lint/no-bare-time-identifier` (requires descriptive timing names). Unit classification and JSDoc correctness require semantic review; the latter rule does not check unit tags.

## 23. Async Surface Hygiene (Antipatterns)

Five patterns that signal an async/sync mismatch in your API contract. If you find yourself reaching for any of them, **the contract is wrong** — fix the contract, not the syntax.

For the full root-cause analysis, the eigenquestion that motivates this section, and the recommended transport-layer split, see [Runtime Async-Event Contract Research](../research/runtime-async-event-contract.md).

### Antipattern 1 — `void (async () => { … })()` IIFE inside a sync callback

INCORRECT:

```typescript
onGeometryComputed(transportResult) {
  void (async () => {
    const resolved = await resolveTransportResult(transportResult);
    emitGeometry(resolved);
  })();
},
```

The callback signature is `(result) => void` but the body needs to `await`. The IIFE is the syntactic glue. A consumer reading this can only conclude the API is wrong, or that there is a load-bearing reason that requires deep familiarity with the dispatcher. Both are bad. **Either** make the callback return `Promise<void>` (and have the dispatcher await it), **or** move the async work upstream so the payload arrives already-resolved at the sync boundary.

CORRECT (pre-resolved payload):

```typescript
events.on('geometry', (geometry) => {
  // geometry is already HashedGeometryResult; the transport awaited
  // resolveGeometry before emitting. Body stays sync.
  emitGeometry(geometry);
});
```

### Antipattern 2 — `void promise.then(…)` to "consume" a promise

INCORRECT:

```typescript
void resolveTransportResult(transportResult).then((resolved) => {
  emitGeometry(resolved);
});
```

Identical root cause to Antipattern 1. `void` discards the error pipeline (rejected promises become unhandled-rejection warnings) and hides asyncness from any caller that wants to know "is this done yet?". **Fix the contract** so the caller sees the Promise — return it from the function, expose it through the event surface, or pre-resolve before emitting.

### Antipattern 3 — `await Promise.resolve()` to drain microtasks

INCORRECT (in tests _or_ production code):

```typescript
async function flushMicrotasks(iterations = 100): Promise<void> {
  for (let i = 0; i < iterations; i++) {
    await Promise.resolve();
  }
}

// Test body:
pushResponse({ type: 'geometryComputed', result: wireResult });
await flushMicrotasks();
await flushMicrotasks();
expect(eventResult).toBeDefined();
```

A test that needs this is testing **schedule timing**, not behaviour. The API failed to expose its own asyncness; the test author is reverse-engineering the dispatcher's microtask schedule. A shape change that adds one more `await` in an internal IIFE silently breaks every such test until the iteration count is bumped.

CORRECT — add an awaitable surface to the API:

```typescript
// Test body:
await pushResponse({ type: 'geometryComputed', result: wireResult });
expect(eventResult).toBeDefined();
```

`pushResponse` returns `Promise<void>` that resolves only after the transport's materialisation step completes. **Library authors must expose the asyncness their API performs.** Forcing consumers to drain microtasks is a contract violation.

### Antipattern 4 — `new Promise((resolve, reject) => { void (async () => {…})() })`

INCORRECT:

```typescript
return new Promise<void>((resolve, reject) => {
  pendingConnect = { reject };
  void (async () => {
    try {
      await ensureConnected(connectOptions);
      resolve();
    } catch (error) {
      reject(classifyError(error));
    }
  })();
});
```

This shape arises when **slot capture must precede the awaited chain** (here, `pendingConnect = { reject }` so `terminate()` can later reject the in-flight call). The author resolves it by writing the Promise constructor by hand and stuffing the body into an IIFE — usually with a `// oxlint-disable @typescript-eslint/promise-function-async` comment ten lines above as a tombstone confession.

CORRECT — use [`Promise.withResolvers()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/withResolvers) (TC39 Stage 4, Node 22+, all evergreen browsers) and keep the body an `async function`:

```typescript
async connect(connectOptions: ConnectOptions): Promise<void> {
  const slot = Promise.withResolvers<void>();
  pendingConnect = { reject: slot.reject };
  try {
    await ensureConnected(connectOptions);
    slot.resolve();
  } catch (error) {
    slot.reject(classifyError(error));
  }
  return slot.promise;
}
```

For older Node targets, ship an inline shim — eight lines, well-understood Deferred pattern. The lint suppression goes away with the IIFE.

### Antipattern 5 — Wire primitives in public option objects

INCORRECT:

```typescript
export type ConnectOptions = { fileSystem: RuntimeFileSystemBase } | { port: MessagePort };
```

`MessagePort` is a `MessageChannel`-shaped primitive. A WebSocket transport cannot synthesise one. An Electron IPC transport cannot synthesise one. An FFI transport cannot synthesise one. Yet the public surface accepts it — the runtime client therefore advertises a coupling to one specific wire choice.

The same critique applies to any wire-shape primitive in a public option object: `Worker`, `WebSocket`, `ipcRenderer`, `MessagePortMain`, raw `SharedArrayBuffer`. These are channel-specific. A public option type that includes them couples the consumer to a single transport choice and blocks the runtime from being deployed over alternative channels.

CORRECT — accept an opaque transport-ready value and let the transport bind the wire primitive internally:

```typescript
// The opaque RuntimeFileSystem is produced by from* factories.
// Consumers cannot inspect or branch on its representation.
export type RuntimeFileSystem = { readonly [opaqueBrand]: unique symbol };

export const fromMemoryFs: () => RuntimeFileSystem;
export const fromNodeFs: (basePath: string) => RuntimeFileSystem;
export const fromBrowserFs: (...) => RuntimeFileSystem;
// fsLike is already confined to one root; raw Node roots use fromNodeFs.
export const fromFsLike: (fsLike: FsLike) => RuntimeFileSystem;
export const fromFileSystemBridge: (open: () => FileSystemBridgeConnection) => RuntimeFileSystem;

// The wired transport callable is the only surface that binds wire primitives from options.
const runtime = defineRuntime({ plugins: [replicad()] });
const client = createRuntimeClient<typeof runtime>({
  transport: webWorkerTransport({
    createWorker,
    fileSystem, // opaque RuntimeFileSystem
  }),
});
await client.connect();    // no arguments
```

A Worker / in-process transport binds the FS bridge via `MessagePort` internally; a WebSocket transport carries it on a second socket (`/fs`) — no multiplexer exists; an Electron IPC transport binds it via `MessagePortMain`. The runtime client never types against any wire primitive — that responsibility lives entirely inside the wired {@link TransportPlugin} callable and its `.materialize()` handle.

The opaque filesystem is also the complete runtime reachability contract. Plugin callbacks accept canonical root-relative runtime paths within the supplied filesystem; never add project roots, ids, grants, authorization callbacks, or wire-derived capability objects to kernel, bundler, middleware, or headless-service inputs. The empty path names the supplied filesystem's root. Exact source requests keep their operation ownership local instead of mutating the active preview's public state.

### Smell tests

Three signals that one of these antipatterns has crept in:

1. **Lint suppression as a tombstone.** A `// oxlint-disable @typescript-eslint/promise-function-async` (or any comment that explains "the lint rule is correct but the architecture forces us around it") is a code smell at the **architecture** level, not the lint level.
2. **`flushMicrotasks` helpers in test files.** If a downstream consumer needs to write `flushMicrotasks()` to test your API, you have either Antipattern 1 or Antipattern 2.
3. **Wire-primitive imports in `package.json`-published types.** `import type { MessagePort } from 'node:worker_threads'` (or the global DOM `MessagePort`) appearing in any `*.d.ts` is a candidate Antipattern 5.

### Why this matters for library DX

Internal callers can usually work around these patterns. **Downstream consumers cannot.** A consumer who imports `RuntimeClient` and writes their own tests inherits every microtask drain, every IIFE schedule, every wire-primitive coupling. The blast radius of a sync-void-callback-with-async-body is the entire ecosystem of consumers who try to test against your API. Fixing the contract once eliminates the class.

## 24. Plugin-Layer Values Are Plain-Data Specs

Filesystem and transport values produced by factories like `fromMemoryFs(...)`, `fromNodeFs(...)`, `fromBrowserFs(...)`, `fromFsLike(...)`, `inProcessTransport({...})`, and `webWorkerTransport({...})` are **plain-data specs**, not live instances. They describe **how to materialise** a live binding when a `RuntimeClient` is constructed. Each call to `createRuntimeClient({ transport })` runs the transport spec's `materialize()` factory **once per client lifetime**, producing a fresh, isolated live binding (filesystem adapter, transport bridge, channel handle). Executable plugins (`replicad()`, `esbuild()`, `parameterCache()`, …) are declared in `defineRuntime(...)` on the worker or host side, not as client options.

Executable runtime values also belong at that same host boundary. Same-isolate execution uses `inProcessTransport({ runtime, ... })`; worker-backed execution uses a worker or utility host entry that calls `createRuntimeWorker({ runtime })`. The client facade always connects to a transport with `createRuntimeClient({ transport })`; it may import `typeof runtime` only as a compile-time witness for typed config, routes, and exports.

This shape is what allows the same option object — including the same `fromMemoryFs(seed)` value — to feed an arbitrary number of clients without leaking state across them. The contract is: **specs are immutable plain data; instances are per-client and ephemeral**.

### Rule: declare static specs at module scope

If the spec value does not depend on per-render input, declare it at module scope and pass it directly to `createRuntimeClient` (or to the helper that builds your options). This dogfoods the multi-client-from-one-spec contract on every cold module load.

This applies equally to React-facing client options and async provider specs used by hooks such as `useRuntime`. A `clientOptions` object or provider function is a lifecycle key: changing its identity means "tear down the old client and materialise a new one." Inline objects, inline helper calls, and inline async providers in a React render path can therefore create a new client without replaying the current render command. Static client options must be module-scope constants. Static async providers must also be module-scope constants; the provider body may materialise live resources per client, but the provider identity is stable.

```typescript
// CORRECT: module-scope spec, multi-client safe
import { createRuntimeClient } from '@taucad/runtime';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { defineRuntime } from '@taucad/runtime/worker';
import { replicad } from '@taucad/replicad';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';

const runtime = defineRuntime({ plugins: [replicad()] });
const replicadReferenceClientOptions = {
  transport: inProcessTransport({ runtime, fileSystem: fromMemoryFs() }),
};

export const ReplicadReference = ({ code }: { code: Record<string, string> }) => {
  // Each <KernelModelView /> instance produces its own materialised filesystem,
  // transport, and kernel — even though the spec object is shared.
  return <KernelModelView clientOptions={replicadReferenceClientOptions} code={code} />;
};
```

For async transport bootstraps, declare the provider itself at module scope and read browser/preload globals lazily inside the provider. Do not eagerly create a module-scope `Promise` for one-shot resources such as `MessagePort`.

```typescript
// CORRECT: stable provider identity, live bridge resolved per client lifecycle
const electronClientOptions = createElectronClientOptions({
  bridge: () => globalThis.window.taucad,
});

export const ElectronPreview = ({ code }: { code: Record<string, string> }) => {
  return <KernelModelView clientOptions={electronClientOptions} code={code} />;
};
```

### Antipattern: wrapping static specs in `useMemo`

`useMemo(() => ({ transport: webWorkerTransport({...}) }), [])` is the React-flavoured way of pretending a plain-data spec has component-scope ownership. It does not. The spec is referentially identical across every render of the component **and** across every component instance — `useMemo` adds runtime overhead and reader confusion without changing the behaviour. The same critique applies to `useState(() => ({ transport: webWorkerTransport({...}) }))`.

```typescript
// INCORRECT: useMemo over a static spec
const ReplicadReference = ({ code }: Props) => {
  const clientOptions = useMemo(
    () =>
      ({
        transport: inProcessTransport({ runtime, fileSystem: fromMemoryFs() }),
      }),
    [],
  );
  return <KernelModelView clientOptions={clientOptions} code={code} />;
};
```

`useMemo` is only legitimate when a spec **depends on per-render inputs** (props, route parameters, user-selected paths). In that case the dependency array reflects the genuine inputs and `useMemo` is doing real work.

Likewise, `useCallback` is only legitimate for a provider that genuinely depends on props or route state. A provider that does not depend on render-time state belongs at module scope.

### Why this matters

When specs are declared at module scope, every multi-instance render path automatically exercises the multi-client-from-one-spec invariant. If a `from*` factory ever regresses to capturing shared mutable state (e.g. an inline filesystem instance instead of a `create()` factory), the failure surfaces immediately — a single hot-reload of the docs page will produce two `RuntimeClient`s that read each other's writes. By contrast, ad-hoc inline `createRuntimeClient({...})` calls inside components mask the regression because most components only ever produce one client per page.

**Fail loudly, dogfood the contract, keep static specs at module scope.**

## 25. Examples Are Quickstarts, Test Harnesses Live With Packages

Public examples must teach the shortest truthful consumer path. They should show the meaningful integration boundary — selected plugin subpaths, runtime definition, transport/client options, `useRuntime`, a viewer, and schema-backed parameters — without carrying repository-specific regression scaffolding.

Example apps must not contain runner-specific configs, test-only globals, GLB bounds inspectors, `data-testid`-only DOM, `?e2e` behavior branches, or debug controls whose purpose is assertion targeting. Those details make examples look like private CI harnesses instead of copyable quickstarts, and they couple consumers to Tau's test stack.

Package-owned maintainer e2e fixtures are the correct place for integrated framework coverage. For React consumer flows, this means fixture apps under `@taucad/react` can publish raw GLB bytes, parse bounds, expose compact test state, and assert framework transport behavior because they are explicitly not consumer examples. Runtime-owned tests keep lower-level protocol, transport, host, and adapter conformance coverage.

This split preserves maturity without polluting DX:

- examples stay self-contained and scannable;
- e2e fixtures can share one strict test contract across frameworks;
- test dependencies sit at the workspace/tooling boundary, not inside quickstart package manifests;
- examples remain free to choose readable UI over assertion-friendly DOM.

When a quickstart starts needing a test probe to prove correctness, move the probe to a package-owned fixture instead of teaching it to consumers.
