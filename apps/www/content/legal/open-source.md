# Open-Source Notices

Tau is open-source software. All Tau-authored source, including the GeoSpec engine, is licensed under the
[Apache License 2.0](https://github.com/taucad/tau/blob/main/license). The complete source of Tau is published at
[github.com/taucad/tau](https://github.com/taucad/tau), and that of the GeoSpec engine at
[github.com/taucad/geospec](https://github.com/taucad/geospec).

Tau includes third-party software, listed on this page with its licenses. Each component remains under its own
license, and nothing in our [Terms of Service](/legal/terms) limits the rights those licenses give you.

## Open CASCADE Technology

Tau makes use of, and is based in part on, facilities provided by the **Open CASCADE Technology** software
(OCCT), Copyright © Open CASCADE SAS. OCCT is licensed under the
[GNU Lesser General Public License version 2.1](#gnu-lesser-general-public-license-version-2.1) with the
[Open CASCADE exception version 1.0](#open-cascade-exception-version-1.0), both reproduced in full below.

OCCT runs in the web and desktop apps as WebAssembly and, in the desktop app, as a native library, through these
components:

- The GeoSpec engine (`geospec-engine` 0.7.1), built from OCCT upstream
  revision `3d097a0328e71b826377d4814ab05ec3c3d23871` ([source](https://github.com/taucad/geospec))
- libcascade 3.1.0 ([source](https://github.com/taucad/opencascade.js))
- occt-import-js 0.0.23 ([source](https://github.com/kovacsv/occt-import-js))

You may modify the OCCT portions of Tau for your own use, and reverse engineer them to debug such modifications.
Every Tau web and desktop release on [GitHub Releases](https://github.com/taucad/tau/releases) attaches the
corresponding OCCT source and relink kit, these license texts and the GeoSpec engine notices. The macOS app also
carries the kit inside the app bundle, under `Tau.app/Contents/Resources/SOURCES`. The source of the GeoSpec engine,
including how it builds and links OCCT, is at [github.com/taucad/geospec](https://github.com/taucad/geospec).

## libheif and libde265

The web and desktop apps convert HEIC and HEIF photos with **libheif** and its HEVC decoder **libde265**,
Copyright © Dirk Farin and struktur AG. Both are licensed under the
[GNU Lesser General Public License version 3](#gnu-lesser-general-public-license-version-3), which incorporates
the [GNU General Public License version 3](#gnu-general-public-license-version-3); both are reproduced in full
below. They run as one WebAssembly file, `libheif.wasm`, and only when you attach a HEIC or HEIF image.

The file is taken unmodified from
`libheif-js` 1.23.5 ([source](https://github.com/catdad-experiments/libheif-js)), which builds it from:

- libheif 1.23.5, upstream commit `413e2a87`
  ([source](https://github.com/strukturag/libheif/tree/413e2a87))
- libde265 1.0.15
  ([source](https://github.com/strukturag/libde265/releases/download/v1.0.15/libde265-1.0.15.tar.gz))
- libheif's `scripts/build-emscripten.sh` at that commit, run with Emscripten 3.1.61 by
  [libheif-emscripten](https://github.com/catdad-experiments/libheif-emscripten)

You may modify libheif and libde265, use a modified version with Tau, and reverse engineer Tau to debug such
modifications. `libheif.wasm` is a separate file: the web app fetches it from its own URL, and the desktop app
keeps it outside the app archive, in `app.asar.unpacked`. Tau checks the file against a pinned SHA-256 before it
loads it, so to use a modified build, change that pin in `packages/plugins/heif/src/heif-decoder.ts` and rebuild
Tau from its complete source at [github.com/taucad/tau](https://github.com/taucad/tau).

HEIC images are HEVC-coded. This notice concerns copyright only; it grants no patent license for HEVC.

## Third-Party Packages

The web and desktop apps include the following 997 packages, with the license each declares.
Their copyright notices and full license texts ship inside each package and are available from its source.

| Package | Version | License |
|---------|---------|---------|
| [@agentclientprotocol/claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp) | 0.114.0 | Apache-2.0 |
| [@agentclientprotocol/codex-acp](https://github.com/agentclientprotocol/codex-acp) | 2.13.0 | Apache-2.0 |
| [@agentclientprotocol/sdk](https://github.com/agentclientprotocol/typescript-sdk) | 1.4.0 | Apache-2.0 |
| [@agentclientprotocol/sdk](https://github.com/agentclientprotocol/typescript-sdk) | 2.12.0 | Apache-2.0 |
| [@agentclientprotocol/sdk](https://github.com/agentclientprotocol/typescript-sdk) | 2.12.1 | Apache-2.0 |
| [@ai-sdk/gateway](https://github.com/vercel/ai) | 3.0.212 | Apache-2.0 |
| [@ai-sdk/provider](https://github.com/vercel/ai) | 3.0.18 | Apache-2.0 |
| [@ai-sdk/provider-utils](https://github.com/vercel/ai) | 4.0.57 | Apache-2.0 |
| [@ai-sdk/react](https://github.com/vercel/ai) | 3.0.307 | Apache-2.0 |
| @alcalzone/ansi-tokenize | 0.2.5 | MIT |
| [@anthropic-ai/claude-agent-sdk](https://github.com/anthropics/claude-agent-sdk-typescript) | 0.3.333 | SEE LICENSE IN README.md |
| @anthropic-ai/claude-agent-sdk-{platform} | 0.3.333 | SEE LICENSE IN LICENSE.md |
| [@anthropic-ai/sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime) | 0.0.75 | Apache-2.0 |
| [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript) | 0.129.0 | MIT |
| [@aurigax-ai/ghostty-web](https://github.com/aurigax-ai/ghostty-web) | 0.3.6 | MIT |
| [@aws-sdk/client-bedrock-runtime](https://github.com/aws/aws-sdk-js-v3) | 3.1127.0 | Apache-2.0 |
| [@aws-sdk/core](https://github.com/aws/aws-sdk-js-v3) | 3.978.3 | Apache-2.0 |
| [@aws-sdk/credential-provider-env](https://github.com/aws/aws-sdk-js-v3) | 3.972.74 | Apache-2.0 |
| [@aws-sdk/credential-provider-http](https://github.com/aws/aws-sdk-js-v3) | 3.972.76 | Apache-2.0 |
| [@aws-sdk/credential-provider-ini](https://github.com/aws/aws-sdk-js-v3) | 3.973.19 | Apache-2.0 |
| [@aws-sdk/credential-provider-login](https://github.com/aws/aws-sdk-js-v3) | 3.972.81 | Apache-2.0 |
| [@aws-sdk/credential-provider-node](https://github.com/aws/aws-sdk-js-v3) | 3.972.86 | Apache-2.0 |
| [@aws-sdk/credential-provider-process](https://github.com/aws/aws-sdk-js-v3) | 3.972.74 | Apache-2.0 |
| [@aws-sdk/credential-provider-sso](https://github.com/aws/aws-sdk-js-v3) | 3.973.18 | Apache-2.0 |
| [@aws-sdk/credential-provider-web-identity](https://github.com/aws/aws-sdk-js-v3) | 3.972.80 | Apache-2.0 |
| [@aws-sdk/eventstream-handler-node](https://github.com/aws/aws-sdk-js-v3) | 3.972.36 | Apache-2.0 |
| [@aws-sdk/middleware-eventstream](https://github.com/aws/aws-sdk-js-v3) | 3.972.31 | Apache-2.0 |
| [@aws-sdk/middleware-websocket](https://github.com/aws/aws-sdk-js-v3) | 3.972.56 | Apache-2.0 |
| [@aws-sdk/nested-clients](https://github.com/aws/aws-sdk-js-v3) | 3.997.48 | Apache-2.0 |
| [@aws-sdk/signature-v4-multi-region](https://github.com/aws/aws-sdk-js-v3) | 3.996.48 | Apache-2.0 |
| [@aws-sdk/token-providers](https://github.com/aws/aws-sdk-js-v3) | 3.1127.0 | Apache-2.0 |
| [@aws-sdk/token-providers](https://github.com/aws/aws-sdk-js-v3) | 3.1150.0 | Apache-2.0 |
| [@aws-sdk/types](https://github.com/aws/aws-sdk-js-v3) | 3.974.6 | Apache-2.0 |
| [@aws-sdk/xml-builder](https://github.com/aws/aws-sdk-js-v3) | 3.972.41 | Apache-2.0 |
| [@aws/lambda-invoke-store](https://github.com/awslabs/aws-lambda-invoke-store) | 0.3.0 | Apache-2.0 |
| [@babel/runtime](https://github.com/babel/babel) | 7.29.10 | MIT |
| [@babel/runtime](https://github.com/babel/babel) | 8.0.7 | MIT |
| [@base-ui/react](https://github.com/mui/base-ui) | 1.9.0 | MIT |
| [@base-ui/utils](https://github.com/mui/base-ui) | 0.5.0 | MIT |
| [@better-auth-ui/core](https://github.com/better-auth-ui/better-auth-ui) | 1.7.29 | Not declared |
| [@better-auth-ui/react](https://github.com/better-auth-ui/better-auth-ui) | 1.7.29 | Not declared |
| [@better-auth/api-key](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/core](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/drizzle-adapter](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/kysely-adapter](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/memory-adapter](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/mongo-adapter](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/prisma-adapter](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/telemetry](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [@better-auth/utils](https://github.com/better-auth/utils) | 0.4.2 | MIT |
| [@better-auth/utils](https://github.com/better-auth/utils) | 0.5.0 | MIT |
| [@better-fetch/fetch](https://github.com/better-auth/better-fetch) | 1.3.2 | MIT |
| [@cfworker/json-schema](https://github.com/cfworker/cfworker) | 4.1.1 | MIT |
| [@classcad/smlibwasm](https://github.com/awv-informatik/smlibpy) | 0.6.2 | MIT AND Apache-2.0 AND OFL-1.1 |
| [@codemirror/autocomplete](https://code.haverbeke.berlin/codemirror/autocomplete) | 6.20.4 | MIT |
| [@codemirror/commands](https://code.haverbeke.berlin/codemirror/commands) | 6.11.1 | MIT |
| [@codemirror/lang-cpp](https://github.com/codemirror/lang-cpp) | 6.0.3 | MIT |
| [@codemirror/lang-css](https://github.com/codemirror/lang-css) | 6.3.1 | MIT |
| [@codemirror/lang-html](https://code.haverbeke.berlin/codemirror/lang-html) | 6.4.12 | MIT |
| [@codemirror/lang-javascript](https://github.com/codemirror/lang-javascript) | 6.2.5 | MIT |
| [@codemirror/lang-json](https://github.com/codemirror/lang-json) | 6.0.2 | MIT |
| [@codemirror/lang-markdown](https://code.haverbeke.berlin/codemirror/lang-markdown) | 6.5.2 | MIT |
| [@codemirror/lang-python](https://github.com/codemirror/lang-python) | 6.2.1 | MIT |
| [@codemirror/lang-yaml](https://github.com/codemirror/lang-yaml) | 6.1.3 | MIT |
| [@codemirror/language](https://code.haverbeke.berlin/codemirror/language) | 6.13.1 | MIT |
| [@codemirror/lint](https://code.haverbeke.berlin/codemirror/lint) | 6.9.7 | MIT |
| [@codemirror/search](https://code.haverbeke.berlin/codemirror/search) | 6.7.2 | MIT |
| [@codemirror/state](https://code.haverbeke.berlin/codemirror/state) | 6.7.6 | MIT |
| [@codemirror/streamparser](https://code.haverbeke.berlin/codemirror/streamparser) | 6.0.0 | MIT |
| [@codemirror/view](https://code.haverbeke.berlin/codemirror/view) | 6.43.15 | MIT |
| [@cspotcode/source-map-support](https://github.com/cspotcode/node-source-map-support) | 0.8.1 | MIT |
| [@date-fns/tz](https://github.com/date-fns/date-fns) | 1.5.0 | MIT |
| [@dimforge/rapier3d-compat](https://github.com/dimforge/rapier.js) | 0.12.0 | Apache-2.0 |
| [@earendil-works/pi-agent-core](https://github.com/earendil-works/pi) | 1.4.0 | MIT |
| [@earendil-works/pi-ai](https://github.com/earendil-works/pi) | 1.4.0 | MIT |
| [@earendil-works/pi-telemetry](https://github.com/earendil-works/pi) | 1.4.0 | MIT |
| [@esbuild/{platform}](https://github.com/evanw/esbuild) | 0.28.2 | MIT |
| [@floating-ui/core](https://github.com/floating-ui/floating-ui) | 1.8.0 | MIT |
| [@floating-ui/dom](https://github.com/floating-ui/floating-ui) | 1.8.0 | MIT |
| [@floating-ui/react-dom](https://github.com/floating-ui/floating-ui) | 2.1.9 | MIT |
| [@floating-ui/utils](https://github.com/floating-ui/floating-ui) | 0.2.12 | MIT |
| [@gltf-transform/core](https://github.com/donmccurdy/glTF-Transform) | 4.5.1 | MIT |
| [@gltf-transform/extensions](https://github.com/donmccurdy/glTF-Transform) | 4.5.1 | MIT |
| [@gltf-transform/functions](https://github.com/donmccurdy/glTF-Transform) | 4.5.1 | MIT |
| [@google/genai](https://github.com/googleapis/js-genai) | 2.21.0 | Apache-2.0 |
| [@hono/node-server](https://github.com/honojs/node-server) | 2.1.4 | MIT |
| [@img/colour](https://github.com/lovell/colour) | 1.1.0 | MIT |
| [@img/sharp-{platform}](https://github.com/lovell/sharp) | 0.35.5 | Apache-2.0 |
| [@img/sharp-libvips-{platform}](https://github.com/lovell/sharp-libvips) | 1.3.4 | LGPL-3.0-or-later |
| @isaacs/nonrecursive-glob-match | 1.1.0 | BlueOak-1.0.0 |
| [@jridgewell/resolve-uri](https://github.com/jridgewell/resolve-uri) | 3.1.2 | MIT |
| [@jridgewell/sourcemap-codec](https://github.com/jridgewell/sourcemaps) | 1.6.0 | MIT |
| [@jridgewell/trace-mapping](https://github.com/jridgewell/sourcemaps) | 0.3.31 | MIT |
| [@jridgewell/trace-mapping](https://github.com/jridgewell/trace-mapping) | 0.3.9 | MIT |
| [@jscad/modeling](https://github.com/jscad/OpenJSCAD.org) | 2.13.0 | MIT |
| @jscadui/3mf-export | 0.5.0 | MIT |
| [@json-structure/sdk](https://github.com/json-structure/sdk) | 0.7.0 | MIT |
| [@jsquash/avif](https://github.com/jamsinclair/jSquash) | 2.1.1 | Apache-2.0 |
| [@jsquash/jpeg](https://github.com/jamsinclair/jSquash) | 1.6.0 | Apache-2.0 |
| [@jsquash/png](https://github.com/jamsinclair/jSquash) | 3.1.1 | Apache-2.0 |
| @jsquash/resize | 2.1.1 | Apache-2.0 |
| [@jsquash/webp](https://github.com/jamsinclair/jSquash) | 1.5.0 | Apache-2.0 |
| [@kittycad/lib](https://github.com/KittyCAD/kittycad.ts) | 2.0.48 | MIT |
| [@lezer/common](https://code.haverbeke.berlin/lezer/common) | 1.5.4 | MIT |
| [@lezer/cpp](https://code.haverbeke.berlin/lezer/cpp) | 1.1.6 | MIT |
| [@lezer/css](https://code.haverbeke.berlin/lezer/css) | 1.3.9 | MIT |
| [@lezer/highlight](https://code.haverbeke.berlin/lezer/highlight) | 1.2.5 | MIT |
| [@lezer/html](https://github.com/lezer-parser/html) | 1.3.13 | MIT |
| [@lezer/javascript](https://code.haverbeke.berlin/lezer/javascript) | 1.5.6 | MIT |
| [@lezer/json](https://github.com/lezer-parser/json) | 1.0.3 | MIT |
| [@lezer/lr](https://code.haverbeke.berlin/lezer/lr) | 1.4.11 | MIT |
| [@lezer/markdown](https://code.haverbeke.berlin/lezer/markdown) | 1.8.1 | MIT |
| [@lezer/python](https://code.haverbeke.berlin/lezer/python) | 1.1.19 | MIT |
| [@lezer/yaml](https://github.com/lezer-parser/yaml) | 1.0.4 | MIT |
| [@lhncbc/ucum-lhc](https://github.com/lhncbc/ucum-lhc) | 7.1.10 | SEE LICENSE IN LICENSE.md |
| [@marijn/find-cluster-break](https://code.haverbeke.berlin/marijn/find-cluster-break) | 1.0.4 | MIT |
| @mediapipe/tasks-vision | 0.10.17 | Apache-2.0 |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) | 1.32.1 | MIT |
| [@monogrid/gainmap-js](https://github.com/MONOGRID/gainmap-js) | 3.4.0 | MIT |
| [@msgpack/msgpack](https://github.com/msgpack/msgpack-javascript) | 3.1.3 | ISC |
| [@napi-rs/keyring](https://github.com/Brooooooklyn/keyring-node) | 2.1.2 | MIT |
| [@napi-rs/keyring-{platform}](https://github.com/Brooooooklyn/keyring-node) | 2.1.2 | MIT |
| [@noble/ciphers](https://github.com/paulmillr/noble-ciphers) | 2.4.0 | MIT |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes) | 2.4.0 | MIT |
| [@nodable/entities](https://github.com/nodable/val-parsers) | 3.1.0 | MIT |
| [@nx/devkit](https://github.com/nrwl/nx) | 24.1.0 | MIT |
| [@openai/codex](https://github.com/openai/codex) | 0.172.0 | Apache-2.0 |
| [@opentelemetry/api](https://github.com/open-telemetry/opentelemetry-js) | 1.9.1 | Apache-2.0 |
| [@opentelemetry/api-logs](https://github.com/open-telemetry/opentelemetry-js) | 0.220.0 | Apache-2.0 |
| [@opentelemetry/core](https://github.com/open-telemetry/opentelemetry-js) | 2.12.0 | Apache-2.0 |
| [@opentelemetry/instrumentation](https://github.com/open-telemetry/opentelemetry-js) | 0.220.0 | Apache-2.0 |
| [@opentelemetry/resources](https://github.com/open-telemetry/opentelemetry-js) | 2.12.0 | Apache-2.0 |
| [@opentelemetry/sdk-trace](https://github.com/open-telemetry/opentelemetry-js) | 2.12.0 | Apache-2.0 |
| [@opentelemetry/sdk-trace-base](https://github.com/open-telemetry/opentelemetry-js) | 2.12.0 | Apache-2.0 |
| [@opentelemetry/semantic-conventions](https://github.com/open-telemetry/opentelemetry-js) | 1.43.0 | Apache-2.0 |
| [@panzoom/panzoom](https://github.com/timmywil/panzoom) | 4.6.2 | MIT |
| [@parcel/watcher](https://github.com/parcel-bundler/watcher) | 2.6.0 | MIT |
| [@parcel/watcher-{platform}](https://github.com/parcel-bundler/watcher) | 2.6.0 | MIT |
| [@pondwader/socks5-server](https://github.com/PondWader/node-socks5-server) | 1.0.10 | MIT |
| [@protobufjs/aspromise](https://github.com/dcodeIO/protobuf.js) | 1.1.2 | BSD-3-Clause |
| [@protobufjs/base64](https://github.com/dcodeIO/protobuf.js) | 1.1.2 | BSD-3-Clause |
| [@protobufjs/codegen](https://github.com/dcodeIO/protobuf.js) | 2.0.5 | BSD-3-Clause |
| [@protobufjs/eventemitter](https://github.com/dcodeIO/protobuf.js) | 1.1.1 | BSD-3-Clause |
| [@protobufjs/fetch](https://github.com/dcodeIO/protobuf.js) | 1.1.1 | BSD-3-Clause |
| [@protobufjs/float](https://github.com/dcodeIO/protobuf.js) | 1.0.2 | BSD-3-Clause |
| [@protobufjs/path](https://github.com/dcodeIO/protobuf.js) | 1.1.2 | BSD-3-Clause |
| [@protobufjs/pool](https://github.com/dcodeIO/protobuf.js) | 1.1.0 | BSD-3-Clause |
| [@protobufjs/utf8](https://github.com/protobufjs/protobuf.js) | 1.1.2 | BSD-3-Clause |
| [@radix-ui/number](https://github.com/radix-ui/primitives) | 1.1.3 | MIT |
| [@radix-ui/primitive](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-accessible-icon](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-accordion](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-alert-dialog](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-arrow](https://github.com/radix-ui/primitives) | 1.1.17 | MIT |
| [@radix-ui/react-aspect-ratio](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-avatar](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-checkbox](https://github.com/radix-ui/primitives) | 1.4.0 | MIT |
| [@radix-ui/react-collapsible](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-collection](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-compose-refs](https://github.com/radix-ui/primitives) | 1.1.5 | MIT |
| [@radix-ui/react-context](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-context-menu](https://github.com/radix-ui/primitives) | 2.4.0 | MIT |
| [@radix-ui/react-dialog](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-direction](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-dismissable-layer](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-dropdown-menu](https://github.com/radix-ui/primitives) | 2.2.0 | MIT |
| [@radix-ui/react-focus-guards](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-focus-scope](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-form](https://github.com/radix-ui/primitives) | 0.3.0 | MIT |
| [@radix-ui/react-hover-card](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-id](https://github.com/radix-ui/primitives) | 1.1.4 | MIT |
| [@radix-ui/react-label](https://github.com/radix-ui/primitives) | 2.1.17 | MIT |
| [@radix-ui/react-menu](https://github.com/radix-ui/primitives) | 2.2.0 | MIT |
| [@radix-ui/react-menubar](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-navigation-menu](https://github.com/radix-ui/primitives) | 1.4.0 | MIT |
| [@radix-ui/react-one-time-password-field](https://github.com/radix-ui/primitives) | 0.2.0 | MIT |
| [@radix-ui/react-password-toggle-field](https://github.com/radix-ui/primitives) | 0.2.0 | MIT |
| [@radix-ui/react-popover](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-popper](https://github.com/radix-ui/primitives) | 1.4.0 | MIT |
| [@radix-ui/react-portal](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-presence](https://github.com/radix-ui/primitives) | 1.1.11 | MIT |
| [@radix-ui/react-primitive](https://github.com/radix-ui/primitives) | 2.2.0 | MIT |
| [@radix-ui/react-progress](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-radio-group](https://github.com/radix-ui/primitives) | 1.5.0 | MIT |
| [@radix-ui/react-roving-focus](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-scroll-area](https://github.com/radix-ui/primitives) | 1.4.0 | MIT |
| [@radix-ui/react-select](https://github.com/radix-ui/primitives) | 2.4.0 | MIT |
| [@radix-ui/react-separator](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-slider](https://github.com/radix-ui/primitives) | 1.6.0 | MIT |
| [@radix-ui/react-slot](https://github.com/radix-ui/primitives) | 1.5.0 | MIT |
| [@radix-ui/react-switch](https://github.com/radix-ui/primitives) | 1.4.0 | MIT |
| [@radix-ui/react-tabs](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-toast](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-toggle](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-toggle-group](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-toolbar](https://github.com/radix-ui/primitives) | 1.2.0 | MIT |
| [@radix-ui/react-tooltip](https://github.com/radix-ui/primitives) | 1.4.0 | MIT |
| [@radix-ui/react-use-callback-ref](https://github.com/radix-ui/primitives) | 1.1.5 | MIT |
| [@radix-ui/react-use-controllable-state](https://github.com/radix-ui/primitives) | 1.3.0 | MIT |
| [@radix-ui/react-use-effect-event](https://github.com/radix-ui/primitives) | 0.0.5 | MIT |
| [@radix-ui/react-use-escape-keydown](https://github.com/radix-ui/primitives) | 1.1.6 | MIT |
| [@radix-ui/react-use-is-hydrated](https://github.com/radix-ui/primitives) | 0.1.3 | MIT |
| [@radix-ui/react-use-layout-effect](https://github.com/radix-ui/primitives) | 1.1.4 | MIT |
| [@radix-ui/react-use-previous](https://github.com/radix-ui/primitives) | 1.1.4 | MIT |
| [@radix-ui/react-use-rect](https://github.com/radix-ui/primitives) | 1.1.4 | MIT |
| [@radix-ui/react-use-size](https://github.com/radix-ui/primitives) | 1.1.5 | MIT |
| [@radix-ui/react-visually-hidden](https://github.com/radix-ui/primitives) | 1.2.13 | MIT |
| [@radix-ui/rect](https://github.com/radix-ui/primitives) | 1.1.3 | MIT |
| [@react-router/express](https://github.com/remix-run/react-router) | 8.5.1 | MIT |
| [@react-router/node](https://github.com/remix-run/react-router) | 8.5.1 | MIT |
| [@react-three/drei](https://github.com/pmndrs/drei) | 10.7.9 | MIT |
| [@reduxjs/toolkit](https://github.com/reduxjs/redux-toolkit) | 2.13.0 | MIT |
| [@remix-run/node-fetch-server](https://github.com/remix-run/remix) | 0.14.2 | MIT |
| [@remix-run/route-pattern](https://github.com/remix-run/remix) | 0.22.1 | MIT |
| [@resvg/resvg-wasm](https://github.com/yisibl/resvg-js) | 2.6.2 | MPL-2.0 |
| [@rjsf/core](https://github.com/rjsf-team/react-jsonschema-form) | 6.11.0 | Apache-2.0 |
| [@rjsf/utils](https://github.com/rjsf-team/react-jsonschema-form) | 6.11.0 | Apache-2.0 |
| [@rjsf/validator-ajv8](https://github.com/rjsf-team/react-jsonschema-form) | 6.11.0 | Apache-2.0 |
| [@sentry/browser](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/browser-utils](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/conventions](https://github.com/getsentry/sentry-conventions) | 0.16.0 | MIT |
| [@sentry/core](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/electron](https://github.com/getsentry/sentry-electron) | 7.20.0 | MIT |
| [@sentry/feedback](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/node](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/node-core](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/opentelemetry](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/react](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/replay](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/replay-canvas](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@sentry/server-utils](https://github.com/getsentry/sentry-javascript) | 10.75.0 | MIT |
| [@smithy/core](https://github.com/smithy-lang/smithy-typescript) | 3.35.2 | Apache-2.0 |
| [@smithy/credential-provider-imds](https://github.com/smithy-lang/smithy-typescript) | 4.5.2 | Apache-2.0 |
| [@smithy/fetch-http-handler](https://github.com/smithy-lang/smithy-typescript) | 5.8.0 | Apache-2.0 |
| [@smithy/node-http-handler](https://github.com/smithy-lang/smithy-typescript) | 4.12.1 | Apache-2.0 |
| [@smithy/signature-v4](https://github.com/smithy-lang/smithy-typescript) | 5.7.4 | Apache-2.0 |
| [@smithy/types](https://github.com/smithy-lang/smithy-typescript) | 4.19.0 | Apache-2.0 |
| [@stablelib/base64](https://github.com/StableLib/stablelib) | 1.0.1 | MIT |
| [@standard-schema/spec](https://github.com/standard-schema/standard-schema) | 1.1.0 | MIT |
| [@standard-schema/utils](https://github.com/standard-schema/standard-schema) | 0.3.0 | MIT |
| [@streamdown/cjk](https://github.com/vercel/streamdown) | 1.0.4 | Apache-2.0 |
| [@streamdown/math](https://github.com/vercel/streamdown) | 1.0.3 | Apache-2.0 |
| [@tanstack/devtools-event-client](https://github.com/TanStack/devtools) | 0.4.4 | MIT |
| [@tanstack/pacer](https://github.com/TanStack/pacer) | 0.21.1 | MIT |
| [@tanstack/query-core](https://github.com/TanStack/query) | 5.104.2 | MIT |
| [@tanstack/react-pacer](https://github.com/TanStack/pacer) | 0.22.1 | MIT |
| [@tanstack/react-query](https://github.com/TanStack/query) | 5.104.2 | MIT |
| [@tanstack/react-store](https://github.com/TanStack/store) | 0.11.2 | MIT |
| [@tanstack/react-table](https://github.com/TanStack/table) | 8.21.3 | MIT |
| [@tanstack/react-virtual](https://github.com/TanStack/virtual) | 3.14.17 | MIT |
| [@tanstack/store](https://github.com/TanStack/store) | 0.11.2 | MIT |
| [@tanstack/table-core](https://github.com/TanStack/table) | 8.21.3 | MIT |
| [@tanstack/virtual-core](https://github.com/TanStack/virtual) | 3.19.2 | MIT |
| [@taucad/kcl-wasm-lib](https://github.com/taucad/modeling-app) | 0.1.192 | MIT |
| [@taulabs/openrscad-engine](https://github.com/taucad/openrscad) | 0.11.0-beta.6 | Apache-2.0 OR MIT |
| [@taulabs/openrscad-engine-{platform}](https://github.com/taucad/openrscad) | 0.11.0-beta.6 | Apache-2.0 OR MIT |
| [@taulabs/replicad](https://github.com/taucad/replicad) | 1.2.1-taulabs.5 | MIT |
| [@taulabs/replicad-opencascadejs](https://github.com/taucad/replicad) | 1.2.1-taulabs.7 | MIT |
| [@taulabs/three-viewport-gizmo](https://github.com/taucad/three-viewport-gizmo) | 3.0.1 | MIT |
| [@tiptap/core](https://github.com/ueberdosis/tiptap) | 3.31.4 | MIT |
| [@tiptap/extension-bubble-menu](https://github.com/ueberdosis/tiptap) | 3.31.4 | MIT |
| [@tiptap/extension-floating-menu](https://github.com/ueberdosis/tiptap) | 3.31.4 | MIT |
| [@tiptap/pm](https://github.com/ueberdosis/tiptap) | 3.31.4 | MIT |
| [@tiptap/react](https://github.com/ueberdosis/tiptap) | 3.31.4 | MIT |
| [@tiptap/suggestion](https://github.com/ueberdosis/tiptap) | 3.31.4 | MIT |
| [@tscircuit/manifold-2d](https://github.com/tscircuit/manifold-2d) | 0.0.8 | Apache-2.0 |
| [@tsconfig/node10](https://github.com/tsconfig/bases) | 1.0.13 | MIT |
| [@tsconfig/node12](https://github.com/tsconfig/bases) | 1.0.11 | MIT |
| [@tsconfig/node14](https://github.com/tsconfig/bases) | 1.0.3 | MIT |
| [@tsconfig/node16](https://github.com/tsconfig/bases) | 1.0.4 | MIT |
| [@tweenjs/tween.js](https://github.com/tweenjs/tween.js) | 23.1.3 | MIT |
| [@types/d3-array](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.2.2 | MIT |
| [@types/d3-color](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.1.3 | MIT |
| [@types/d3-ease](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.2 | MIT |
| [@types/d3-interpolate](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.4 | MIT |
| [@types/d3-path](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.1.1 | MIT |
| [@types/d3-scale](https://github.com/DefinitelyTyped/DefinitelyTyped) | 4.0.9 | MIT |
| [@types/d3-shape](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.2.0 | MIT |
| [@types/d3-time](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.4 | MIT |
| [@types/d3-timer](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.2 | MIT |
| [@types/debug](https://github.com/DefinitelyTyped/DefinitelyTyped) | 4.1.13 | MIT |
| [@types/draco3d](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.4.10 | MIT |
| [@types/emscripten](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.41.6 | MIT |
| [@types/estree](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.0.9 | MIT |
| [@types/estree-jsx](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.0.5 | MIT |
| [@types/hast](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.5 | MIT |
| [@types/json-schema](https://github.com/DefinitelyTyped/DefinitelyTyped) | 7.0.15 | MIT |
| [@types/katex](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.16.8 | MIT |
| [@types/mdast](https://github.com/DefinitelyTyped/DefinitelyTyped) | 4.0.4 | MIT |
| [@types/ms](https://github.com/DefinitelyTyped/DefinitelyTyped) | 2.1.0 | MIT |
| [@types/ndarray](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.1.0 | MIT |
| [@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) | 24.0.15 | MIT |
| [@types/offscreencanvas](https://github.com/DefinitelyTyped/DefinitelyTyped) | 2019.7.3 | MIT |
| [@types/opentype.js](https://github.com/DefinitelyTyped/DefinitelyTyped) | 1.3.10 | MIT |
| [@types/readable-stream](https://github.com/DefinitelyTyped/DefinitelyTyped) | 4.0.25 | MIT |
| [@types/retry](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.12.0 | MIT |
| [@types/stats.js](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.17.4 | MIT |
| [@types/three](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.184.1 | MIT |
| [@types/trusted-types](https://github.com/DefinitelyTyped/DefinitelyTyped) | 2.0.7 | MIT |
| [@types/unist](https://github.com/DefinitelyTyped/DefinitelyTyped) | 2.0.11 | MIT |
| [@types/unist](https://github.com/DefinitelyTyped/DefinitelyTyped) | 3.0.3 | MIT |
| [@types/use-sync-external-store](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.0.6 | MIT |
| [@types/webxr](https://github.com/DefinitelyTyped/DefinitelyTyped) | 0.5.24 | MIT |
| [@types/ws](https://github.com/DefinitelyTyped/DefinitelyTyped) | 8.18.2 | MIT |
| [@ungap/structured-clone](https://github.com/ungap/structured-clone) | 1.4.0 | ISC |
| [@use-gesture/core](https://github.com/pmndrs/use-gesture) | 10.3.1 | MIT |
| [@use-gesture/react](https://github.com/pmndrs/use-gesture) | 10.3.1 | MIT |
| [@vercel/oidc](https://github.com/vercel/vercel) | 3.2.0 | Apache-2.0 |
| [@vscode/codicons](https://github.com/microsoft/vscode-codicons) | 0.0.46-24 | CC-BY-4.0 |
| [@vscode/l10n](https://github.com/Microsoft/vscode-l10n) | 0.0.18 | MIT |
| [@x0k/json-schema-merge](https://github.com/x0k/json-schema-merge) | 1.1.0 | MIT |
| [@xstate/react](https://github.com/statelyai/xstate) | 7.0.0-alpha.3 | MIT |
| [abort-controller](https://github.com/mysticatea/abort-controller) | 3.0.0 | MIT |
| [accepts](https://github.com/jshttp/accepts) | 2.0.0 | MIT |
| [acorn](https://github.com/acornjs/acorn) | 8.19.0 | MIT |
| [acorn-walk](https://github.com/acornjs/acorn) | 8.3.5 | MIT |
| [agent-base](https://github.com/TooTallNate/proxy-agents) | 7.1.4 | MIT |
| [agent-base](https://github.com/TooTallNate/proxy-agents) | 9.0.0 | MIT |
| [ai](https://github.com/vercel/ai) | 6.0.304 | Apache-2.0 |
| [ajv](https://github.com/ajv-validator/ajv) | 8.20.0 | MIT |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats) | 2.1.1 | MIT |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats) | 3.0.1 | MIT |
| [ansi-escapes](https://github.com/sindresorhus/ansi-escapes) | 7.3.0 | MIT |
| [ansi-regex](https://github.com/chalk/ansi-regex) | 6.4.0 | MIT |
| [ansi-styles](https://github.com/chalk/ansi-styles) | 6.2.3 | MIT |
| [anynum](https://github.com/NaturalIntelligence/anynum) | 1.0.1 | MIT |
| [arg](https://github.com/zeit/arg) | 4.1.3 | MIT |
| [argparse](https://github.com/nodeca/argparse) | 2.0.1 | Python-2.0 |
| [aria-hidden](https://github.com/theKashey/aria-hidden) | 1.2.6 | MIT |
| [async-lock](https://github.com/rogierschouten/async-lock) | 1.4.1 | MIT |
| [atomic-sleep](https://github.com/davidmarkclements/atomic-sleep) | 1.0.0 | MIT |
| [attr-accept](https://github.com/react-dropzone/attr-accept) | 2.2.5 | MIT |
| [auto-bind](https://github.com/sindresorhus/auto-bind) | 5.0.1 | MIT |
| [available-typed-arrays](https://github.com/inspect-js/available-typed-arrays) | 1.0.7 | MIT |
| [bail](https://github.com/wooorm/bail) | 2.0.2 | MIT |
| [balanced-match](https://github.com/juliangruber/balanced-match) | 4.0.4 | MIT |
| [base64-js](https://github.com/beatgammit/base64-js) | 1.5.1 | MIT |
| [basic-ftp](https://github.com/patrickjuchli/basic-ftp) | 6.2.1 | MIT |
| [better-auth](https://github.com/better-auth/better-auth) | 1.7.7 | MIT |
| [better-call](https://github.com/better-auth/better-call) | 1.4.0 | MIT |
| [bidi-js](https://github.com/lojjic/bidi-js) | 1.1.0 | MIT |
| [bignumber.js](https://github.com/MikeMcl/bignumber.js) | 9.3.1 | MIT |
| [bl](https://github.com/rvagg/bl) | 6.1.6 | MIT |
| [body-parser](https://github.com/expressjs/body-parser) | 2.3.0 | MIT |
| [bowser](https://github.com/bowser-js/bowser) | 2.14.1 | MIT |
| [brace-expansion](https://github.com/juliangruber/brace-expansion) | 5.0.12 | MIT |
| [broker-factory](https://github.com/chrisguttandin/broker-factory) | 3.1.15 | MIT |
| [bson](https://github.com/mongodb/js-bson) | 6.10.4 | Apache-2.0 |
| [buffer](https://github.com/feross/buffer) | 6.0.3 | MIT |
| [buffer-equal-constant-time](https://github.com/goinstant/buffer-equal-constant-time) | 1.0.1 | BSD-3-Clause |
| [buffer-from](https://github.com/LinusU/buffer-from) | 1.1.2 | MIT |
| [builder-util-runtime](https://github.com/electron-userland/electron-builder) | 9.7.0 | MIT |
| [bundle-name](https://github.com/sindresorhus/bundle-name) | 4.1.1 | MIT |
| [bytes](https://github.com/visionmedia/bytes.js) | 3.1.2 | MIT |
| [cadmpeg-ts](https://github.com/taucad/cadmpeg-ts) | 0.1.0-beta.5 | Apache-2.0 |
| [cadmpeg-ts-{platform}](https://github.com/taucad/cadmpeg-ts) | 0.1.0-beta.5 | Apache-2.0 |
| [call-bind](https://github.com/ljharb/call-bind) | 1.0.9 | MIT |
| [call-bind-apply-helpers](https://github.com/ljharb/call-bind-apply-helpers) | 1.0.2 | MIT |
| [call-bound](https://github.com/ljharb/call-bound) | 1.0.4 | MIT |
| [camera-controls](https://github.com/yomotsu/camera-controls) | 3.1.2 | MIT |
| [ccount](https://github.com/wooorm/ccount) | 2.0.1 | MIT |
| [cdn-resolve](https://github.com/luxass/cdn-resolve) | 2.1.2 | MIT |
| [chalk](https://github.com/chalk/chalk) | 5.6.2 | MIT |
| [character-entities](https://github.com/wooorm/character-entities) | 2.0.2 | MIT |
| [character-entities-html4](https://github.com/wooorm/character-entities-html4) | 2.1.0 | MIT |
| [character-entities-legacy](https://github.com/wooorm/character-entities-legacy) | 3.0.0 | MIT |
| [character-reference-invalid](https://github.com/wooorm/character-reference-invalid) | 2.0.1 | MIT |
| [citty](https://github.com/unjs/citty) | 0.2.2 | MIT |
| [cjs-module-lexer](https://github.com/nodejs/cjs-module-lexer) | 2.3.0 | MIT |
| [class-variance-authority](https://github.com/joe-bell/cva) | 0.7.1 | Apache-2.0 |
| [clean-git-ref](https://github.com/TheSavior/clean-git-ref) | 2.0.1 | Apache-2.0 |
| [cli-boxes](https://github.com/sindresorhus/cli-boxes) | 3.0.0 | MIT |
| [cli-cursor](https://github.com/sindresorhus/cli-cursor) | 4.0.0 | MIT |
| [cli-truncate](https://github.com/sindresorhus/cli-truncate) | 5.2.0 | MIT |
| [clipper2-ts](https://github.com/countertype/clipper2-ts) | 2.0.1-17 | BSL-1.0 |
| [clipper2-wasm](https://github.com/ErikSom/Clipper2-WASM) | 0.4.0 | BSL-1.0 |
| [clsx](https://github.com/lukeed/clsx) | 2.1.1 | MIT |
| [cmdk](https://github.com/pacocoursey/cmdk) | 1.0.4 | MIT |
| [code-excerpt](https://github.com/vadimdemedes/code-excerpt) | 4.0.0 | MIT |
| [coffeescript](https://github.com/jashkenas/coffeescript) | 2.7.0 | MIT |
| [colorette](https://github.com/jorgebucaran/colorette) | 2.0.20 | MIT |
| [comma-separated-tokens](https://github.com/wooorm/comma-separated-tokens) | 2.0.3 | MIT |
| [commander](https://github.com/tj/commander.js) | 12.1.0 | MIT |
| [commander](https://github.com/tj/commander.js) | 13.1.0 | MIT |
| [commander](https://github.com/tj/commander.js) | 8.3.0 | MIT |
| [commist](https://github.com/mcollina/commist) | 3.2.0 | MIT |
| [compressible](https://github.com/jshttp/compressible) | 2.0.18 | MIT |
| [compression](https://github.com/expressjs/compression) | 1.8.2 | MIT |
| concat-stream | 2.0.0 | MIT |
| [consola](https://github.com/unjs/consola) | 3.4.2 | MIT |
| [content-disposition](https://github.com/jshttp/content-disposition) | 2.0.1 | MIT |
| [content-type](https://github.com/jshttp/content-type) | 1.0.5 | MIT |
| [content-type](https://github.com/jshttp/content-type) | 2.1.0 | MIT |
| [convert-source-map](https://github.com/thlorenz/convert-source-map) | 2.0.0 | MIT |
| [convert-to-spaces](https://github.com/vadimdemedes/convert-to-spaces) | 2.0.1 | MIT |
| [cookie](https://github.com/jshttp/cookie) | 0.7.2 | MIT |
| [cookie-es](https://github.com/unjs/cookie-es) | 3.1.1 | MIT |
| [cookie-signature](https://github.com/visionmedia/node-cookie-signature) | 1.2.2 | MIT |
| [core-util-is](https://github.com/isaacs/core-util-is) | 1.0.3 | MIT |
| [cors](https://github.com/expressjs/cors) | 2.8.6 | MIT |
| [crc-32](https://github.com/SheetJS/js-crc32) | 1.2.2 | Apache-2.0 |
| [create-require](https://github.com/nuxt-contrib/create-require) | 1.1.1 | MIT |
| [crelt](https://code.haverbeke.berlin/marijn/crelt) | 1.0.7 | MIT |
| [cross-env](https://github.com/kentcdodds/cross-env) | 7.0.3 | MIT |
| [cross-spawn](https://github.com/moxystudio/node-cross-spawn) | 7.0.6 | MIT |
| [csv-parse](https://github.com/adaltas/node-csv) | 7.0.3 | MIT |
| csv-stringify | 1.1.2 | BSD-3-Clause |
| [culori](https://github.com/Evercoder/culori) | 4.0.2 | MIT |
| [cwise-compiler](https://github.com/scijs/cwise-compiler) | 1.1.3 | MIT |
| [d3-array](https://github.com/d3/d3-array) | 3.2.4 | ISC |
| [d3-color](https://github.com/d3/d3-color) | 3.1.0 | ISC |
| [d3-ease](https://github.com/d3/d3-ease) | 3.0.1 | BSD-3-Clause |
| [d3-format](https://github.com/d3/d3-format) | 3.1.2 | ISC |
| [d3-interpolate](https://github.com/d3/d3-interpolate) | 3.0.1 | ISC |
| [d3-path](https://github.com/d3/d3-path) | 3.1.0 | ISC |
| [d3-scale](https://github.com/d3/d3-scale) | 4.0.2 | ISC |
| [d3-shape](https://github.com/d3/d3-shape) | 3.2.0 | ISC |
| [d3-time](https://github.com/d3/d3-time) | 3.1.0 | ISC |
| [d3-time-format](https://github.com/d3/d3-time-format) | 4.1.0 | ISC |
| [d3-timer](https://github.com/d3/d3-timer) | 3.0.1 | ISC |
| [data-uri-to-buffer](https://github.com/TooTallNate/node-data-uri-to-buffer) | 4.0.1 | MIT |
| [date-fns](https://github.com/date-fns/date-fns) | 4.4.0 | MIT |
| [dateformat](https://github.com/felixge/node-dateformat) | 4.6.3 | MIT |
| [debug](https://github.com/visionmedia/debug) | 2.6.9 | MIT |
| [debug](https://github.com/debug-js/debug) | 4.4.3 | MIT |
| [decimal.js-light](https://github.com/MikeMcl/decimal.js-light) | 2.5.1 | MIT |
| [decode-named-character-reference](https://github.com/wooorm/decode-named-character-reference) | 1.3.0 | MIT |
| [decompress-response](https://github.com/sindresorhus/decompress-response) | 6.0.0 | MIT |
| [deepmerge](https://github.com/TehShrike/deepmerge) | 4.3.1 | MIT |
| [default-browser](https://github.com/sindresorhus/default-browser) | 5.5.1 | MIT |
| [default-browser-id](https://github.com/sindresorhus/default-browser-id) | 5.0.1 | MIT |
| [define-data-property](https://github.com/ljharb/define-data-property) | 1.1.4 | MIT |
| [define-lazy-prop](https://github.com/sindresorhus/define-lazy-prop) | 3.0.0 | MIT |
| [defu](https://github.com/unjs/defu) | 6.1.7 | MIT |
| [depd](https://github.com/dougwilson/nodejs-depd) | 2.0.0 | MIT |
| [dequal](https://github.com/lukeed/dequal) | 2.0.3 | MIT |
| [destroy](https://github.com/stream-utils/destroy) | 1.2.0 | MIT |
| [detect-gpu](https://github.com/pmndrs/detect-gpu) | 5.0.70 | MIT |
| [detect-libc](https://github.com/lovell/detect-libc) | 2.1.2 | Apache-2.0 |
| [detect-node-es](https://github.com/thekashey/detect-node) | 1.1.0 | MIT |
| [devlop](https://github.com/wooorm/devlop) | 1.1.0 | MIT |
| [diff](https://github.com/kpdecker/jsdiff) | 4.0.4 | BSD-3-Clause |
| [diff](https://github.com/kpdecker/jsdiff) | 8.0.4 | BSD-3-Clause |
| [diff](https://github.com/kpdecker/jsdiff) | 9.0.0 | BSD-3-Clause |
| [diff3](https://github.com/axosoft/diff3) | 0.0.3 | MIT |
| [dockview](https://github.com/dockview/dockview) | 8.5.1 | MIT |
| [dockview-core](https://github.com/dockview/dockview) | 8.5.1 | MIT |
| [dockview-react](https://github.com/dockview/dockview) | 8.5.1 | MIT |
| [dompurify](https://github.com/cure53/DOMPurify) | 3.4.16 | (MPL-2.0 OR Apache-2.0) |
| [draco3d](https://github.com/google/draco) | 1.5.7 | Apache-2.0 |
| [draco3dgltf](https://github.com/google/draco) | 1.5.7 | Apache-2.0 |
| [dunder-proto](https://github.com/es-shims/dunder-proto) | 1.0.1 | MIT |
| [ecdsa-sig-formatter](https://github.com/Brightspace/node-ecdsa-sig-formatter) | 1.0.11 | Apache-2.0 |
| [ee-first](https://github.com/jonathanong/ee-first) | 1.1.1 | MIT |
| [ejs](https://github.com/mde/ejs) | 5.0.1 | Apache-2.0 |
| [electron-updater](https://github.com/electron-userland/electron-builder) | 6.8.11 | MIT |
| [embla-carousel](https://github.com/davidjerleke/embla-carousel) | 8.6.0 | MIT |
| [embla-carousel-react](https://github.com/davidjerleke/embla-carousel) | 8.6.0 | MIT |
| [embla-carousel-reactive-utils](https://github.com/davidjerleke/embla-carousel) | 8.6.0 | MIT |
| [emoji-regex](https://github.com/mathiasbynens/emoji-regex) | 10.6.0 | MIT |
| [encodeurl](https://github.com/pillarjs/encodeurl) | 2.0.0 | MIT |
| [end-of-stream](https://github.com/mafintosh/end-of-stream) | 1.4.5 | MIT |
| [entities](https://github.com/fb55/entities) | 6.0.1 | BSD-2-Clause |
| [environment](https://github.com/sindresorhus/environment) | 1.1.0 | MIT |
| [es-cookie](https://github.com/theodorejb/es-cookie) | 1.5.0 | MIT |
| [es-define-property](https://github.com/ljharb/es-define-property) | 1.0.1 | MIT |
| [es-errors](https://github.com/ljharb/es-errors) | 1.3.0 | MIT |
| [es-module-lexer](https://github.com/guybedford/es-module-lexer) | 2.3.2 | MIT |
| [es-module-lexer](https://github.com/guybedford/es-module-lexer) | 3.0.3 | MIT |
| [es-object-atoms](https://github.com/ljharb/es-object-atoms) | 1.1.1 | MIT |
| [es-toolkit](https://github.com/toss/es-toolkit) | 1.52.0 | MIT |
| [esbuild](https://github.com/evanw/esbuild) | 0.28.2 | MIT |
| [esbuild-wasm](https://github.com/evanw/esbuild) | 0.28.2 | MIT |
| [escape-html](https://github.com/component/escape-html) | 1.0.3 | MIT |
| [escape-string-regexp](https://github.com/sindresorhus/escape-string-regexp) | 2.0.0 | MIT |
| [escape-string-regexp](https://github.com/sindresorhus/escape-string-regexp) | 5.0.0 | MIT |
| [estree-util-is-identifier-name](https://github.com/syntax-tree/estree-util-is-identifier-name) | 3.0.0 | MIT |
| [etag](https://github.com/jshttp/etag) | 1.8.1 | MIT |
| [event-target-shim](https://github.com/mysticatea/event-target-shim) | 5.0.1 | MIT |
| [eventemitter3](https://github.com/primus/eventemitter3) | 5.0.4 | MIT |
| [events](https://github.com/Gozala/events) | 3.3.0 | MIT |
| [eventsource](https://git@github.com/EventSource/eventsource) | 3.0.7 | MIT |
| [eventsource-parser](https://github.com/rexxars/eventsource-parser) | 3.1.0 | MIT |
| [express](https://github.com/expressjs/express) | 5.3.0 | MIT |
| [express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) | 8.7.1 | MIT |
| [extend](https://github.com/justmoon/node-extend) | 3.0.2 | MIT |
| [fast-check](https://github.com/dubzzz/fast-check) | 4.10.2 | MIT |
| [fast-copy](https://github.com/planttheidea/fast-copy) | 4.1.2 | MIT |
| [fast-deep-equal](https://github.com/epoberezkin/fast-deep-equal) | 3.1.3 | MIT |
| [fast-equals](https://github.com/planttheidea/fast-equals) | 5.4.4 | MIT |
| [fast-equals](https://github.com/planttheidea/fast-equals) | 6.1.1 | MIT |
| [fast-safe-stringify](https://github.com/davidmarkclements/fast-safe-stringify) | 2.1.1 | MIT |
| [fast-sha256](https://github.com/dchest/fast-sha256-js) | 1.3.0 | Unlicense |
| [fast-unique-numbers](https://github.com/chrisguttandin/fast-unique-numbers) | 9.0.27 | MIT |
| [fast-uri](https://github.com/fastify/fast-uri) | 3.1.8 | BSD-3-Clause |
| [fast-uri](https://github.com/fastify/fast-uri) | 4.2.2 | BSD-3-Clause |
| [fast-xml-builder](https://github.com/NaturalIntelligence/fast-xml-builder) | 1.3.1 | MIT |
| [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) | 5.11.2 | MIT |
| [fetch-blob](https://github.com/node-fetch/fetch-blob) | 3.2.0 | MIT |
| [fflate](https://github.com/101arrowz/fflate) | 0.6.11 | MIT |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.3 | MIT |
| [file-selector](https://github.com/react-dropzone/file-selector) | 2.1.2 | MIT |
| [finalhandler](https://github.com/pillarjs/finalhandler) | 2.1.1 | MIT |
| [flatbush](https://github.com/mourner/flatbush) | 4.6.2 | ISC |
| [flatqueue](https://github.com/mourner/flatqueue) | 3.1.0 | ISC |
| [for-each](https://github.com/Raynos/for-each) | 0.3.5 | MIT |
| [formdata-polyfill](https://jimmywarting@github.com/jimmywarting/FormData) | 4.0.10 | MIT |
| [forwarded](https://github.com/jshttp/forwarded) | 0.2.0 | MIT |
| [fresh](https://github.com/jshttp/fresh) | 2.0.0 | MIT |
| [fs-extra](https://github.com/jprichardson/node-fs-extra) | 10.1.0 | MIT |
| [function-bind](https://github.com/Raynos/function-bind) | 1.1.2 | MIT |
| [gaxios](https://github.com/googleapis/google-cloud-node) | 7.3.1 | Apache-2.0 |
| [gcp-metadata](https://github.com/googleapis/google-cloud-node-core) | 8.1.2 | Apache-2.0 |
| [geospec](https://github.com/taucad/geospec) | 0.7.1 | Apache-2.0 |
| [geospec-engine](https://github.com/taucad/geospec) | 0.7.1 | Apache-2.0 |
| [geospec-engine-darwin-arm64](https://github.com/taucad/geospec) | 0.7.1 | Apache-2.0 |
| [geospec-engine-linux-arm64-gnu](https://github.com/taucad/geospec) | 0.7.1 | Apache-2.0 |
| [geospec-engine-linux-x64-gnu](https://github.com/taucad/geospec) | 0.7.1 | Apache-2.0 |
| [get-east-asian-width](https://github.com/sindresorhus/get-east-asian-width) | 1.7.0 | MIT |
| [get-intrinsic](https://github.com/ljharb/get-intrinsic) | 1.3.0 | MIT |
| [get-nonce](https://github.com/theKashey/get-nonce) | 1.0.1 | MIT |
| [get-proto](https://github.com/ljharb/get-proto) | 1.0.1 | MIT |
| [glsl-noise](https://github.com/hughsk/glsl-noise) | 0.0.0 | MIT |
| [google-auth-library](https://github.com/googleapis/google-cloud-node) | 10.9.1 | Apache-2.0 |
| [google-logging-utils](https://github.com/googleapis/google-cloud-node-core) | 1.1.3 | Apache-2.0 |
| [gopd](https://github.com/ljharb/gopd) | 1.2.0 | MIT |
| [graceful-fs](https://github.com/isaacs/node-graceful-fs) | 4.2.11 | ISC |
| [has-property-descriptors](https://github.com/inspect-js/has-property-descriptors) | 1.0.2 | MIT |
| [has-symbols](https://github.com/inspect-js/has-symbols) | 1.1.0 | MIT |
| [has-tostringtag](https://github.com/inspect-js/has-tostringtag) | 1.0.2 | MIT |
| [hasown](https://github.com/inspect-js/hasOwn) | 2.0.4 | MIT |
| [hast-util-from-dom](https://github.com/syntax-tree/hast-util-from-dom) | 5.0.1 | ISC |
| [hast-util-from-html](https://github.com/syntax-tree/hast-util-from-html) | 2.0.3 | MIT |
| [hast-util-from-html-isomorphic](https://github.com/syntax-tree/hast-util-from-html-isomorphic) | 2.0.0 | MIT |
| [hast-util-from-parse5](https://github.com/syntax-tree/hast-util-from-parse5) | 8.0.3 | MIT |
| [hast-util-is-element](https://github.com/syntax-tree/hast-util-is-element) | 3.0.0 | MIT |
| [hast-util-parse-selector](https://github.com/syntax-tree/hast-util-parse-selector) | 4.0.0 | MIT |
| [hast-util-raw](https://github.com/syntax-tree/hast-util-raw) | 9.1.0 | MIT |
| [hast-util-sanitize](https://github.com/syntax-tree/hast-util-sanitize) | 5.0.2 | MIT |
| [hast-util-to-html](https://github.com/syntax-tree/hast-util-to-html) | 9.0.5 | MIT |
| [hast-util-to-jsx-runtime](https://github.com/syntax-tree/hast-util-to-jsx-runtime) | 2.3.6 | MIT |
| [hast-util-to-parse5](https://github.com/syntax-tree/hast-util-to-parse5) | 8.0.1 | MIT |
| [hast-util-to-text](https://github.com/syntax-tree/hast-util-to-text) | 4.0.2 | MIT |
| [hast-util-whitespace](https://github.com/syntax-tree/hast-util-whitespace) | 3.0.0 | MIT |
| [hastscript](https://github.com/syntax-tree/hastscript) | 9.0.1 | MIT |
| [help-me](https://github.com/mcollina/help-me) | 5.0.0 | MIT |
| [hls.js](https://github.com/video-dev/hls.js) | 1.7.3 | Apache-2.0 |
| [hono](https://github.com/honojs/hono) | 4.13.13 | MIT |
| [html-url-attributes](https://github.com/rehypejs/rehype-minify/tree/main/packages/html-url-attributes) | 3.0.1 | MIT |
| [html-void-elements](https://github.com/wooorm/html-void-elements) | 3.0.0 | MIT |
| [http-errors](https://github.com/jshttp/http-errors) | 2.0.1 | MIT |
| [http-proxy-agent](https://github.com/TooTallNate/proxy-agents) | 9.1.0 | MIT |
| [https-proxy-agent](https://github.com/TooTallNate/proxy-agents) | 7.0.6 | MIT |
| [https-proxy-agent](https://github.com/TooTallNate/proxy-agents) | 9.1.0 | MIT |
| [iconv-lite](https://github.com/pillarjs/iconv-lite) | 0.7.3 | MIT |
| [idb](https://github.com/jakearchibald/idb) | 7.1.1 | ISC |
| [ieee754](https://github.com/feross/ieee754) | 1.2.1 | BSD-3-Clause |
| [ignore](https://github.com/kaelzhang/node-ignore) | 5.3.2 | MIT |
| [immediate](https://github.com/calvinmetcalf/immediate) | 3.0.6 | MIT |
| [immer](https://github.com/immerjs/immer) | 11.1.21 | MIT |
| [import-in-the-middle](https://github.com/nodejs/import-in-the-middle) | 3.5.2 | Apache-2.0 |
| [indent-string](https://github.com/sindresorhus/indent-string) | 5.0.0 | MIT |
| [inherits](https://github.com/isaacs/inherits) | 2.0.4 | ISC |
| [ink](https://github.com/vadimdemedes/ink) | 6.8.0 | MIT |
| [inline-style-parser](https://github.com/remarkablemark/inline-style-parser) | 0.2.7 | MIT |
| [internmap](https://github.com/mbostock/internmap) | 2.0.3 | ISC |
| [iota-array](https://github.com/mikolalysenko/iota-array) | 1.0.0 | MIT |
| [ip-address](https://github.com/beaugunderson/ip-address) | 10.7.4 | MIT |
| [ipaddr.js](https://github.com/whitequark/ipaddr.js) | 1.9.1 | MIT |
| [is-alphabetical](https://github.com/wooorm/is-alphabetical) | 2.0.1 | MIT |
| [is-alphanumerical](https://github.com/wooorm/is-alphanumerical) | 2.0.1 | MIT |
| [is-buffer](https://github.com/feross/is-buffer) | 1.1.6 | MIT |
| [is-callable](https://github.com/inspect-js/is-callable) | 1.2.7 | MIT |
| [is-decimal](https://github.com/wooorm/is-decimal) | 2.0.1 | MIT |
| [is-docker](https://github.com/sindresorhus/is-docker) | 3.0.0 | MIT |
| [is-extglob](https://github.com/jonschlinkert/is-extglob) | 2.1.1 | MIT |
| [is-finite](https://github.com/sindresorhus/is-finite) | 1.1.0 | MIT |
| [is-fullwidth-code-point](https://github.com/sindresorhus/is-fullwidth-code-point) | 5.1.0 | MIT |
| [is-glob](https://github.com/micromatch/is-glob) | 4.0.3 | MIT |
| [is-hexadecimal](https://github.com/wooorm/is-hexadecimal) | 2.0.1 | MIT |
| [is-in-ci](https://github.com/sindresorhus/is-in-ci) | 2.0.0 | MIT |
| [is-in-ssh](https://github.com/sindresorhus/is-in-ssh) | 1.0.0 | MIT |
| [is-inside-container](https://github.com/sindresorhus/is-inside-container) | 1.0.0 | MIT |
| [is-integer](https://github.com/parshap/js-is-integer) | 1.0.7 | WTFPL OR ISC |
| [is-plain-obj](https://github.com/sindresorhus/is-plain-obj) | 4.1.0 | MIT |
| [is-promise](https://github.com/then/is-promise) | 2.2.2 | MIT |
| [is-promise](https://github.com/then/is-promise) | 4.0.0 | MIT |
| [is-typed-array](https://github.com/inspect-js/is-typed-array) | 1.1.15 | MIT |
| [is-unsafe](https://github.com/NaturalIntelligence/is-unsafe) | 2.0.2 | MIT |
| [is-wsl](https://github.com/sindresorhus/is-wsl) | 3.1.1 | MIT |
| [isarray](https://github.com/juliangruber/isarray) | 1.0.0 | MIT |
| [isarray](https://github.com/juliangruber/isarray) | 2.0.5 | MIT |
| [isbot](https://github.com/omrilotan/isbot) | 5.2.2 | Unlicense |
| [isexe](https://github.com/isaacs/isexe) | 2.0.0 | ISC |
| [isomorphic-git](https://github.com/isomorphic-git/isomorphic-git) | 1.38.5 | MIT |
| [jose](https://github.com/panva/jose) | 6.2.12 | MIT |
| [joycon](https://github.com/egoist/joycon) | 3.1.1 | MIT |
| [jpeg-js](https://github.com/eugeneware/jpeg-js) | 0.4.4 | BSD-3-Clause |
| [js-sdsl](https://github.com/js-sdsl/js-sdsl) | 4.3.0 | MIT |
| [js-tokens](https://github.com/lydell/js-tokens) | 4.0.0 | MIT |
| [js-tokens](https://github.com/lydell/js-tokens) | 9.0.1 | MIT |
| [js-yaml](https://github.com/nodeca/js-yaml) | 4.3.2 | MIT |
| [json-bigint](https://github.com/sidorares/json-bigint) | 1.0.0 | MIT |
| [json-rpc-2.0](https://github.com/shogowada/json-rpc-2.0) | 1.8.1 | MIT |
| json-schema | 0.4.0 | (AFL-2.1 OR BSD-3-Clause) |
| [json-schema-to-ts](https://github.com/ThomasAribart/json-schema-to-ts) | 3.1.1 | MIT |
| [json-schema-traverse](https://github.com/epoberezkin/json-schema-traverse) | 1.0.0 | MIT |
| [json-schema-typed](https://github.com/RemyRylan/json-schema-typed) | 8.0.2 | BSD-2-Clause |
| [jsonc-parser](https://github.com/microsoft/node-jsonc-parser) | 3.3.1 | MIT |
| [jsonfile](https://github.com/jprichardson/node-jsonfile) | 2.4.0 | MIT |
| [jsonfile](https://github.com/jprichardson/node-jsonfile) | 6.2.1 | MIT |
| [jsonpointer](https://github.com/janl/node-jsonpointer) | 5.0.1 | MIT |
| [jszip](https://github.com/Stuk/jszip) | 3.10.2 | (MIT OR GPL-3.0-or-later) |
| [jwa](https://github.com/brianloveswords/node-jwa) | 2.0.1 | MIT |
| [jws](https://github.com/brianloveswords/node-jws) | 4.0.1 | MIT |
| [katex](https://github.com/KaTeX/KaTeX) | 0.18.2 | MIT |
| [ktx-parse](https://github.com/donmccurdy/ktx-parse) | 1.1.0 | MIT |
| [kysely](https://github.com/kysely-org/kysely) | 0.29.6 | MIT |
| [lazy-val](https://github.com/develar/lazy-val) | 1.0.5 | MIT |
| [libassimp](https://github.com/taucad/libassimp) | 0.5.0 | Apache-2.0 |
| [libassimp-{platform}](https://github.com/taucad/libassimp) | 0.5.0 | Apache-2.0 |
| [libcascade](https://github.com/taucad/opencascade.js) | 3.1.0 | LGPL-2.1-only WITH Open-CASCADE-Exception-1.0 |
| [libheif-js](https://github.com/catdad-experiments/libheif-js) | 1.23.5 | LGPL-3.0 |
| [libphonenumber-js](https://gitlab.com/catamphetamine/libphonenumber-js) | 1.13.15 | MIT |
| [lie](https://github.com/calvinmetcalf/lie) | 3.3.0 | MIT |
| [lodash.escaperegexp](https://github.com/lodash/lodash) | 4.1.2 | MIT |
| [lodash.get](https://github.com/lodash/lodash) | 4.4.2 | MIT |
| [lodash.isequal](https://github.com/lodash/lodash) | 4.5.0 | MIT |
| [long](https://github.com/dcodeIO/long.js) | 5.3.2 | Apache-2.0 |
| [longest-streak](https://github.com/wooorm/longest-streak) | 3.1.0 | MIT |
| [loose-envify](https://github.com/zertosh/loose-envify) | 1.4.0 | MIT |
| [lru-cache](https://github.com/isaacs/node-lru-cache) | 10.4.3 | ISC |
| [lucide-react](https://github.com/lucide-icons/lucide) | 0.552.0 | ISC |
| maath | 0.10.8 | MIT |
| [magic-string](https://github.com/Rich-Harris/magic-string) | 0.30.21 | MIT |
| [make-error](https://github.com/JsCommunity/make-error) | 1.3.6 | ISC |
| [manifold-3d](https://github.com/elalish/manifold) | 3.4.1 | Apache-2.0 |
| [markdown-table](https://github.com/wooorm/markdown-table) | 3.0.4 | MIT |
| [markdown-to-jsx](https://github.com/quantizor/markdown-to-jsx) | 9.10.3 | MIT |
| [marked](https://github.com/markedjs/marked) | 18.1.1 | MIT |
| [math-intrinsics](https://github.com/es-shims/math-intrinsics) | 1.1.0 | MIT |
| [mdast-util-find-and-replace](https://github.com/syntax-tree/mdast-util-find-and-replace) | 3.0.3 | MIT |
| [mdast-util-from-markdown](https://github.com/syntax-tree/mdast-util-from-markdown) | 2.1.0 | MIT |
| [mdast-util-gfm](https://github.com/syntax-tree/mdast-util-gfm) | 3.1.0 | MIT |
| [mdast-util-gfm-autolink-literal](https://github.com/syntax-tree/mdast-util-gfm-autolink-literal) | 2.0.1 | MIT |
| [mdast-util-gfm-footnote](https://github.com/syntax-tree/mdast-util-gfm-footnote) | 2.1.0 | MIT |
| [mdast-util-gfm-strikethrough](https://github.com/syntax-tree/mdast-util-gfm-strikethrough) | 2.0.1 | MIT |
| [mdast-util-gfm-table](https://github.com/syntax-tree/mdast-util-gfm-table) | 2.0.0 | MIT |
| [mdast-util-gfm-task-list-item](https://github.com/syntax-tree/mdast-util-gfm-task-list-item) | 2.0.0 | MIT |
| [mdast-util-math](https://github.com/syntax-tree/mdast-util-math) | 3.0.0 | MIT |
| [mdast-util-mdx-expression](https://github.com/syntax-tree/mdast-util-mdx-expression) | 2.0.1 | MIT |
| [mdast-util-mdx-jsx](https://github.com/syntax-tree/mdast-util-mdx-jsx) | 3.2.0 | MIT |
| [mdast-util-mdxjs-esm](https://github.com/syntax-tree/mdast-util-mdxjs-esm) | 2.0.1 | MIT |
| [mdast-util-phrasing](https://github.com/syntax-tree/mdast-util-phrasing) | 4.1.0 | MIT |
| [mdast-util-to-hast](https://github.com/syntax-tree/mdast-util-to-hast) | 13.2.1 | MIT |
| [mdast-util-to-markdown](https://github.com/syntax-tree/mdast-util-to-markdown) | 2.2.0 | MIT |
| [mdast-util-to-markdown-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) | 1.0.0 | MIT |
| [mdast-util-to-markdown-cjk-friendly-gfm-strikethrough](https://github.com/tats-u/markdown-cjk-friendly) | 1.0.0 | MIT |
| [mdast-util-to-string](https://github.com/syntax-tree/mdast-util-to-string) | 4.0.0 | MIT |
| [media-typer](https://github.com/jshttp/media-typer) | 1.1.1 | MIT |
| [merge-descriptors](https://github.com/sindresorhus/merge-descriptors) | 2.0.0 | MIT |
| meshline | 3.3.1 | MIT |
| [meshoptimizer](https://github.com/zeux/meshoptimizer) | 1.1.1 | MIT |
| [micromark](https://github.com/micromark/micromark/tree/main/packages/micromark) | 4.0.3 | MIT |
| [micromark-core-commonmark](https://github.com/micromark/micromark/tree/main/packages/micromark-core-commonmark) | 2.0.4 | MIT |
| [micromark-extension-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) | 2.0.2 | MIT |
| [micromark-extension-cjk-friendly-gfm-strikethrough](https://github.com/tats-u/markdown-cjk-friendly) | 2.0.1 | MIT |
| [micromark-extension-cjk-friendly-util](https://github.com/tats-u/markdown-cjk-friendly) | 3.0.1 | MIT |
| [micromark-extension-gfm](https://github.com/micromark/micromark-extension-gfm) | 3.0.0 | MIT |
| [micromark-extension-gfm-autolink-literal](https://github.com/micromark/micromark-extension-gfm-autolink-literal) | 2.1.0 | MIT |
| [micromark-extension-gfm-footnote](https://github.com/micromark/micromark-extension-gfm-footnote) | 2.1.0 | MIT |
| [micromark-extension-gfm-strikethrough](https://github.com/micromark/micromark-extension-gfm-strikethrough) | 2.1.0 | MIT |
| [micromark-extension-gfm-table](https://github.com/micromark/micromark-extension-gfm-table) | 2.1.2 | MIT |
| [micromark-extension-gfm-tagfilter](https://github.com/micromark/micromark-extension-gfm-tagfilter) | 2.0.0 | MIT |
| [micromark-extension-gfm-task-list-item](https://github.com/micromark/micromark-extension-gfm-task-list-item) | 2.1.0 | MIT |
| [micromark-extension-math](https://github.com/micromark/micromark-extension-math) | 3.1.0 | MIT |
| [micromark-factory-destination](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-destination) | 2.0.1 | MIT |
| [micromark-factory-label](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-label) | 2.0.1 | MIT |
| [micromark-factory-space](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-space) | 2.1.0 | MIT |
| [micromark-factory-title](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-title) | 2.0.1 | MIT |
| [micromark-factory-whitespace](https://github.com/micromark/micromark/tree/main/packages/micromark-factory-whitespace) | 2.0.1 | MIT |
| [micromark-util-character](https://github.com/micromark/micromark/tree/main/packages/micromark-util-character) | 2.1.1 | MIT |
| [micromark-util-chunked](https://github.com/micromark/micromark/tree/main/packages/micromark-util-chunked) | 2.0.1 | MIT |
| [micromark-util-classify-character](https://github.com/micromark/micromark/tree/main/packages/micromark-util-classify-character) | 2.0.1 | MIT |
| [micromark-util-combine-extensions](https://github.com/micromark/micromark/tree/main/packages/micromark-util-combine-extensions) | 2.0.1 | MIT |
| [micromark-util-decode-numeric-character-reference](https://github.com/micromark/micromark/tree/main/packages/micromark-util-decode-numeric-character-reference) | 2.0.2 | MIT |
| [micromark-util-decode-string](https://github.com/micromark/micromark/tree/main/packages/micromark-util-decode-string) | 2.0.1 | MIT |
| [micromark-util-edit-map](https://github.com/micromark/micromark/tree/main/packages/micromark-util-edit-map) | 1.0.0 | MIT |
| [micromark-util-encode](https://github.com/micromark/micromark/tree/main/packages/micromark-util-encode) | 2.0.1 | MIT |
| [micromark-util-html-tag-name](https://github.com/micromark/micromark/tree/main/packages/micromark-util-html-tag-name) | 2.0.1 | MIT |
| [micromark-util-normalize-identifier](https://github.com/micromark/micromark/tree/main/packages/micromark-util-normalize-identifier) | 2.0.1 | MIT |
| [micromark-util-resolve-all](https://github.com/micromark/micromark/tree/main/packages/micromark-util-resolve-all) | 2.0.1 | MIT |
| [micromark-util-sanitize-uri](https://github.com/micromark/micromark/tree/main/packages/micromark-util-sanitize-uri) | 2.0.1 | MIT |
| [micromark-util-subtokenize](https://github.com/micromark/micromark/tree/main/packages/micromark-util-subtokenize) | 2.1.0 | MIT |
| [micromark-util-symbol](https://github.com/micromark/micromark/tree/main/packages/micromark-util-symbol) | 2.0.1 | MIT |
| [micromark-util-types](https://github.com/micromark/micromark/tree/main/packages/micromark-util-types) | 2.0.3 | MIT |
| [mime-db](https://github.com/jshttp/mime-db) | 1.54.0 | MIT |
| [mime-types](https://github.com/jshttp/mime-types) | 3.0.2 | MIT |
| [mimic-fn](https://github.com/sindresorhus/mimic-fn) | 2.1.0 | MIT |
| [mimic-response](https://github.com/sindresorhus/mimic-response) | 3.1.0 | MIT |
| [minimatch](https://github.com/isaacs/minimatch) | 10.2.6 | BlueOak-1.0.0 |
| [minimatch](https://github.com/isaacs/minimatch) | 11.0.8 | BlueOak-1.0.0 |
| [minimist](https://github.com/minimistjs/minimist) | 1.2.8 | MIT |
| [minimisted](https://github.com/kt3k/minimisted) | 2.0.1 | MIT |
| [module-details-from-path](https://github.com/watson/module-details-from-path) | 1.0.4 | MIT |
| [mqtt](https://github.com/mqttjs/MQTT.js) | 5.15.2 | MIT |
| [mqtt-packet](https://github.com/mqttjs/mqtt-packet) | 9.0.2 | MIT |
| [ms](https://github.com/zeit/ms) | 2.0.0 | MIT |
| [ms](https://github.com/vercel/ms) | 2.1.3 | MIT |
| [n8ao](https://github.com/N8python/n8ao) | 1.10.2 | ISC |
| [naga-wasm](https://github.com/kekkon-nexus/naga-wasm) | 31.1.0 | MIT OR Apache-2.0 |
| [nanoid](https://github.com/ai/nanoid) | 5.1.16 | MIT |
| [nanoraster](https://github.com/taucad/nanoraster) | 0.13.3 | Apache-2.0 |
| [nanoraster-{platform}](https://github.com/taucad/nanoraster) | 0.13.3 | Apache-2.0 |
| [nanostores](https://github.com/nanostores/nanostores) | 1.5.5 | MIT |
| [ndarray](https://github.com/mikolalysenko/ndarray) | 1.1.1 | MIT |
| [ndarray-lanczos](https://github.com/donmccurdy/ndarray-lanczos) | 0.3.0 | MIT |
| [ndarray-ops](https://github.com/mikolalysenko/ndarray-ops) | 1.2.2 | MIT |
| [ndarray-pixels](https://github.com/donmccurdy/ndarray-pixels) | 5.2.0 | MIT |
| [negotiator](https://github.com/jshttp/negotiator) | 0.6.4 | MIT |
| [negotiator](https://github.com/jshttp/negotiator) | 1.1.0 | MIT |
| [next-themes](https://github.com/pacocoursey/next-themes) | 0.4.6 | MIT |
| [node-addon-api](https://github.com/nodejs/node-addon-api) | 7.1.1 | MIT |
| [node-domexception](https://github.com/jimmywarting/node-domexception) | 1.0.0 | MIT |
| [node-fetch](https://github.com/node-fetch/node-fetch) | 3.3.2 | MIT |
| [node-forge](https://github.com/digitalbazaar/forge) | 1.4.0 | (BSD-3-Clause OR GPL-2.0) |
| [node-pty](https://github.com/microsoft/node-pty) | 1.1.0 | MIT |
| [number-allocator](https://github.com/redboltz/number-allocator) | 1.0.14 | MIT |
| [object-assign](https://github.com/sindresorhus/object-assign) | 4.1.1 | MIT |
| [object-inspect](https://github.com/inspect-js/object-inspect) | 1.13.4 | MIT |
| [occt-import-js](https://github.com/kovacsv/occt-import-js) | 0.0.23 | LGPL-2.1 |
| [omggif](https://github.com/deanm/omggif) | 1.0.10 | MIT |
| [on-exit-leak-free](https://github.com/mcollina/on-exit-or-gc) | 2.1.2 | MIT |
| [on-finished](https://github.com/jshttp/on-finished) | 2.4.1 | MIT |
| [on-headers](https://github.com/jshttp/on-headers) | 1.1.0 | MIT |
| [once](https://github.com/isaacs/once) | 1.4.0 | ISC |
| [onetime](https://github.com/sindresorhus/onetime) | 5.1.2 | MIT |
| [open](https://github.com/sindresorhus/open) | 11.0.4 | MIT |
| [openai](https://github.com/openai/openai-node) | 7.19.0 | Apache-2.0 |
| [openapi-types](https://github.com/kogosoftwarellc/open-api/tree/master/packages/openapi-types) | 12.1.3 | MIT |
| [opentype.js](https://github.com/opentypejs/opentype.js) | 2.0.0 | MIT |
| [orderedmap](https://github.com/marijnh/orderedmap) | 2.1.1 | MIT |
| [p-retry](https://github.com/sindresorhus/p-retry) | 4.6.2 | MIT |
| [pako](https://github.com/nodeca/pako) | 1.0.11 | (MIT AND Zlib) |
| [parse-entities](https://github.com/wooorm/parse-entities) | 4.0.2 | MIT |
| [parse5](https://github.com/inikulin/parse5) | 7.3.0 | MIT |
| [parseurl](https://github.com/pillarjs/parseurl) | 1.3.3 | MIT |
| [partial-json](https://github.com/promplate/partial-json-parser-js) | 0.1.7 | MIT |
| [patch-console](https://github.com/vadimdemedes/patch-console) | 2.0.0 | MIT |
| [path-expression-matcher](https://github.com/NaturalIntelligence/path-expression-matcher) | 1.6.2 | MIT |
| [path-key](https://github.com/sindresorhus/path-key) | 3.1.1 | MIT |
| [path-to-regexp](https://github.com/pillarjs/path-to-regexp) | 8.4.2 | MIT |
| [picomatch](https://github.com/micromatch/picomatch) | 4.0.7 | MIT |
| [picovoxel](https://github.com/taucad/picovoxel) | 0.4.0 | Apache-2.0 |
| [pify](https://github.com/sindresorhus/pify) | 4.0.1 | MIT |
| [pino-abstract-transport](https://github.com/pinojs/pino-abstract-transport) | 3.0.0 | MIT |
| [pino-pretty](https://github.com/pinojs/pino-pretty) | 13.2.0 | MIT |
| [pkce-challenge](https://github.com/crouchcd/pkce-challenge) | 5.0.1 | MIT |
| [pluralize](https://github.com/blakeembrey/pluralize) | 8.0.0 | MIT |
| [possible-typed-array-names](https://github.com/ljharb/possible-typed-array-names) | 1.1.0 | MIT |
| [postprocessing](https://github.com/pmndrs/postprocessing) | 6.39.1 | Zlib |
| [potpack](https://github.com/mapbox/potpack) | 1.0.2 | ISC |
| [powershell-utils](https://github.com/sindresorhus/powershell-utils) | 0.2.1 | MIT |
| [process](https://github.com/shtylman/node-process) | 0.11.10 | MIT |
| [process-nextick-args](https://github.com/calvinmetcalf/process-nextick-args) | 2.0.1 | MIT |
| [promise-worker-transferable](https://github.com/terikon/promise-worker-transferable) | 1.0.4 | Apache-2.0 |
| [prop-types](https://github.com/facebook/prop-types) | 15.8.1 | MIT |
| [proper-lockfile](https://github.com/moxystudio/node-proper-lockfile) | 4.1.2 | MIT |
| [property-graph](https://github.com/donmccurdy/property-graph) | 4.1.0 | MIT |
| [property-information](https://github.com/wooorm/property-information) | 7.2.0 | MIT |
| [prosemirror-changeset](https://code.haverbeke.berlin/prosemirror/prosemirror-changeset) | 2.4.4 | MIT |
| [prosemirror-commands](https://code.haverbeke.berlin/prosemirror/prosemirror-commands) | 1.7.2 | MIT |
| [prosemirror-dropcursor](https://code.haverbeke.berlin/prosemirror/prosemirror-dropcursor) | 1.8.4 | MIT |
| [prosemirror-gapcursor](https://github.com/prosemirror/prosemirror-gapcursor) | 1.4.1 | MIT |
| [prosemirror-history](https://code.haverbeke.berlin/prosemirror/prosemirror-history) | 1.5.1 | MIT |
| [prosemirror-inputrules](https://github.com/prosemirror/prosemirror-inputrules) | 1.5.1 | MIT |
| [prosemirror-keymap](https://github.com/prosemirror/prosemirror-keymap) | 1.2.3 | MIT |
| [prosemirror-model](https://code.haverbeke.berlin/prosemirror/prosemirror-model) | 1.25.12 | MIT |
| [prosemirror-schema-list](https://github.com/prosemirror/prosemirror-schema-list) | 1.5.1 | MIT |
| [prosemirror-state](https://github.com/prosemirror/prosemirror-state) | 1.4.4 | MIT |
| [prosemirror-tables](https://github.com/ProseMirror/prosemirror-tables) | 1.8.5 | MIT |
| [prosemirror-transform](https://code.haverbeke.berlin/prosemirror/prosemirror-transform) | 1.12.2 | MIT |
| [prosemirror-view](https://code.haverbeke.berlin/prosemirror/prosemirror-view) | 1.42.6 | MIT |
| [protobufjs](https://github.com/protobufjs/protobuf.js) | 7.6.6 | BSD-3-Clause |
| [proxy-addr](https://github.com/jshttp/proxy-addr) | 2.0.8 | MIT |
| [proxy-agent-negotiate](https://github.com/TooTallNate/proxy-agents) | 1.1.0 | MIT |
| [pump](https://github.com/mafintosh/pump) | 3.0.4 | MIT |
| [pure-rand](https://github.com/dubzzz/pure-rand) | 8.4.2 | MIT |
| [qs](https://github.com/ljharb/qs) | 6.16.0 | BSD-3-Clause |
| [radix-ui](https://github.com/radix-ui/primitives) | 1.8.0 | MIT |
| [range-parser](https://github.com/jshttp/range-parser) | 1.3.0 | MIT |
| [raw-body](https://github.com/stream-utils/raw-body) | 3.0.2 | MIT |
| [react](https://github.com/react/react) | 19.3.1 | MIT |
| [react-colorful](https://github.com/omgovich/react-colorful) | 5.8.1 | MIT |
| [react-day-picker](https://github.com/gpbl/react-day-picker) | 10.0.2 | MIT |
| [react-dropzone](https://github.com/react-dropzone/react-dropzone) | 14.4.1 | MIT |
| [react-is](https://github.com/facebook/react) | 16.13.1 | MIT |
| [react-is](https://github.com/facebook/react) | 18.3.1 | MIT |
| [react-reconciler](https://github.com/facebook/react) | 0.33.0 | MIT |
| [react-redux](https://github.com/reduxjs/react-redux) | 9.3.0 | MIT |
| [react-remove-scroll](https://github.com/theKashey/react-remove-scroll) | 2.7.2 | MIT |
| [react-remove-scroll-bar](https://github.com/theKashey/react-remove-scroll-bar) | 2.3.8 | MIT |
| [react-resizable-panels](https://github.com/bvaughn/react-resizable-panels) | 3.0.6 | MIT |
| [react-router](https://github.com/remix-run/react-router) | 8.5.1 | MIT |
| [react-style-singleton](https://github.com/theKashey/react-style-singleton) | 2.2.3 | MIT |
| [react-virtuoso](https://github.com/petyosi/react-virtuoso) | 4.18.16 | MIT |
| [readable-stream](https://github.com/nodejs/readable-stream) | 2.3.8 | MIT |
| [readable-stream](https://github.com/nodejs/readable-stream) | 3.6.2 | MIT |
| [readable-stream](https://github.com/nodejs/readable-stream) | 4.8.0 | MIT |
| [recharts](https://github.com/recharts/recharts) | 3.10.1 | MIT |
| [redux](https://github.com/reduxjs/redux) | 5.0.1 | MIT |
| [redux-thunk](https://github.com/reduxjs/redux-thunk) | 3.1.0 | MIT |
| [regexp-tree](https://github.com/DmitrySoshnikov/regexp-tree) | 0.1.27 | MIT |
| [rehype-harden](https://github.com/vercel-labs/markdown-sanitizers) | 1.1.8 | MIT |
| [rehype-katex](https://github.com/remarkjs/remark-math/tree/main/packages/rehype-katex) | 7.0.1 | MIT |
| [rehype-raw](https://github.com/rehypejs/rehype-raw) | 7.0.0 | MIT |
| [rehype-sanitize](https://github.com/rehypejs/rehype-sanitize) | 6.0.0 | MIT |
| [rehype-stringify](https://github.com/rehypejs/rehype/tree/main/packages/rehype-stringify) | 10.0.1 | MIT |
| [remark-cjk-friendly](https://github.com/tats-u/markdown-cjk-friendly) | 2.3.2 | MIT |
| [remark-cjk-friendly-gfm-strikethrough](https://github.com/tats-u/markdown-cjk-friendly) | 2.3.1 | MIT |
| [remark-gfm](https://github.com/remarkjs/remark-gfm) | 4.0.1 | MIT |
| [remark-math](https://github.com/remarkjs/remark-math/tree/main/packages/remark-math) | 6.0.0 | MIT |
| [remark-parse](https://github.com/remarkjs/remark/tree/main/packages/remark-parse) | 11.0.0 | MIT |
| [remark-rehype](https://github.com/remarkjs/remark-rehype) | 11.1.2 | MIT |
| [remark-stringify](https://github.com/remarkjs/remark/tree/main/packages/remark-stringify) | 11.0.0 | MIT |
| [remend](https://github.com/vercel/streamdown) | 1.4.0 | Apache-2.0 |
| [require-from-string](https://github.com/floatdrop/require-from-string) | 2.0.2 | MIT |
| [require-in-the-middle](https://github.com/nodejs/require-in-the-middle) | 8.0.1 | MIT |
| [reselect](https://github.com/reduxjs/reselect) | 5.2.0 | MIT |
| [reselect](https://github.com/reduxjs/reselect) | 5.3.0 | MIT |
| [restore-cursor](https://github.com/sindresorhus/restore-cursor) | 4.0.0 | MIT |
| [retry](https://github.com/tim-kos/node-retry) | 0.12.0 | MIT |
| [retry](https://github.com/tim-kos/node-retry) | 0.13.1 | MIT |
| [rfdc](https://github.com/davidmarkclements/rfdc) | 1.4.1 | MIT |
| [rope-sequence](https://github.com/marijnh/rope-sequence) | 1.3.4 | MIT |
| [rou3](https://github.com/h3js/rou3) | 0.9.2 | MIT |
| [router](https://github.com/pillarjs/router) | 2.2.0 | MIT |
| [run-applescript](https://github.com/sindresorhus/run-applescript) | 7.1.0 | MIT |
| [safe-buffer](https://github.com/feross/safe-buffer) | 5.1.2 | MIT |
| [safe-buffer](https://github.com/feross/safe-buffer) | 5.2.1 | MIT |
| [safe-regex](https://github.com/davisjam/safe-regex) | 2.1.1 | MIT |
| [safer-buffer](https://github.com/ChALkeR/safer-buffer) | 2.1.2 | MIT |
| [sax](https://github.com/isaacs/sax-js) | 1.1.6 | ISC |
| [sax](https://github.com/isaacs/sax-js) | 1.6.1 | BlueOak-1.0.0 |
| [saxes](https://github.com/lddubeau/saxes) | 6.0.0 | ISC |
| [scheduler](https://github.com/facebook/react) | 0.27.0 | MIT |
| [secure-json-parse](https://github.com/fastify/secure-json-parse) | 4.1.1 | BSD-3-Clause |
| [semver](https://github.com/npm/node-semver) | 7.7.4 | ISC |
| [semver](https://github.com/npm/node-semver) | 7.8.5 | ISC |
| [send](https://github.com/pillarjs/send) | 1.2.1 | MIT |
| [serve-static](https://github.com/expressjs/serve-static) | 2.2.1 | MIT |
| [set-cookie-parser](https://github.com/nfriedly/set-cookie-parser) | 3.1.3 | MIT |
| [set-function-length](https://github.com/ljharb/set-function-length) | 1.2.2 | MIT |
| [setimmediate](https://github.com/YuzuJS/setImmediate) | 1.0.5 | MIT |
| [setprototypeof](https://github.com/wesleytodd/setprototypeof) | 1.2.0 | ISC |
| [sha.js](https://github.com/crypto-browserify/sha.js) | 2.4.12 | (MIT AND BSD-3-Clause) |
| [sharp](https://github.com/lovell/sharp) | 0.35.5 | Apache-2.0 |
| [shebang-command](https://github.com/kevva/shebang-command) | 2.0.0 | MIT |
| [shebang-regex](https://github.com/sindresorhus/shebang-regex) | 3.0.0 | MIT |
| [side-channel](https://github.com/ljharb/side-channel) | 1.1.1 | MIT |
| [side-channel-list](https://github.com/ljharb/side-channel-list) | 1.0.1 | MIT |
| [side-channel-map](https://github.com/ljharb/side-channel-map) | 1.0.1 | MIT |
| [side-channel-weakmap](https://github.com/ljharb/side-channel-weakmap) | 1.0.2 | MIT |
| [signal-exit](https://github.com/tapjs/signal-exit) | 3.0.7 | ISC |
| [simple-concat](https://github.com/feross/simple-concat) | 1.0.1 | MIT |
| [simple-get](https://github.com/feross/simple-get) | 4.0.1 | MIT |
| [slice-ansi](https://github.com/chalk/slice-ansi) | 8.0.0 | MIT |
| [smart-buffer](https://github.com/JoshGlazebrook/smart-buffer) | 4.2.0 | MIT |
| [smol-toml](https://github.com/squirrelchat/smol-toml) | 1.9.1 | BSD-3-Clause |
| [socks](https://github.com/JoshGlazebrook/socks) | 2.8.10 | MIT |
| [sonic-boom](https://github.com/pinojs/sonic-boom) | 5.0.2 | MIT |
| [sonner](https://github.com/emilkowalski/sonner) | 2.0.8 | MIT |
| [source-map-js](https://github.com/7rulnik/source-map-js) | 1.2.2 | BSD-3-Clause |
| [space-separated-tokens](https://github.com/wooorm/space-separated-tokens) | 2.0.2 | MIT |
| [split2](https://github.com/mcollina/split2) | 4.2.0 | ISC |
| [stack-utils](https://github.com/tapjs/stack-utils) | 2.0.6 | MIT |
| [standardwebhooks](https://github.com/standard-webhooks/standard-webhooks) | 1.1.1 | MIT |
| [stats-gl](https://github.com/RenaudRohlinger/stats-gl) | 2.4.2 | MIT |
| [stats.js](https://github.com/mrdoob/stats.js) | 0.17.0 | MIT |
| [statuses](https://github.com/jshttp/statuses) | 2.0.2 | MIT |
| stream-transform | 0.1.2 | BSD-3-Clause |
| [streamdown](https://github.com/vercel/streamdown) | 2.7.0 | Apache-2.0 |
| [string_decoder](https://github.com/nodejs/string_decoder) | 1.1.1 | MIT |
| [string_decoder](https://github.com/nodejs/string_decoder) | 1.3.0 | MIT |
| [string-to-stream](https://github.com/feross/string-to-stream) | 1.1.1 | MIT |
| [string-width](https://github.com/sindresorhus/string-width) | 7.2.0 | MIT |
| [string-width](https://github.com/sindresorhus/string-width) | 8.3.0 | MIT |
| [stringify-entities](https://github.com/wooorm/stringify-entities) | 4.0.4 | MIT |
| [strip-ansi](https://github.com/chalk/strip-ansi) | 7.2.0 | MIT |
| [strip-json-comments](https://github.com/sindresorhus/strip-json-comments) | 5.0.3 | MIT |
| [strip-literal](https://github.com/antfu/strip-literal) | 3.1.0 | MIT |
| [strnum](https://github.com/NaturalIntelligence/strnum) | 2.5.1 | MIT |
| [style-mod](https://code.haverbeke.berlin/marijn/style-mod) | 4.1.4 | MIT |
| [style-to-js](https://github.com/remarkablemark/style-to-js) | 1.1.21 | MIT |
| [style-to-object](https://github.com/remarkablemark/style-to-object) | 1.0.14 | MIT |
| [suspend-react](https://github.com/pmndrs/suspend-react) | 0.1.3 | MIT |
| [swr](https://github.com/vercel/swr) | 2.5.1 | MIT |
| [tagged-tag](https://github.com/sindresorhus/tagged-tag) | 1.0.0 | MIT |
| [tailwind-merge](https://github.com/dcastil/tailwind-merge) | 3.7.0 | MIT |
| [terminal-size](https://github.com/sindresorhus/terminal-size) | 4.0.1 | MIT |
| [three](https://github.com/mrdoob/three.js) | 0.184.0 | MIT |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | 0.8.3 | MIT |
| [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | 0.9.16 | MIT |
| [three-stdlib](https://github.com/pmndrs/three-stdlib) | 2.36.1 | MIT |
| [throttleit](https://github.com/sindresorhus/throttleit) | 2.1.0 | MIT |
| [tiny-invariant](https://github.com/alexreardon/tiny-invariant) | 1.3.3 | MIT |
| [tiny-typed-emitter](https://github.com/binier/tiny-typed-emitter) | 2.1.0 | MIT |
| [to-buffer](https://github.com/browserify/to-buffer) | 1.2.2 | MIT |
| [toidentifier](https://github.com/component/toidentifier) | 1.0.1 | MIT |
| [trim-lines](https://github.com/wooorm/trim-lines) | 3.0.1 | MIT |
| [troika-three-text](https://github.com/protectwise/troika) | 0.52.5 | MIT |
| [troika-three-utils](https://github.com/protectwise/troika) | 0.52.5 | MIT |
| [troika-worker-utils](https://github.com/protectwise/troika) | 0.52.0 | MIT |
| [trough](https://github.com/wooorm/trough) | 2.2.0 | MIT |
| [ts-algebra](https://github.com/ThomasAribart/ts-algebra) | 2.0.0 | MIT |
| [ts-node](https://github.com/TypeStrong/ts-node) | 10.9.2 | MIT |
| [tslib](https://github.com/Microsoft/tslib) | 2.8.1 | 0BSD |
| [tunnel-rat](https://github.com/pmndrs/tunnel-rat) | 0.1.2 | MIT |
| [type-fest](https://github.com/sindresorhus/type-fest) | 4.41.0 | (MIT OR CC0-1.0) |
| [type-fest](https://github.com/sindresorhus/type-fest) | 5.10.0 | (MIT OR CC0-1.0) |
| [type-is](https://github.com/jshttp/type-is) | 2.1.0 | MIT |
| [typebox](https://github.com/sinclairzx81/typebox) | 1.3.27 | MIT |
| [typed-array-buffer](https://github.com/inspect-js/typed-array-buffer) | 1.0.3 | MIT |
| [typedarray](https://github.com/substack/typedarray) | 0.0.6 | MIT |
| [typescript](https://github.com/microsoft/TypeScript) | 5.9.3 | Apache-2.0 |
| [uint8array-extras](https://github.com/sindresorhus/uint8array-extras) | 1.6.0 | MIT |
| [undici](https://github.com/nodejs/undici) | 6.29.0 | MIT |
| [undici-types](https://github.com/nodejs/undici) | 7.8.0 | MIT |
| [unified](https://github.com/unifiedjs/unified) | 11.0.5 | MIT |
| [uniq](https://github.com/mikolalysenko/uniq) | 1.0.1 | MIT |
| [unist-util-find-after](https://github.com/syntax-tree/unist-util-find-after) | 5.0.0 | MIT |
| [unist-util-is](https://github.com/syntax-tree/unist-util-is) | 6.0.1 | MIT |
| [unist-util-position](https://github.com/syntax-tree/unist-util-position) | 5.0.0 | MIT |
| [unist-util-remove-position](https://github.com/syntax-tree/unist-util-remove-position) | 5.0.0 | MIT |
| [unist-util-stringify-position](https://github.com/syntax-tree/unist-util-stringify-position) | 4.0.0 | MIT |
| [unist-util-visit](https://github.com/syntax-tree/unist-util-visit) | 5.1.0 | MIT |
| [unist-util-visit-parents](https://github.com/syntax-tree/unist-util-visit-parents) | 6.0.2 | MIT |
| [universalify](https://github.com/RyanZim/universalify) | 2.0.1 | MIT |
| [unpipe](https://github.com/stream-utils/unpipe) | 1.0.0 | MIT |
| [uqr](https://github.com/unjs/uqr) | 0.1.3 | MIT |
| [use-callback-ref](https://github.com/theKashey/use-callback-ref/) | 1.3.3 | MIT |
| [use-isomorphic-layout-effect](https://github.com/Andarist/use-isomorphic-layout-effect) | 1.2.1 | MIT |
| [use-sidecar](https://github.com/theKashey/use-sidecar) | 1.1.3 | MIT |
| [use-sync-external-store](https://github.com/react/react) | 1.7.0 | MIT |
| [utif2](https://github.com/photopea/UTIF.js) | 4.1.0 | MIT |
| [util-deprecate](https://github.com/TooTallNate/util-deprecate) | 1.0.2 | MIT |
| [utility-types](https://github.com/piotrwitek/utility-types) | 3.11.0 | MIT |
| [v8-compile-cache-lib](https://github.com/cspotcode/v8-compile-cache-lib) | 3.0.1 | MIT |
| [vary](https://github.com/jshttp/vary) | 1.1.2 | MIT |
| [vaul](https://github.com/emilkowalski/vaul) | 1.1.2 | MIT |
| [vfile](https://github.com/vfile/vfile) | 6.0.3 | MIT |
| [vfile-location](https://github.com/vfile/vfile-location) | 5.0.3 | MIT |
| [vfile-message](https://github.com/vfile/vfile-message) | 4.0.3 | MIT |
| [victory-vendor](https://github.com/FormidableLabs/victory) | 37.3.6 | MIT AND ISC |
| [vscode-json-languageservice](https://github.com/Microsoft/vscode-json-languageservice) | 5.7.2 | MIT |
| [vscode-jsonrpc](https://github.com/Microsoft/vscode-languageserver-node) | 9.0.3 | MIT |
| [vscode-languageserver-protocol](https://github.com/Microsoft/vscode-languageserver-node) | 3.18.4 | MIT |
| [vscode-languageserver-textdocument](https://github.com/Microsoft/vscode-languageserver-node) | 1.0.16 | MIT |
| [vscode-languageserver-types](https://github.com/Microsoft/vscode-languageserver-node) | 3.18.4 | MIT |
| [vscode-uri](https://github.com/microsoft/vscode-uri) | 3.1.0 | MIT |
| [w3c-keyname](https://github.com/marijnh/w3c-keyname) | 2.2.8 | MIT |
| [wasm-feature-detect](https://github.com/GoogleChromeLabs/wasm-feature-detect) | 1.10.1 | Apache-2.0 |
| [web-namespaces](https://github.com/wooorm/web-namespaces) | 2.0.1 | MIT |
| [web-streams-polyfill](https://github.com/MattiasBuelens/web-streams-polyfill) | 3.3.3 | MIT |
| webgl-constants | 1.1.1 | Not declared |
| [webgl-sdf-generator](https://github.com/lojjic/webgl-sdf-generator) | 1.1.1 | MIT |
| [wesl](https://github.com/webgpu-tools/wesl-js) | 0.7.31 | MIT |
| [which](https://github.com/isaacs/node-which) | 2.0.2 | ISC |
| [which-typed-array](https://github.com/inspect-js/which-typed-array) | 1.1.24 | MIT |
| [widest-line](https://github.com/sindresorhus/widest-line) | 6.0.0 | MIT |
| [workbox-core](https://github.com/googlechrome/workbox) | 7.4.1 | MIT |
| [workbox-expiration](https://github.com/googlechrome/workbox) | 7.4.1 | MIT |
| [workbox-precaching](https://github.com/googlechrome/workbox) | 7.4.1 | MIT |
| [workbox-routing](https://github.com/googlechrome/workbox) | 7.4.1 | MIT |
| [workbox-strategies](https://github.com/googlechrome/workbox) | 7.4.1 | MIT |
| [worker-factory](https://github.com/chrisguttandin/worker-factory) | 7.0.50 | MIT |
| [worker-timers](https://github.com/chrisguttandin/worker-timers) | 8.0.34 | MIT |
| [worker-timers-broker](https://github.com/chrisguttandin/worker-timers-broker) | 8.0.18 | MIT |
| [worker-timers-worker](https://github.com/chrisguttandin/worker-timers-worker) | 9.0.15 | MIT |
| [wrap-ansi](https://github.com/chalk/wrap-ansi) | 9.0.2 | MIT |
| [wrappy](https://github.com/npm/wrappy) | 1.0.2 | ISC |
| [ws](https://github.com/websockets/ws) | 8.22.0 | MIT |
| [wsl-utils](https://github.com/sindresorhus/wsl-utils) | 1.0.1 | MIT |
| [xml-naming](https://github.com/NaturalIntelligence/xml-naming) | 0.3.0 | MIT |
| [xmlchars](https://github.com/lddubeau/xmlchars) | 2.2.0 | MIT |
| [xmldoc](https://github.com/nfarina/xmldoc) | 0.4.0 | MIT |
| [xstate](https://github.com/statelyai/xstate) | 6.0.0-alpha.59 | MIT |
| [yargs-parser](https://github.com/yargs/yargs-parser) | 21.1.1 | ISC |
| [yn](https://github.com/sindresorhus/yn) | 3.1.1 | MIT |
| [yoga-layout](https://github.com/facebook/yoga) | 3.2.1 | MIT |
| [zod](https://github.com/colinhacks/zod) | 3.25.76 | MIT |
| [zod](https://github.com/colinhacks/zod) | 4.4.3 | MIT |
| [zod](https://github.com/colinhacks/zod) | 4.6.7 | MIT |
| [zod-to-json-schema](https://github.com/StefanTerdell/zod-to-json-schema) | 3.25.2 | ISC |
| [zustand](https://github.com/pmndrs/zustand) | 4.5.7 | MIT |
| [zustand](https://github.com/pmndrs/zustand) | 5.0.15 | MIT |
| [zwitch](https://github.com/wooorm/zwitch) | 2.0.4 | MIT |

## Vendored tscircuit Engine

The circuit kernel bundles the following components. Their full license texts accompany the
[tscircuit plugin](https://github.com/taucad/tau/blob/main/packages/plugins/tscircuit/THIRD_PARTY_LICENSES.md).

| Component | Version | License |
|-----------|---------|---------|
| @babel/runtime | 7.29.10 | MIT |
| @dagrejs/dagre | 2.0.4 | MIT |
| @flatten-js/core | 1.6.14 | MIT |
| @flatten-js/core | 1.7.0 | MIT |
| @jscad/modeling | 2.13.0 | MIT |
| @lume/kiwi | 0.4.4 | BSD-3-Clause |
| @thednp/dommatrix | 3.1.2 | MIT |
| @tscircuit/alphabet | 0.0.25 | MIT |
| @tscircuit/alphabet | 0.0.26 | MIT |
| @tscircuit/cableprinter | 0.0.6 | MIT |
| @tscircuit/capacity-autorouter | 0.0.1165 | MIT |
| @tscircuit/checks | 0.0.285 | MIT |
| @tscircuit/circuit-json-util | 0.0.135 | MIT |
| @tscircuit/copper-pour-solver | 0.0.74 | no SPDX field, license text pending |
| @tscircuit/core | 0.0.2509 | MIT |
| @tscircuit/create-fdm-enclosure | 0.0.7 | MIT |
| @tscircuit/footprinter | 0.0.451 | MIT |
| @tscircuit/image-utils | 0.0.10 | MIT |
| @tscircuit/infer-cable-insertion-point | 0.0.5 | MIT |
| @tscircuit/infgrid-ijump-astar | 0.0.35 | no SPDX field, license text pending |
| @tscircuit/matchpack | 0.0.100 | MIT |
| @tscircuit/math-utils | 0.0.9 | MIT |
| @tscircuit/math-utils | 0.0.39 | MIT |
| @tscircuit/miniflex | 0.0.4 | MIT |
| @tscircuit/mm | 0.0.8 | MIT |
| @tscircuit/mm | 0.0.9 | MIT |
| @tscircuit/modelprinter | 0.0.37 | MIT |
| @tscircuit/props | 0.0.751 | MIT |
| @tscircuit/solver-utils | 0.0.19 | MIT |
| @tscircuit/solver-utils | 0.0.21 | MIT |
| @tscircuit/solver-utils | 0.0.23 | MIT |
| @tscircuit/soup-util | 0.0.41 | MIT |
| abort-controller | 3.0.0 | MIT |
| base64-js | 1.5.1 | MIT |
| boolbase | 1.0.0 | ISC |
| bpc-graph | 0.0.67 | MIT |
| buffer | 6.0.3 | MIT |
| calculate-cell-boundaries | 0.0.25 | MIT |
| calculate-elbow | 0.0.12 | MIT |
| calculate-elbow | 0.0.13 | MIT |
| calculate-packing | 0.0.90 | MIT |
| circuit-json | 0.0.567 | ISC |
| circuit-json-to-bom-csv | 0.0.28 | MIT |
| circuit-json-to-bpc | 0.0.14 | MIT |
| circuit-json-to-connectivity-map | 0.0.22 | MIT |
| circuit-json-to-connectivity-map | 0.0.38 | MIT |
| circuit-json-to-gerber | 0.0.132 | MIT |
| circuit-json-to-gltf | 0.0.169 | MIT |
| circuit-json-to-pnp-csv | 0.0.23 | MIT |
| circuit-json-to-readable-netlist | 0.0.17 | MIT |
| circuit-json-to-spice | 0.0.52 | MIT |
| circuit-to-svg | 0.0.463 | ISC, license text pending |
| color | 4.2.3 | MIT |
| color | 5.0.3 | MIT |
| color-convert | 2.0.1 | MIT |
| color-convert | 3.1.3 | MIT |
| color-diff | 1.4.0 | BSD-3-Clause |
| color-name | 1.1.4 | MIT |
| color-name | 2.1.1 | MIT |
| color-string | 1.9.1 | MIT |
| color-string | 2.1.4 | MIT |
| css-select | 5.1.0 | BSD-2-Clause |
| css-what | 6.2.2 | BSD-2-Clause |
| debug | 4.4.3 | MIT |
| dom-serializer | 2.0.0 | MIT |
| domelementtype | 2.3.0 | BSD-2-Clause |
| domhandler | 5.0.3 | BSD-2-Clause |
| domutils | 3.2.2 | BSD-2-Clause |
| earcut | 3.2.4 | ISC |
| entities | 4.5.0 | BSD-2-Clause |
| events | 3.3.0 | MIT |
| fast-json-stable-stringify | 2.1.0 | MIT |
| fast-png | 8.0.0 | MIT |
| fflate | 0.8.3 | MIT |
| flatbush | 4.6.2 | ISC |
| flatqueue | 3.1.0 | ISC |
| format-si-prefix | 0.3.2 | MIT |
| format-si-unit | 0.0.12 | MIT |
| format-si-unit | 0.0.14 | MIT |
| gl-matrix | 3.4.4 | MIT |
| graphics-debug | 0.0.99 | no SPDX field, license text pending |
| graphics-debug | 0.0.100 | no SPDX field, license text pending |
| ieee754 | 1.2.1 | BSD-3-Clause |
| iobuffer | 6.0.1 | MIT |
| is-arrayish | 0.3.4 | MIT |
| jscad-electronics | 0.0.243 | MIT |
| jscad-fiber | 0.0.93 | MIT |
| jscad-planner | 0.0.13 | MIT |
| jscad-planner | 0.0.19 | MIT |
| jscad-planner | 0.0.21 | MIT |
| jscad-to-gltf | 0.0.5 | MIT |
| minicssgrid | 0.0.9 | MIT |
| ms | 2.1.3 | MIT |
| nanoid | 5.1.16 | MIT |
| nth-check | 2.1.1 | BSD-2-Clause |
| object-hash | 3.0.0 | MIT |
| papaparse | 5.7.0 | MIT |
| parsel-js | 1.2.3 | MIT |
| parseunit | 0.3.1 | MIT |
| performance-now | 2.1.0 | MIT |
| polished | 4.3.1 | MIT |
| polygon-clipping | 0.15.7 | MIT |
| poppygl | 0.0.38 | MIT |
| process | 0.11.10 | MIT |
| pureimage | 0.4.20 | MIT |
| react | 19.3.1 | MIT |
| react-reconciler | 0.32.0 | MIT |
| readable-stream | 4.8.0 | MIT |
| safe-buffer | 5.2.1 | MIT |
| scheduler | 0.26.0 | MIT |
| schematic-symbols | 0.0.252 | MIT |
| simple-swizzle | 0.2.4 | MIT |
| spicets | 0.0.6 | MIT |
| spicey | 0.0.14 | MIT |
| string_decoder | 1.3.0 | MIT |
| svg-path-commander | 2.3.3 | MIT |
| svgson | 5.3.1 | MIT |
| three | 0.184.0 | MIT |
| transformation-matrix | 2.16.1 | MIT |
| transformation-matrix | 3.1.0 | MIT |

## Desktop C# Runtime

The desktop app's PicoGK C# kernel runs on the following components, each licensed under the
[MIT License](#mit-license) reproduced below with its copyright notice. Their license files, and the
third-party notices of the .NET runtime and SkiaSharp, ship beside the kernel inside the app bundle, under
`Tau.app/Contents/Resources/picogk/darwin-arm64`.

| Component | Package | Version | Copyright |
|-----------|---------|---------|-----------|
| [.NET Runtime](https://github.com/dotnet/runtime) | Microsoft.NETCore.App.Runtime | 10.0.11 | Copyright (c) .NET Foundation and Contributors |
| [Roslyn](https://github.com/dotnet/roslyn) | Microsoft.CodeAnalysis.CSharp | 5.9.0 | Copyright (c) .NET Foundation and Contributors |
| [SkiaSharp](https://github.com/mono/SkiaSharp) | SkiaSharp | 3.119.0 | Copyright (c) 2015-2016 Xamarin, Inc. Copyright (c) 2017-2018 Microsoft Corporation. |

## MIT License

```text
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## GNU Lesser General Public License version 2.1

```text
		  GNU LESSER GENERAL PUBLIC LICENSE
		       Version 2.1, February 1999

 Copyright (C) 1991, 1999 Free Software Foundation, Inc.
 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA
 Everyone is permitted to copy and distribute verbatim copies
 of this license document, but changing it is not allowed.

[This is the first released version of the Lesser GPL.  It also counts
 as the successor of the GNU Library Public License, version 2, hence
 the version number 2.1.]

			    Preamble

  The licenses for most software are designed to take away your
freedom to share and change it.  By contrast, the GNU General Public
Licenses are intended to guarantee your freedom to share and change
free software--to make sure the software is free for all its users.

  This license, the Lesser General Public License, applies to some
specially designated software packages--typically libraries--of the
Free Software Foundation and other authors who decide to use it.  You
can use it too, but we suggest you first think carefully about whether
this license or the ordinary General Public License is the better
strategy to use in any particular case, based on the explanations below.

  When we speak of free software, we are referring to freedom of use,
not price.  Our General Public Licenses are designed to make sure that
you have the freedom to distribute copies of free software (and charge
for this service if you wish); that you receive source code or can get
it if you want it; that you can change the software and use pieces of
it in new free programs; and that you are informed that you can do
these things.

  To protect your rights, we need to make restrictions that forbid
distributors to deny you these rights or to ask you to surrender these
rights.  These restrictions translate to certain responsibilities for
you if you distribute copies of the library or if you modify it.

  For example, if you distribute copies of the library, whether gratis
or for a fee, you must give the recipients all the rights that we gave
you.  You must make sure that they, too, receive or can get the source
code.  If you link other code with the library, you must provide
complete object files to the recipients, so that they can relink them
with the library after making changes to the library and recompiling
it.  And you must show them these terms so they know their rights.

  We protect your rights with a two-step method: (1) we copyright the
library, and (2) we offer you this license, which gives you legal
permission to copy, distribute and/or modify the library.

  To protect each distributor, we want to make it very clear that
there is no warranty for the free library.  Also, if the library is
modified by someone else and passed on, the recipients should know
that what they have is not the original version, so that the original
author's reputation will not be affected by problems that might be
introduced by others.

  Finally, software patents pose a constant threat to the existence of
any free program.  We wish to make sure that a company cannot
effectively restrict the users of a free program by obtaining a
restrictive license from a patent holder.  Therefore, we insist that
any patent license obtained for a version of the library must be
consistent with the full freedom of use specified in this license.

  Most GNU software, including some libraries, is covered by the
ordinary GNU General Public License.  This license, the GNU Lesser
General Public License, applies to certain designated libraries, and
is quite different from the ordinary General Public License.  We use
this license for certain libraries in order to permit linking those
libraries into non-free programs.

  When a program is linked with a library, whether statically or using
a shared library, the combination of the two is legally speaking a
combined work, a derivative of the original library.  The ordinary
General Public License therefore permits such linking only if the
entire combination fits its criteria of freedom.  The Lesser General
Public License permits more lax criteria for linking other code with
the library.

  We call this license the "Lesser" General Public License because it
does Less to protect the user's freedom than the ordinary General
Public License.  It also provides other free software developers Less
of an advantage over competing non-free programs.  These disadvantages
are the reason we use the ordinary General Public License for many
libraries.  However, the Lesser license provides advantages in certain
special circumstances.

  For example, on rare occasions, there may be a special need to
encourage the widest possible use of a certain library, so that it becomes
a de-facto standard.  To achieve this, non-free programs must be
allowed to use the library.  A more frequent case is that a free
library does the same job as widely used non-free libraries.  In this
case, there is little to gain by limiting the free library to free
software only, so we use the Lesser General Public License.

  In other cases, permission to use a particular library in non-free
programs enables a greater number of people to use a large body of
free software.  For example, permission to use the GNU C Library in
non-free programs enables many more people to use the whole GNU
operating system, as well as its variant, the GNU/Linux operating
system.

  Although the Lesser General Public License is Less protective of the
users' freedom, it does ensure that the user of a program that is
linked with the Library has the freedom and the wherewithal to run
that program using a modified version of the Library.

  The precise terms and conditions for copying, distribution and
modification follow.  Pay close attention to the difference between a
"work based on the library" and a "work that uses the library".  The
former contains code derived from the library, whereas the latter must
be combined with the library in order to run.

		  GNU LESSER GENERAL PUBLIC LICENSE
   TERMS AND CONDITIONS FOR COPYING, DISTRIBUTION AND MODIFICATION

  0. This License Agreement applies to any software library or other
program which contains a notice placed by the copyright holder or
other authorized party saying it may be distributed under the terms of
this Lesser General Public License (also called "this License").
Each licensee is addressed as "you".

  A "library" means a collection of software functions and/or data
prepared so as to be conveniently linked with application programs
(which use some of those functions and data) to form executables.

  The "Library", below, refers to any such software library or work
which has been distributed under these terms.  A "work based on the
Library" means either the Library or any derivative work under
copyright law: that is to say, a work containing the Library or a
portion of it, either verbatim or with modifications and/or translated
straightforwardly into another language.  (Hereinafter, translation is
included without limitation in the term "modification".)

  "Source code" for a work means the preferred form of the work for
making modifications to it.  For a library, complete source code means
all the source code for all modules it contains, plus any associated
interface definition files, plus the scripts used to control compilation
and installation of the library.

  Activities other than copying, distribution and modification are not
covered by this License; they are outside its scope.  The act of
running a program using the Library is not restricted, and output from
such a program is covered only if its contents constitute a work based
on the Library (independent of the use of the Library in a tool for
writing it).  Whether that is true depends on what the Library does
and what the program that uses the Library does.
  
  1. You may copy and distribute verbatim copies of the Library's
complete source code as you receive it, in any medium, provided that
you conspicuously and appropriately publish on each copy an
appropriate copyright notice and disclaimer of warranty; keep intact
all the notices that refer to this License and to the absence of any
warranty; and distribute a copy of this License along with the
Library.

  You may charge a fee for the physical act of transferring a copy,
and you may at your option offer warranty protection in exchange for a
fee.

  2. You may modify your copy or copies of the Library or any portion
of it, thus forming a work based on the Library, and copy and
distribute such modifications or work under the terms of Section 1
above, provided that you also meet all of these conditions:

    a) The modified work must itself be a software library.

    b) You must cause the files modified to carry prominent notices
    stating that you changed the files and the date of any change.

    c) You must cause the whole of the work to be licensed at no
    charge to all third parties under the terms of this License.

    d) If a facility in the modified Library refers to a function or a
    table of data to be supplied by an application program that uses
    the facility, other than as an argument passed when the facility
    is invoked, then you must make a good faith effort to ensure that,
    in the event an application does not supply such function or
    table, the facility still operates, and performs whatever part of
    its purpose remains meaningful.

    (For example, a function in a library to compute square roots has
    a purpose that is entirely well-defined independent of the
    application.  Therefore, Subsection 2d requires that any
    application-supplied function or table used by this function must
    be optional: if the application does not supply it, the square
    root function must still compute square roots.)

These requirements apply to the modified work as a whole.  If
identifiable sections of that work are not derived from the Library,
and can be reasonably considered independent and separate works in
themselves, then this License, and its terms, do not apply to those
sections when you distribute them as separate works.  But when you
distribute the same sections as part of a whole which is a work based
on the Library, the distribution of the whole must be on the terms of
this License, whose permissions for other licensees extend to the
entire whole, and thus to each and every part regardless of who wrote
it.

Thus, it is not the intent of this section to claim rights or contest
your rights to work written entirely by you; rather, the intent is to
exercise the right to control the distribution of derivative or
collective works based on the Library.

In addition, mere aggregation of another work not based on the Library
with the Library (or with a work based on the Library) on a volume of
a storage or distribution medium does not bring the other work under
the scope of this License.

  3. You may opt to apply the terms of the ordinary GNU General Public
License instead of this License to a given copy of the Library.  To do
this, you must alter all the notices that refer to this License, so
that they refer to the ordinary GNU General Public License, version 2,
instead of to this License.  (If a newer version than version 2 of the
ordinary GNU General Public License has appeared, then you can specify
that version instead if you wish.)  Do not make any other change in
these notices.

  Once this change is made in a given copy, it is irreversible for
that copy, so the ordinary GNU General Public License applies to all
subsequent copies and derivative works made from that copy.

  This option is useful when you wish to copy part of the code of
the Library into a program that is not a library.

  4. You may copy and distribute the Library (or a portion or
derivative of it, under Section 2) in object code or executable form
under the terms of Sections 1 and 2 above provided that you accompany
it with the complete corresponding machine-readable source code, which
must be distributed under the terms of Sections 1 and 2 above on a
medium customarily used for software interchange.

  If distribution of object code is made by offering access to copy
from a designated place, then offering equivalent access to copy the
source code from the same place satisfies the requirement to
distribute the source code, even though third parties are not
compelled to copy the source along with the object code.

  5. A program that contains no derivative of any portion of the
Library, but is designed to work with the Library by being compiled or
linked with it, is called a "work that uses the Library".  Such a
work, in isolation, is not a derivative work of the Library, and
therefore falls outside the scope of this License.

  However, linking a "work that uses the Library" with the Library
creates an executable that is a derivative of the Library (because it
contains portions of the Library), rather than a "work that uses the
library".  The executable is therefore covered by this License.
Section 6 states terms for distribution of such executables.

  When a "work that uses the Library" uses material from a header file
that is part of the Library, the object code for the work may be a
derivative work of the Library even though the source code is not.
Whether this is true is especially significant if the work can be
linked without the Library, or if the work is itself a library.  The
threshold for this to be true is not precisely defined by law.

  If such an object file uses only numerical parameters, data
structure layouts and accessors, and small macros and small inline
functions (ten lines or less in length), then the use of the object
file is unrestricted, regardless of whether it is legally a derivative
work.  (Executables containing this object code plus portions of the
Library will still fall under Section 6.)

  Otherwise, if the work is a derivative of the Library, you may
distribute the object code for the work under the terms of Section 6.
Any executables containing that work also fall under Section 6,
whether or not they are linked directly with the Library itself.

  6. As an exception to the Sections above, you may also combine or
link a "work that uses the Library" with the Library to produce a
work containing portions of the Library, and distribute that work
under terms of your choice, provided that the terms permit
modification of the work for the customer's own use and reverse
engineering for debugging such modifications.

  You must give prominent notice with each copy of the work that the
Library is used in it and that the Library and its use are covered by
this License.  You must supply a copy of this License.  If the work
during execution displays copyright notices, you must include the
copyright notice for the Library among them, as well as a reference
directing the user to the copy of this License.  Also, you must do one
of these things:

    a) Accompany the work with the complete corresponding
    machine-readable source code for the Library including whatever
    changes were used in the work (which must be distributed under
    Sections 1 and 2 above); and, if the work is an executable linked
    with the Library, with the complete machine-readable "work that
    uses the Library", as object code and/or source code, so that the
    user can modify the Library and then relink to produce a modified
    executable containing the modified Library.  (It is understood
    that the user who changes the contents of definitions files in the
    Library will not necessarily be able to recompile the application
    to use the modified definitions.)

    b) Use a suitable shared library mechanism for linking with the
    Library.  A suitable mechanism is one that (1) uses at run time a
    copy of the library already present on the user's computer system,
    rather than copying library functions into the executable, and (2)
    will operate properly with a modified version of the library, if
    the user installs one, as long as the modified version is
    interface-compatible with the version that the work was made with.

    c) Accompany the work with a written offer, valid for at
    least three years, to give the same user the materials
    specified in Subsection 6a, above, for a charge no more
    than the cost of performing this distribution.

    d) If distribution of the work is made by offering access to copy
    from a designated place, offer equivalent access to copy the above
    specified materials from the same place.

    e) Verify that the user has already received a copy of these
    materials or that you have already sent this user a copy.

  For an executable, the required form of the "work that uses the
Library" must include any data and utility programs needed for
reproducing the executable from it.  However, as a special exception,
the materials to be distributed need not include anything that is
normally distributed (in either source or binary form) with the major
components (compiler, kernel, and so on) of the operating system on
which the executable runs, unless that component itself accompanies
the executable.

  It may happen that this requirement contradicts the license
restrictions of other proprietary libraries that do not normally
accompany the operating system.  Such a contradiction means you cannot
use both them and the Library together in an executable that you
distribute.

  7. You may place library facilities that are a work based on the
Library side-by-side in a single library together with other library
facilities not covered by this License, and distribute such a combined
library, provided that the separate distribution of the work based on
the Library and of the other library facilities is otherwise
permitted, and provided that you do these two things:

    a) Accompany the combined library with a copy of the same work
    based on the Library, uncombined with any other library
    facilities.  This must be distributed under the terms of the
    Sections above.

    b) Give prominent notice with the combined library of the fact
    that part of it is a work based on the Library, and explaining
    where to find the accompanying uncombined form of the same work.

  8. You may not copy, modify, sublicense, link with, or distribute
the Library except as expressly provided under this License.  Any
attempt otherwise to copy, modify, sublicense, link with, or
distribute the Library is void, and will automatically terminate your
rights under this License.  However, parties who have received copies,
or rights, from you under this License will not have their licenses
terminated so long as such parties remain in full compliance.

  9. You are not required to accept this License, since you have not
signed it.  However, nothing else grants you permission to modify or
distribute the Library or its derivative works.  These actions are
prohibited by law if you do not accept this License.  Therefore, by
modifying or distributing the Library (or any work based on the
Library), you indicate your acceptance of this License to do so, and
all its terms and conditions for copying, distributing or modifying
the Library or works based on it.

  10. Each time you redistribute the Library (or any work based on the
Library), the recipient automatically receives a license from the
original licensor to copy, distribute, link with or modify the Library
subject to these terms and conditions.  You may not impose any further
restrictions on the recipients' exercise of the rights granted herein.
You are not responsible for enforcing compliance by third parties with
this License.

  11. If, as a consequence of a court judgment or allegation of patent
infringement or for any other reason (not limited to patent issues),
conditions are imposed on you (whether by court order, agreement or
otherwise) that contradict the conditions of this License, they do not
excuse you from the conditions of this License.  If you cannot
distribute so as to satisfy simultaneously your obligations under this
License and any other pertinent obligations, then as a consequence you
may not distribute the Library at all.  For example, if a patent
license would not permit royalty-free redistribution of the Library by
all those who receive copies directly or indirectly through you, then
the only way you could satisfy both it and this License would be to
refrain entirely from distribution of the Library.

If any portion of this section is held invalid or unenforceable under any
particular circumstance, the balance of the section is intended to apply,
and the section as a whole is intended to apply in other circumstances.

It is not the purpose of this section to induce you to infringe any
patents or other property right claims or to contest validity of any
such claims; this section has the sole purpose of protecting the
integrity of the free software distribution system which is
implemented by public license practices.  Many people have made
generous contributions to the wide range of software distributed
through that system in reliance on consistent application of that
system; it is up to the author/donor to decide if he or she is willing
to distribute software through any other system and a licensee cannot
impose that choice.

This section is intended to make thoroughly clear what is believed to
be a consequence of the rest of this License.

  12. If the distribution and/or use of the Library is restricted in
certain countries either by patents or by copyrighted interfaces, the
original copyright holder who places the Library under this License may add
an explicit geographical distribution limitation excluding those countries,
so that distribution is permitted only in or among countries not thus
excluded.  In such case, this License incorporates the limitation as if
written in the body of this License.

  13. The Free Software Foundation may publish revised and/or new
versions of the Lesser General Public License from time to time.
Such new versions will be similar in spirit to the present version,
but may differ in detail to address new problems or concerns.

Each version is given a distinguishing version number.  If the Library
specifies a version number of this License which applies to it and
"any later version", you have the option of following the terms and
conditions either of that version or of any later version published by
the Free Software Foundation.  If the Library does not specify a
license version number, you may choose any version ever published by
the Free Software Foundation.

  14. If you wish to incorporate parts of the Library into other free
programs whose distribution conditions are incompatible with these,
write to the author to ask for permission.  For software which is
copyrighted by the Free Software Foundation, write to the Free
Software Foundation; we sometimes make exceptions for this.  Our
decision will be guided by the two goals of preserving the free status
of all derivatives of our free software and of promoting the sharing
and reuse of software generally.

			    NO WARRANTY

  15. BECAUSE THE LIBRARY IS LICENSED FREE OF CHARGE, THERE IS NO
WARRANTY FOR THE LIBRARY, TO THE EXTENT PERMITTED BY APPLICABLE LAW.
EXCEPT WHEN OTHERWISE STATED IN WRITING THE COPYRIGHT HOLDERS AND/OR
OTHER PARTIES PROVIDE THE LIBRARY "AS IS" WITHOUT WARRANTY OF ANY
KIND, EITHER EXPRESSED OR IMPLIED, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE.  THE ENTIRE RISK AS TO THE QUALITY AND PERFORMANCE OF THE
LIBRARY IS WITH YOU.  SHOULD THE LIBRARY PROVE DEFECTIVE, YOU ASSUME
THE COST OF ALL NECESSARY SERVICING, REPAIR OR CORRECTION.

  16. IN NO EVENT UNLESS REQUIRED BY APPLICABLE LAW OR AGREED TO IN
WRITING WILL ANY COPYRIGHT HOLDER, OR ANY OTHER PARTY WHO MAY MODIFY
AND/OR REDISTRIBUTE THE LIBRARY AS PERMITTED ABOVE, BE LIABLE TO YOU
FOR DAMAGES, INCLUDING ANY GENERAL, SPECIAL, INCIDENTAL OR
CONSEQUENTIAL DAMAGES ARISING OUT OF THE USE OR INABILITY TO USE THE
LIBRARY (INCLUDING BUT NOT LIMITED TO LOSS OF DATA OR DATA BEING
RENDERED INACCURATE OR LOSSES SUSTAINED BY YOU OR THIRD PARTIES OR A
FAILURE OF THE LIBRARY TO OPERATE WITH ANY OTHER SOFTWARE), EVEN IF
SUCH HOLDER OR OTHER PARTY HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH
DAMAGES.

		     END OF TERMS AND CONDITIONS

           How to Apply These Terms to Your New Libraries

  If you develop a new library, and you want it to be of the greatest
possible use to the public, we recommend making it free software that
everyone can redistribute and change.  You can do so by permitting
redistribution under these terms (or, alternatively, under the terms of the
ordinary General Public License).

  To apply these terms, attach the following notices to the library.  It is
safest to attach them to the start of each source file to most effectively
convey the exclusion of warranty; and each file should have at least the
"copyright" line and a pointer to where the full notice is found.

    <one line to give the library's name and a brief idea of what it does.>
    Copyright (C) <year>  <name of author>

    This library is free software; you can redistribute it and/or
    modify it under the terms of the GNU Lesser General Public
    License as published by the Free Software Foundation; either
    version 2.1 of the License, or (at your option) any later version.

    This library is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
    Lesser General Public License for more details.

    You should have received a copy of the GNU Lesser General Public
    License along with this library; if not, write to the Free Software
    Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA

Also add information on how to contact you by electronic and paper mail.

You should also get your employer (if you work as a programmer) or your
school, if any, to sign a "copyright disclaimer" for the library, if
necessary.  Here is a sample; alter the names:

  Yoyodyne, Inc., hereby disclaims all copyright interest in the
  library `Frob' (a library for tweaking knobs) written by James Random Hacker.

  <signature of Ty Coon>, 1 April 1990
  Ty Coon, President of Vice

That's all there is to it!
```

## Open CASCADE Exception version 1.0

```text
Open CASCADE exception (version 1.0) to GNU LGPL version 2.1.

The object code (i.e. not a source) form of a "work that uses the Library"
can incorporate material from a header file that is part of the Library.
As a special exception to the GNU Lesser General Public License version 2.1,
you may distribute such object code incorporating material from header files
provided with the Open CASCADE Technology libraries (including code of CDL
generic classes) under terms of your choice, provided that you give
prominent notice in supporting documentation to this code that it makes use
of or is based on facilities provided by the Open CASCADE Technology software.
```

## GNU Lesser General Public License version 3

```text
                   GNU LESSER GENERAL PUBLIC LICENSE
                       Version 3, 29 June 2007

 Copyright (C) 2007 Free Software Foundation, Inc. <http://fsf.org/>
 Everyone is permitted to copy and distribute verbatim copies
 of this license document, but changing it is not allowed.


  This version of the GNU Lesser General Public License incorporates
the terms and conditions of version 3 of the GNU General Public
License, supplemented by the additional permissions listed below.

  0. Additional Definitions.

  As used herein, "this License" refers to version 3 of the GNU Lesser
General Public License, and the "GNU GPL" refers to version 3 of the GNU
General Public License.

  "The Library" refers to a covered work governed by this License,
other than an Application or a Combined Work as defined below.

  An "Application" is any work that makes use of an interface provided
by the Library, but which is not otherwise based on the Library.
Defining a subclass of a class defined by the Library is deemed a mode
of using an interface provided by the Library.

  A "Combined Work" is a work produced by combining or linking an
Application with the Library.  The particular version of the Library
with which the Combined Work was made is also called the "Linked
Version".

  The "Minimal Corresponding Source" for a Combined Work means the
Corresponding Source for the Combined Work, excluding any source code
for portions of the Combined Work that, considered in isolation, are
based on the Application, and not on the Linked Version.

  The "Corresponding Application Code" for a Combined Work means the
object code and/or source code for the Application, including any data
and utility programs needed for reproducing the Combined Work from the
Application, but excluding the System Libraries of the Combined Work.

  1. Exception to Section 3 of the GNU GPL.

  You may convey a covered work under sections 3 and 4 of this License
without being bound by section 3 of the GNU GPL.

  2. Conveying Modified Versions.

  If you modify a copy of the Library, and, in your modifications, a
facility refers to a function or data to be supplied by an Application
that uses the facility (other than as an argument passed when the
facility is invoked), then you may convey a copy of the modified
version:

   a) under this License, provided that you make a good faith effort to
   ensure that, in the event an Application does not supply the
   function or data, the facility still operates, and performs
   whatever part of its purpose remains meaningful, or

   b) under the GNU GPL, with none of the additional permissions of
   this License applicable to that copy.

  3. Object Code Incorporating Material from Library Header Files.

  The object code form of an Application may incorporate material from
a header file that is part of the Library.  You may convey such object
code under terms of your choice, provided that, if the incorporated
material is not limited to numerical parameters, data structure
layouts and accessors, or small macros, inline functions and templates
(ten or fewer lines in length), you do both of the following:

   a) Give prominent notice with each copy of the object code that the
   Library is used in it and that the Library and its use are
   covered by this License.

   b) Accompany the object code with a copy of the GNU GPL and this license
   document.

  4. Combined Works.

  You may convey a Combined Work under terms of your choice that,
taken together, effectively do not restrict modification of the
portions of the Library contained in the Combined Work and reverse
engineering for debugging such modifications, if you also do each of
the following:

   a) Give prominent notice with each copy of the Combined Work that
   the Library is used in it and that the Library and its use are
   covered by this License.

   b) Accompany the Combined Work with a copy of the GNU GPL and this license
   document.

   c) For a Combined Work that displays copyright notices during
   execution, include the copyright notice for the Library among
   these notices, as well as a reference directing the user to the
   copies of the GNU GPL and this license document.

   d) Do one of the following:

       0) Convey the Minimal Corresponding Source under the terms of this
       License, and the Corresponding Application Code in a form
       suitable for, and under terms that permit, the user to
       recombine or relink the Application with a modified version of
       the Linked Version to produce a modified Combined Work, in the
       manner specified by section 6 of the GNU GPL for conveying
       Corresponding Source.

       1) Use a suitable shared library mechanism for linking with the
       Library.  A suitable mechanism is one that (a) uses at run time
       a copy of the Library already present on the user's computer
       system, and (b) will operate properly with a modified version
       of the Library that is interface-compatible with the Linked
       Version.

   e) Provide Installation Information, but only if you would otherwise
   be required to provide such information under section 6 of the
   GNU GPL, and only to the extent that such information is
   necessary to install and execute a modified version of the
   Combined Work produced by recombining or relinking the
   Application with a modified version of the Linked Version. (If
   you use option 4d0, the Installation Information must accompany
   the Minimal Corresponding Source and Corresponding Application
   Code. If you use option 4d1, you must provide the Installation
   Information in the manner specified by section 6 of the GNU GPL
   for conveying Corresponding Source.)

  5. Combined Libraries.

  You may place library facilities that are a work based on the
Library side by side in a single library together with other library
facilities that are not Applications and are not covered by this
License, and convey such a combined library under terms of your
choice, if you do both of the following:

   a) Accompany the combined library with a copy of the same work based
   on the Library, uncombined with any other library facilities,
   conveyed under the terms of this License.

   b) Give prominent notice with the combined library that part of it
   is a work based on the Library, and explaining where to find the
   accompanying uncombined form of the same work.

  6. Revised Versions of the GNU Lesser General Public License.

  The Free Software Foundation may publish revised and/or new versions
of the GNU Lesser General Public License from time to time. Such new
versions will be similar in spirit to the present version, but may
differ in detail to address new problems or concerns.

  Each version is given a distinguishing version number. If the
Library as you received it specifies that a certain numbered version
of the GNU Lesser General Public License "or any later version"
applies to it, you have the option of following the terms and
conditions either of that published version or of any later version
published by the Free Software Foundation. If the Library as you
received it does not specify a version number of the GNU Lesser
General Public License, you may choose any version of the GNU Lesser
General Public License ever published by the Free Software Foundation.

  If the Library as you received it specifies that a proxy can decide
whether future versions of the GNU Lesser General Public License shall
apply, that proxy's public statement of acceptance of any version is
permanent authorization for you to choose that version for the
Library.
```

## GNU General Public License version 3

```text
                    GNU GENERAL PUBLIC LICENSE
                       Version 3, 29 June 2007

 Copyright (C) 2007 Free Software Foundation, Inc. <http://fsf.org/>
 Everyone is permitted to copy and distribute verbatim copies
 of this license document, but changing it is not allowed.

                            Preamble

  The GNU General Public License is a free, copyleft license for
software and other kinds of works.

  The licenses for most software and other practical works are designed
to take away your freedom to share and change the works.  By contrast,
the GNU General Public License is intended to guarantee your freedom to
share and change all versions of a program--to make sure it remains free
software for all its users.  We, the Free Software Foundation, use the
GNU General Public License for most of our software; it applies also to
any other work released this way by its authors.  You can apply it to
your programs, too.

  When we speak of free software, we are referring to freedom, not
price.  Our General Public Licenses are designed to make sure that you
have the freedom to distribute copies of free software (and charge for
them if you wish), that you receive source code or can get it if you
want it, that you can change the software or use pieces of it in new
free programs, and that you know you can do these things.

  To protect your rights, we need to prevent others from denying you
these rights or asking you to surrender the rights.  Therefore, you have
certain responsibilities if you distribute copies of the software, or if
you modify it: responsibilities to respect the freedom of others.

  For example, if you distribute copies of such a program, whether
gratis or for a fee, you must pass on to the recipients the same
freedoms that you received.  You must make sure that they, too, receive
or can get the source code.  And you must show them these terms so they
know their rights.

  Developers that use the GNU GPL protect your rights with two steps:
(1) assert copyright on the software, and (2) offer you this License
giving you legal permission to copy, distribute and/or modify it.

  For the developers' and authors' protection, the GPL clearly explains
that there is no warranty for this free software.  For both users' and
authors' sake, the GPL requires that modified versions be marked as
changed, so that their problems will not be attributed erroneously to
authors of previous versions.

  Some devices are designed to deny users access to install or run
modified versions of the software inside them, although the manufacturer
can do so.  This is fundamentally incompatible with the aim of
protecting users' freedom to change the software.  The systematic
pattern of such abuse occurs in the area of products for individuals to
use, which is precisely where it is most unacceptable.  Therefore, we
have designed this version of the GPL to prohibit the practice for those
products.  If such problems arise substantially in other domains, we
stand ready to extend this provision to those domains in future versions
of the GPL, as needed to protect the freedom of users.

  Finally, every program is threatened constantly by software patents.
States should not allow patents to restrict development and use of
software on general-purpose computers, but in those that do, we wish to
avoid the special danger that patents applied to a free program could
make it effectively proprietary.  To prevent this, the GPL assures that
patents cannot be used to render the program non-free.

  The precise terms and conditions for copying, distribution and
modification follow.

                       TERMS AND CONDITIONS

  0. Definitions.

  "This License" refers to version 3 of the GNU General Public License.

  "Copyright" also means copyright-like laws that apply to other kinds of
works, such as semiconductor masks.

  "The Program" refers to any copyrightable work licensed under this
License.  Each licensee is addressed as "you".  "Licensees" and
"recipients" may be individuals or organizations.

  To "modify" a work means to copy from or adapt all or part of the work
in a fashion requiring copyright permission, other than the making of an
exact copy.  The resulting work is called a "modified version" of the
earlier work or a work "based on" the earlier work.

  A "covered work" means either the unmodified Program or a work based
on the Program.

  To "propagate" a work means to do anything with it that, without
permission, would make you directly or secondarily liable for
infringement under applicable copyright law, except executing it on a
computer or modifying a private copy.  Propagation includes copying,
distribution (with or without modification), making available to the
public, and in some countries other activities as well.

  To "convey" a work means any kind of propagation that enables other
parties to make or receive copies.  Mere interaction with a user through
a computer network, with no transfer of a copy, is not conveying.

  An interactive user interface displays "Appropriate Legal Notices"
to the extent that it includes a convenient and prominently visible
feature that (1) displays an appropriate copyright notice, and (2)
tells the user that there is no warranty for the work (except to the
extent that warranties are provided), that licensees may convey the
work under this License, and how to view a copy of this License.  If
the interface presents a list of user commands or options, such as a
menu, a prominent item in the list meets this criterion.

  1. Source Code.

  The "source code" for a work means the preferred form of the work
for making modifications to it.  "Object code" means any non-source
form of a work.

  A "Standard Interface" means an interface that either is an official
standard defined by a recognized standards body, or, in the case of
interfaces specified for a particular programming language, one that
is widely used among developers working in that language.

  The "System Libraries" of an executable work include anything, other
than the work as a whole, that (a) is included in the normal form of
packaging a Major Component, but which is not part of that Major
Component, and (b) serves only to enable use of the work with that
Major Component, or to implement a Standard Interface for which an
implementation is available to the public in source code form.  A
"Major Component", in this context, means a major essential component
(kernel, window system, and so on) of the specific operating system
(if any) on which the executable work runs, or a compiler used to
produce the work, or an object code interpreter used to run it.

  The "Corresponding Source" for a work in object code form means all
the source code needed to generate, install, and (for an executable
work) run the object code and to modify the work, including scripts to
control those activities.  However, it does not include the work's
System Libraries, or general-purpose tools or generally available free
programs which are used unmodified in performing those activities but
which are not part of the work.  For example, Corresponding Source
includes interface definition files associated with source files for
the work, and the source code for shared libraries and dynamically
linked subprograms that the work is specifically designed to require,
such as by intimate data communication or control flow between those
subprograms and other parts of the work.

  The Corresponding Source need not include anything that users
can regenerate automatically from other parts of the Corresponding
Source.

  The Corresponding Source for a work in source code form is that
same work.

  2. Basic Permissions.

  All rights granted under this License are granted for the term of
copyright on the Program, and are irrevocable provided the stated
conditions are met.  This License explicitly affirms your unlimited
permission to run the unmodified Program.  The output from running a
covered work is covered by this License only if the output, given its
content, constitutes a covered work.  This License acknowledges your
rights of fair use or other equivalent, as provided by copyright law.

  You may make, run and propagate covered works that you do not
convey, without conditions so long as your license otherwise remains
in force.  You may convey covered works to others for the sole purpose
of having them make modifications exclusively for you, or provide you
with facilities for running those works, provided that you comply with
the terms of this License in conveying all material for which you do
not control copyright.  Those thus making or running the covered works
for you must do so exclusively on your behalf, under your direction
and control, on terms that prohibit them from making any copies of
your copyrighted material outside their relationship with you.

  Conveying under any other circumstances is permitted solely under
the conditions stated below.  Sublicensing is not allowed; section 10
makes it unnecessary.

  3. Protecting Users' Legal Rights From Anti-Circumvention Law.

  No covered work shall be deemed part of an effective technological
measure under any applicable law fulfilling obligations under article
11 of the WIPO copyright treaty adopted on 20 December 1996, or
similar laws prohibiting or restricting circumvention of such
measures.

  When you convey a covered work, you waive any legal power to forbid
circumvention of technological measures to the extent such circumvention
is effected by exercising rights under this License with respect to
the covered work, and you disclaim any intention to limit operation or
modification of the work as a means of enforcing, against the work's
users, your or third parties' legal rights to forbid circumvention of
technological measures.

  4. Conveying Verbatim Copies.

  You may convey verbatim copies of the Program's source code as you
receive it, in any medium, provided that you conspicuously and
appropriately publish on each copy an appropriate copyright notice;
keep intact all notices stating that this License and any
non-permissive terms added in accord with section 7 apply to the code;
keep intact all notices of the absence of any warranty; and give all
recipients a copy of this License along with the Program.

  You may charge any price or no price for each copy that you convey,
and you may offer support or warranty protection for a fee.

  5. Conveying Modified Source Versions.

  You may convey a work based on the Program, or the modifications to
produce it from the Program, in the form of source code under the
terms of section 4, provided that you also meet all of these conditions:

    a) The work must carry prominent notices stating that you modified
    it, and giving a relevant date.

    b) The work must carry prominent notices stating that it is
    released under this License and any conditions added under section
    7.  This requirement modifies the requirement in section 4 to
    "keep intact all notices".

    c) You must license the entire work, as a whole, under this
    License to anyone who comes into possession of a copy.  This
    License will therefore apply, along with any applicable section 7
    additional terms, to the whole of the work, and all its parts,
    regardless of how they are packaged.  This License gives no
    permission to license the work in any other way, but it does not
    invalidate such permission if you have separately received it.

    d) If the work has interactive user interfaces, each must display
    Appropriate Legal Notices; however, if the Program has interactive
    interfaces that do not display Appropriate Legal Notices, your
    work need not make them do so.

  A compilation of a covered work with other separate and independent
works, which are not by their nature extensions of the covered work,
and which are not combined with it such as to form a larger program,
in or on a volume of a storage or distribution medium, is called an
"aggregate" if the compilation and its resulting copyright are not
used to limit the access or legal rights of the compilation's users
beyond what the individual works permit.  Inclusion of a covered work
in an aggregate does not cause this License to apply to the other
parts of the aggregate.

  6. Conveying Non-Source Forms.

  You may convey a covered work in object code form under the terms
of sections 4 and 5, provided that you also convey the
machine-readable Corresponding Source under the terms of this License,
in one of these ways:

    a) Convey the object code in, or embodied in, a physical product
    (including a physical distribution medium), accompanied by the
    Corresponding Source fixed on a durable physical medium
    customarily used for software interchange.

    b) Convey the object code in, or embodied in, a physical product
    (including a physical distribution medium), accompanied by a
    written offer, valid for at least three years and valid for as
    long as you offer spare parts or customer support for that product
    model, to give anyone who possesses the object code either (1) a
    copy of the Corresponding Source for all the software in the
    product that is covered by this License, on a durable physical
    medium customarily used for software interchange, for a price no
    more than your reasonable cost of physically performing this
    conveying of source, or (2) access to copy the
    Corresponding Source from a network server at no charge.

    c) Convey individual copies of the object code with a copy of the
    written offer to provide the Corresponding Source.  This
    alternative is allowed only occasionally and noncommercially, and
    only if you received the object code with such an offer, in accord
    with subsection 6b.

    d) Convey the object code by offering access from a designated
    place (gratis or for a charge), and offer equivalent access to the
    Corresponding Source in the same way through the same place at no
    further charge.  You need not require recipients to copy the
    Corresponding Source along with the object code.  If the place to
    copy the object code is a network server, the Corresponding Source
    may be on a different server (operated by you or a third party)
    that supports equivalent copying facilities, provided you maintain
    clear directions next to the object code saying where to find the
    Corresponding Source.  Regardless of what server hosts the
    Corresponding Source, you remain obligated to ensure that it is
    available for as long as needed to satisfy these requirements.

    e) Convey the object code using peer-to-peer transmission, provided
    you inform other peers where the object code and Corresponding
    Source of the work are being offered to the general public at no
    charge under subsection 6d.

  A separable portion of the object code, whose source code is excluded
from the Corresponding Source as a System Library, need not be
included in conveying the object code work.

  A "User Product" is either (1) a "consumer product", which means any
tangible personal property which is normally used for personal, family,
or household purposes, or (2) anything designed or sold for incorporation
into a dwelling.  In determining whether a product is a consumer product,
doubtful cases shall be resolved in favor of coverage.  For a particular
product received by a particular user, "normally used" refers to a
typical or common use of that class of product, regardless of the status
of the particular user or of the way in which the particular user
actually uses, or expects or is expected to use, the product.  A product
is a consumer product regardless of whether the product has substantial
commercial, industrial or non-consumer uses, unless such uses represent
the only significant mode of use of the product.

  "Installation Information" for a User Product means any methods,
procedures, authorization keys, or other information required to install
and execute modified versions of a covered work in that User Product from
a modified version of its Corresponding Source.  The information must
suffice to ensure that the continued functioning of the modified object
code is in no case prevented or interfered with solely because
modification has been made.

  If you convey an object code work under this section in, or with, or
specifically for use in, a User Product, and the conveying occurs as
part of a transaction in which the right of possession and use of the
User Product is transferred to the recipient in perpetuity or for a
fixed term (regardless of how the transaction is characterized), the
Corresponding Source conveyed under this section must be accompanied
by the Installation Information.  But this requirement does not apply
if neither you nor any third party retains the ability to install
modified object code on the User Product (for example, the work has
been installed in ROM).

  The requirement to provide Installation Information does not include a
requirement to continue to provide support service, warranty, or updates
for a work that has been modified or installed by the recipient, or for
the User Product in which it has been modified or installed.  Access to a
network may be denied when the modification itself materially and
adversely affects the operation of the network or violates the rules and
protocols for communication across the network.

  Corresponding Source conveyed, and Installation Information provided,
in accord with this section must be in a format that is publicly
documented (and with an implementation available to the public in
source code form), and must require no special password or key for
unpacking, reading or copying.

  7. Additional Terms.

  "Additional permissions" are terms that supplement the terms of this
License by making exceptions from one or more of its conditions.
Additional permissions that are applicable to the entire Program shall
be treated as though they were included in this License, to the extent
that they are valid under applicable law.  If additional permissions
apply only to part of the Program, that part may be used separately
under those permissions, but the entire Program remains governed by
this License without regard to the additional permissions.

  When you convey a copy of a covered work, you may at your option
remove any additional permissions from that copy, or from any part of
it.  (Additional permissions may be written to require their own
removal in certain cases when you modify the work.)  You may place
additional permissions on material, added by you to a covered work,
for which you have or can give appropriate copyright permission.

  Notwithstanding any other provision of this License, for material you
add to a covered work, you may (if authorized by the copyright holders of
that material) supplement the terms of this License with terms:

    a) Disclaiming warranty or limiting liability differently from the
    terms of sections 15 and 16 of this License; or

    b) Requiring preservation of specified reasonable legal notices or
    author attributions in that material or in the Appropriate Legal
    Notices displayed by works containing it; or

    c) Prohibiting misrepresentation of the origin of that material, or
    requiring that modified versions of such material be marked in
    reasonable ways as different from the original version; or

    d) Limiting the use for publicity purposes of names of licensors or
    authors of the material; or

    e) Declining to grant rights under trademark law for use of some
    trade names, trademarks, or service marks; or

    f) Requiring indemnification of licensors and authors of that
    material by anyone who conveys the material (or modified versions of
    it) with contractual assumptions of liability to the recipient, for
    any liability that these contractual assumptions directly impose on
    those licensors and authors.

  All other non-permissive additional terms are considered "further
restrictions" within the meaning of section 10.  If the Program as you
received it, or any part of it, contains a notice stating that it is
governed by this License along with a term that is a further
restriction, you may remove that term.  If a license document contains
a further restriction but permits relicensing or conveying under this
License, you may add to a covered work material governed by the terms
of that license document, provided that the further restriction does
not survive such relicensing or conveying.

  If you add terms to a covered work in accord with this section, you
must place, in the relevant source files, a statement of the
additional terms that apply to those files, or a notice indicating
where to find the applicable terms.

  Additional terms, permissive or non-permissive, may be stated in the
form of a separately written license, or stated as exceptions;
the above requirements apply either way.

  8. Termination.

  You may not propagate or modify a covered work except as expressly
provided under this License.  Any attempt otherwise to propagate or
modify it is void, and will automatically terminate your rights under
this License (including any patent licenses granted under the third
paragraph of section 11).

  However, if you cease all violation of this License, then your
license from a particular copyright holder is reinstated (a)
provisionally, unless and until the copyright holder explicitly and
finally terminates your license, and (b) permanently, if the copyright
holder fails to notify you of the violation by some reasonable means
prior to 60 days after the cessation.

  Moreover, your license from a particular copyright holder is
reinstated permanently if the copyright holder notifies you of the
violation by some reasonable means, this is the first time you have
received notice of violation of this License (for any work) from that
copyright holder, and you cure the violation prior to 30 days after
your receipt of the notice.

  Termination of your rights under this section does not terminate the
licenses of parties who have received copies or rights from you under
this License.  If your rights have been terminated and not permanently
reinstated, you do not qualify to receive new licenses for the same
material under section 10.

  9. Acceptance Not Required for Having Copies.

  You are not required to accept this License in order to receive or
run a copy of the Program.  Ancillary propagation of a covered work
occurring solely as a consequence of using peer-to-peer transmission
to receive a copy likewise does not require acceptance.  However,
nothing other than this License grants you permission to propagate or
modify any covered work.  These actions infringe copyright if you do
not accept this License.  Therefore, by modifying or propagating a
covered work, you indicate your acceptance of this License to do so.

  10. Automatic Licensing of Downstream Recipients.

  Each time you convey a covered work, the recipient automatically
receives a license from the original licensors, to run, modify and
propagate that work, subject to this License.  You are not responsible
for enforcing compliance by third parties with this License.

  An "entity transaction" is a transaction transferring control of an
organization, or substantially all assets of one, or subdividing an
organization, or merging organizations.  If propagation of a covered
work results from an entity transaction, each party to that
transaction who receives a copy of the work also receives whatever
licenses to the work the party's predecessor in interest had or could
give under the previous paragraph, plus a right to possession of the
Corresponding Source of the work from the predecessor in interest, if
the predecessor has it or can get it with reasonable efforts.

  You may not impose any further restrictions on the exercise of the
rights granted or affirmed under this License.  For example, you may
not impose a license fee, royalty, or other charge for exercise of
rights granted under this License, and you may not initiate litigation
(including a cross-claim or counterclaim in a lawsuit) alleging that
any patent claim is infringed by making, using, selling, offering for
sale, or importing the Program or any portion of it.

  11. Patents.

  A "contributor" is a copyright holder who authorizes use under this
License of the Program or a work on which the Program is based.  The
work thus licensed is called the contributor's "contributor version".

  A contributor's "essential patent claims" are all patent claims
owned or controlled by the contributor, whether already acquired or
hereafter acquired, that would be infringed by some manner, permitted
by this License, of making, using, or selling its contributor version,
but do not include claims that would be infringed only as a
consequence of further modification of the contributor version.  For
purposes of this definition, "control" includes the right to grant
patent sublicenses in a manner consistent with the requirements of
this License.

  Each contributor grants you a non-exclusive, worldwide, royalty-free
patent license under the contributor's essential patent claims, to
make, use, sell, offer for sale, import and otherwise run, modify and
propagate the contents of its contributor version.

  In the following three paragraphs, a "patent license" is any express
agreement or commitment, however denominated, not to enforce a patent
(such as an express permission to practice a patent or covenant not to
sue for patent infringement).  To "grant" such a patent license to a
party means to make such an agreement or commitment not to enforce a
patent against the party.

  If you convey a covered work, knowingly relying on a patent license,
and the Corresponding Source of the work is not available for anyone
to copy, free of charge and under the terms of this License, through a
publicly available network server or other readily accessible means,
then you must either (1) cause the Corresponding Source to be so
available, or (2) arrange to deprive yourself of the benefit of the
patent license for this particular work, or (3) arrange, in a manner
consistent with the requirements of this License, to extend the patent
license to downstream recipients.  "Knowingly relying" means you have
actual knowledge that, but for the patent license, your conveying the
covered work in a country, or your recipient's use of the covered work
in a country, would infringe one or more identifiable patents in that
country that you have reason to believe are valid.

  If, pursuant to or in connection with a single transaction or
arrangement, you convey, or propagate by procuring conveyance of, a
covered work, and grant a patent license to some of the parties
receiving the covered work authorizing them to use, propagate, modify
or convey a specific copy of the covered work, then the patent license
you grant is automatically extended to all recipients of the covered
work and works based on it.

  A patent license is "discriminatory" if it does not include within
the scope of its coverage, prohibits the exercise of, or is
conditioned on the non-exercise of one or more of the rights that are
specifically granted under this License.  You may not convey a covered
work if you are a party to an arrangement with a third party that is
in the business of distributing software, under which you make payment
to the third party based on the extent of your activity of conveying
the work, and under which the third party grants, to any of the
parties who would receive the covered work from you, a discriminatory
patent license (a) in connection with copies of the covered work
conveyed by you (or copies made from those copies), or (b) primarily
for and in connection with specific products or compilations that
contain the covered work, unless you entered into that arrangement,
or that patent license was granted, prior to 28 March 2007.

  Nothing in this License shall be construed as excluding or limiting
any implied license or other defenses to infringement that may
otherwise be available to you under applicable patent law.

  12. No Surrender of Others' Freedom.

  If conditions are imposed on you (whether by court order, agreement or
otherwise) that contradict the conditions of this License, they do not
excuse you from the conditions of this License.  If you cannot convey a
covered work so as to satisfy simultaneously your obligations under this
License and any other pertinent obligations, then as a consequence you may
not convey it at all.  For example, if you agree to terms that obligate you
to collect a royalty for further conveying from those to whom you convey
the Program, the only way you could satisfy both those terms and this
License would be to refrain entirely from conveying the Program.

  13. Use with the GNU Affero General Public License.

  Notwithstanding any other provision of this License, you have
permission to link or combine any covered work with a work licensed
under version 3 of the GNU Affero General Public License into a single
combined work, and to convey the resulting work.  The terms of this
License will continue to apply to the part which is the covered work,
but the special requirements of the GNU Affero General Public License,
section 13, concerning interaction through a network will apply to the
combination as such.

  14. Revised Versions of this License.

  The Free Software Foundation may publish revised and/or new versions of
the GNU General Public License from time to time.  Such new versions will
be similar in spirit to the present version, but may differ in detail to
address new problems or concerns.

  Each version is given a distinguishing version number.  If the
Program specifies that a certain numbered version of the GNU General
Public License "or any later version" applies to it, you have the
option of following the terms and conditions either of that numbered
version or of any later version published by the Free Software
Foundation.  If the Program does not specify a version number of the
GNU General Public License, you may choose any version ever published
by the Free Software Foundation.

  If the Program specifies that a proxy can decide which future
versions of the GNU General Public License can be used, that proxy's
public statement of acceptance of a version permanently authorizes you
to choose that version for the Program.

  Later license versions may give you additional or different
permissions.  However, no additional obligations are imposed on any
author or copyright holder as a result of your choosing to follow a
later version.

  15. Disclaimer of Warranty.

  THERE IS NO WARRANTY FOR THE PROGRAM, TO THE EXTENT PERMITTED BY
APPLICABLE LAW.  EXCEPT WHEN OTHERWISE STATED IN WRITING THE COPYRIGHT
HOLDERS AND/OR OTHER PARTIES PROVIDE THE PROGRAM "AS IS" WITHOUT WARRANTY
OF ANY KIND, EITHER EXPRESSED OR IMPLIED, INCLUDING, BUT NOT LIMITED TO,
THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE.  THE ENTIRE RISK AS TO THE QUALITY AND PERFORMANCE OF THE PROGRAM
IS WITH YOU.  SHOULD THE PROGRAM PROVE DEFECTIVE, YOU ASSUME THE COST OF
ALL NECESSARY SERVICING, REPAIR OR CORRECTION.

  16. Limitation of Liability.

  IN NO EVENT UNLESS REQUIRED BY APPLICABLE LAW OR AGREED TO IN WRITING
WILL ANY COPYRIGHT HOLDER, OR ANY OTHER PARTY WHO MODIFIES AND/OR CONVEYS
THE PROGRAM AS PERMITTED ABOVE, BE LIABLE TO YOU FOR DAMAGES, INCLUDING ANY
GENERAL, SPECIAL, INCIDENTAL OR CONSEQUENTIAL DAMAGES ARISING OUT OF THE
USE OR INABILITY TO USE THE PROGRAM (INCLUDING BUT NOT LIMITED TO LOSS OF
DATA OR DATA BEING RENDERED INACCURATE OR LOSSES SUSTAINED BY YOU OR THIRD
PARTIES OR A FAILURE OF THE PROGRAM TO OPERATE WITH ANY OTHER PROGRAMS),
EVEN IF SUCH HOLDER OR OTHER PARTY HAS BEEN ADVISED OF THE POSSIBILITY OF
SUCH DAMAGES.

  17. Interpretation of Sections 15 and 16.

  If the disclaimer of warranty and limitation of liability provided
above cannot be given local legal effect according to their terms,
reviewing courts shall apply local law that most closely approximates
an absolute waiver of all civil liability in connection with the
Program, unless a warranty or assumption of liability accompanies a
copy of the Program in return for a fee.

                     END OF TERMS AND CONDITIONS

            How to Apply These Terms to Your New Programs

  If you develop a new program, and you want it to be of the greatest
possible use to the public, the best way to achieve this is to make it
free software which everyone can redistribute and change under these terms.

  To do so, attach the following notices to the program.  It is safest
to attach them to the start of each source file to most effectively
state the exclusion of warranty; and each file should have at least
the "copyright" line and a pointer to where the full notice is found.

    <one line to give the program's name and a brief idea of what it does.>
    Copyright (C) <year>  <name of author>

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <http://www.gnu.org/licenses/>.

Also add information on how to contact you by electronic and paper mail.

  If the program does terminal interaction, make it output a short
notice like this when it starts in an interactive mode:

    <program>  Copyright (C) <year>  <name of author>
    This program comes with ABSOLUTELY NO WARRANTY; for details type `show w'.
    This is free software, and you are welcome to redistribute it
    under certain conditions; type `show c' for details.

The hypothetical commands `show w' and `show c' should show the appropriate
parts of the General Public License.  Of course, your program's commands
might be different; for a GUI interface, you would use an "about box".

  You should also get your employer (if you work as a programmer) or school,
if any, to sign a "copyright disclaimer" for the program, if necessary.
For more information on this, and how to apply and follow the GNU GPL, see
<http://www.gnu.org/licenses/>.

  The GNU General Public License does not permit incorporating your program
into proprietary programs.  If your program is a subroutine library, you
may consider it more useful to permit linking proprietary applications with
the library.  If this is what you want to do, use the GNU Lesser General
Public License instead of this License.  But first, please read
<http://www.gnu.org/philosophy/why-not-lgpl.html>.
```

---

If you think a license or credit is missing or wrong, please
[file an issue](https://github.com/taucad/tau/issues/new).
