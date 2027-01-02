# Changelog

## 0.26.0 (2027-01-02)

### Features

- feat(runtime): add a USD kernel that places parts from every other kernel (#4470) (d3869ec51)

## 0.25.0 (2026-12-31)

### Features

- feat(git-server): answer fetches from memory in production (#4436) (f91616e78)

### Other changes

- test(root): Expire 2 quarantined tests in 2 projects (#4455) (21c8b4f14)

## 0.24.0 (2026-12-30)

### Features

- feat(api): list the artifacts of all projects of an account (#4385) (568a74b1e)
- feat(params): read units from Python, show them in the pane and find lengths that say none (#4366) (1ed9372a5)
- feat(params): say what the numbers of a model are, in every language (#4359) (91114c953)
- feat(git-server): prove that a fetch answered from memory is whole (#4333) (7816f2010)
- feat(git-server): deploy to production with each API release (#4311) (d98aae218)
- feat(api): artifacts, files of one version that a link can show (#4310) (86b2299a6)
- feat(git-server): answer a fetch from memory when nothing newer matters (#4283) (c8fd8213c)

### Fixes

- fix(api): answer with the other artifacts when one project does not (#4394) (482d6ee51)
- fix(git-server): extend only the asked-for branches of a shallow copy (#4320) (0649dd4ef)

### Other changes

- docs(root): make formal verification the rule for new logic (#4332) (d71129839)

## 0.23.0 (2026-12-29)

### Features

- feat(api): send staging's Git requests to the Rust server (#4266) (979823a45)
- feat(desktop): Offer to update out-of-date agent CLIs (#4248) (8e4362abc)
- feat(api): Compare the two Git servers on staging (#4252) (36346c7d8)
- feat(api): Put a device's signing key on the person's GitHub account (#4241) (cfda4eca3)
- feat(api): say which projects were made in Rev0 (#4230) (7467eb4f1)
- feat(share): open links to versions in private GitHub repositories (#4222) (032ccfb85)
- feat(share): open one version of a project kept in Tau, and prove what a link opens (#4209) (079272cb4)
- feat(git-server): Make a small push durable with one write (#4202) (59844706f)
- feat(git-server): Store smaller packs and take seals (#4199) (4fec5bc90)
- feat(git-server): Serve Git from the bucket in Rust (#4195) (0fc4de94c)
- feat(api-auth): Add Sign in with Claude and ChatGPT (#4190) (6f90620aa)
- feat(api): Time each stage of a Git request (#4191) (7566e2ae7)
- feat(share): open one exact version of a public GitHub project from a link (#4174) (11132d753)
- feat(api): Let Rev0 connect GitHub from its sign-in sheet (#4172) (00148b84a)
- feat(api): Sign Git versions and keep an account's signing devices (#4178) (84e9fed49)

### Fixes

- fix(api): read on when a repository's packs are joined behind a push (#4273) (2c9e60e8f)
- fix(api-database): replace billing triggers without dropping them (#4257) (65c9f2706)
- fix(desktop): Refresh external agent models without a restart (#4239) (09de8d403)

### Performance

- perf(api): answer a git push before recording it, and read beside sign-in (#4205) (174ba816e)
- perf(api): Answer a Git request with at most three database trips (#4197) (6b561e27b)

### Other changes

- test(api): Measure Git save, push, fetch and first copy by phase (#4186) (692d28066)
- ci(formal): Repeat recorded TLA+ verdicts with tlx at the release gate (#4170) (1e426be79)

## 0.22.0 (2026-12-27)

### Features

- feat(api-llm-gateway): Add Gemini Helium as a recommended model (#4121) (8ac80339b)
- feat(api): Offer both Qwen 3.5 models for download (#4095) (dead84f7f)
- feat(api): Charge spoken conversations to Tau credits (#4093) (2271c558b)
- feat(api-billing): Credit purchases made through Apple (#4071) (11015b803)
- feat(api): List the language models a device can download and publish their files (#4068) (2df3e8207)
- feat(api): Carry spoken conversations for Rev0 through a guarded voice socket (#4052) (65d0a9a11)
- feat(ui): Give the app's ids their own types and make plain ids an error (#4041) (e2da8969f)
- feat(ui): Repair a stored wasm that fails its integrity (OW11) (#4042) (be249993d)
- feat(api-llm-gateway): Add Opus 5.6 and Sonnet 5.6 as recommended models (#3941) (0f6c3c312)

### Fixes

- fix(api-llm-gateway): Show Gemini Helium as Gemini 4 Helium (#4125) (2b11ae9e6)
- fix(api-billing): Report a purchase that Apple sold and Tau cannot credit (#4104) (054961aa8)
- fix(api-agent-observability): Never record what is made in Rev0 (#4074) (8e2528ef9)

### Other changes

- chore(api): Turn on Rev0's spoken conversation on staging, 30 minutes a day (#4079) (74faee47e)

## 0.21.0 (2026-12-25)

### Features

- feat(api): Give the API and billing ids their own types (#4031) (cfac909a1)
- feat(root): Give agent host, chat and shared library ids their own types (#4023) (78d23d16d)
- feat(root): Give runtime, revision and workbench ids their own types (#3951) (22c38cac6)

### Performance

- perf(tscircuit): Rebuild only what an edit touches, and draw pad clearances from their optics (#3945) (7f62404f7)

### Other changes

- test(revisions): Quarantine 1 flaky test (#4029) (93d68bf58)

## 0.20.0 (2026-12-24)

### Features

- feat(openrscad): Rebuild only the parts a change reaches (#4007) (c136c0bc8)
- feat(api-projects): Take a project's thumbnail as raw bytes (#4003) (c28d83e1b)
- feat(api): Give Rev0 its own sign-in client and offer Sign in with Apple (#3996) (095e72753)
- feat(replicad): Answer the brep view with a parametric artifact (#3952) (82c868761)
- feat(ids): Say what an id is, and read stored ids through one helper (#3947) (3359cd7b2)
- feat(api-projects): Publish the generated thumbnail so a cloud link shows its model (#3939) (a2228e7f9)
- feat(viewer): Cast soft shadows between parts with a world-fixed key light (#3862) (59d747693)
- feat(share-card): Give every share link a preview card made from its project thumbnail (#3926) (680b826ae)
- feat(viewer): Draw a board's check markers and show them from the issues list (charter W6) (#3898) (65b0fe8db)
- feat(viewer): Choose PCB layers in a panel (charter W9) (#3888) (346f82f0a)
- feat(replicad): offer the brep view, the build's face table (#3882) (ae640c0d3)
- feat(replicad): Trace parameters by replaying the rewritten bundle against the operation tier (#3875) (4c53d3b03)
- feat(viewer): Read the TAU_electrical document, hold feature selection and hit test the board (#3868) (985d1d945)
- feat(runtime): List each kernel's views and exports, with file shapes and routes, in the capabilities manifest (#3878) (75c453564)
- feat(runtime): Admit the brep-table kind and a GPU-presented predicate (#3853) (882f5b1ca)
- feat(electrical): publish the package (#3873) (cde28ebe4)
- feat(tscircuit): add the assembly view (#3866) (3107795b6)
- feat(electrical): Apply the second review of the TAU_electrical contract (#3865) (a2f372b90)
- feat(www): Rebuild the homepage around the drone project (#3830) (3495af7a5)
- feat(electrical): Add the TAU_electrical version 1 contract (#3863) (630c75e1a)
- feat(tau-examples): Add the Wren 85 micro drone, buildable at home (#3829) (5e9210b1c)

### Fixes

- fix(replicad): Measure volumes and areas accurately (#4002) (0097a57f1)
- fix(replicad): Count GLB edge groups in XYZ scalars so the mesh view keeps its edges (#3969) (1a4e7d959)
- fix(revisions): Publish from a browser worker without overflowing its stack (#3943) (6bccc02f9)
- fix(publish-ui): Upload the NanoRaster thumbnail as the cloud preview, unchanged (#3899) (a8958a8ca)
- fix(host): Keep Claude's Always Allow, the chosen mode and the 1M model across sessions (#3914) (7c95dbe22)
- fix(viewer,electrical): Address the W4 reader review (#3886) (3a8a13029)
- fix(host): Serve each export on an available route with its own content and options (#3871) (bd57f3631)
- fix(field-core): Refuse a field program whose hashes do not match its content (#3854) (ebd086b74)

### Other changes

- test(revisions): Expire 1 quarantined test (#3972) (41fdf5dd0)
- test(root): Quarantine 7 flaky tests in 5 projects (#3957) (8c7e7e0d7)
- test(root): Expire 8 quarantined tests in 5 projects (#3956) (0905d7118)
- chore(root): Release the npm packages as v0.1.0-beta.12 (#3894) (47d1deece)
- test(field-core): Share the thin-shell ear fixture and hold the viewer's march to it (#3855) (daf3525a1)
- test(revisions): Quarantine 1 flaky test (#3837) (4bf675419)
- chore(root): Release the npm packages as v0.1.0-beta.11 (#3818) (bff7be873)

## 0.19.0 (2026-12-17)

### Features

- feat(field-core): Add fieldMarchProfile, the shared field ray-march parameters (#3820) (da0d772d0)
- feat(ids): Brand log, run, shell execution, request and GitHub ids (ID8, ID9) (#3813) (60668cb38)
- feat(ids): Brand user ids, storage owners and billing ids (ID7) (#3808) (2186fcf75)
- feat(desktop): Mesh WGSL fields on a window's GPU (openFieldSampler) (#3798) (a73fc5fe6)
- feat: Draw WGSL fields in thumbnails, agent screenshots and UI captures (WP-12) (#3783) (41dc1058c)
- feat(image): Draw WGSL fields through NanoRaster's implicit-surface input (WP-12) (#3782) (f80f16daf)
- feat(slicer): Slice, print and measure WGSL fields through their mesh (#3780) (b8e2c9497)
- feat(wgsl): Mesh a field into a model view and GLB, glTF, STL and 3MF exports with colour (WP-11) (#3776) (72173e727)
- feat(field-core): Sample a field for the mesher on WebGL2-only browsers (#3775) (89e28dfad)
- feat(desktop): Validate WGSL with the window's Tint and offer the WGSL kernel on desktop (#3770) (c60046ead)
- feat(field-core): Add the field mesher's GPU half on WebGPU compute (WP-11) (#3765) (1e13c97de)
- feat(assimp): keep per-vertex colour in 3MF and opaque PLY exports (#3767) (be997f0aa)
- feat(geometry-core): write per-vertex colour and material into GLB and glTF (#3763) (a75b326a5)
- feat(field-core): Add the field mesher's CPU half, manifold dual contouring (WP-11) (#3762) (71adde8ee)
- feat: List the WGSL kernel and ship its agent skill (T-09) (#3752) (01bca1d46)

### Fixes

- fix(api-database): Require verified TLS for every remote PostgreSQL client (#3800) (a2dc04701)
- fix(wgsl): Wire the WebGL2 mesh route only from naga's kernel (#3790) (442b22683)
- fix(wgsl): Bound PNG inflation and gate PRs on the field browser rows (#3777) (c3db5327e)
- fix: Answer every WGSL validation request and keep application ports out of the compute slot (#3774) (bea5a1c69)
- fix(billing): Derive the Billing page and plan access from one entitlement lifecycle (#3773) (c0ac9274b)
- fix(viewer): Give the softbox a dark sky and a floor bounce so metals read as metal and undersides are lit (#3724) (4106e41ed)

### Other changes

- refactor: Name job, attempt, artifact, runner and durable stream ids by their kinds (ID6) (#3791) (2a7437d82)
- refactor: Name workspaces, tabs, checkouts and editor panes by their id kinds (ID5) (#3769) (9a1d48204)
- refactor: Give content, action and scene digests their kinds (ID4) (#3748) (c489b83bd)

## 0.18.0 (2026-12-15)

### Features

- feat(viewer): Guard the field presenter and publish its GPU issues (WP-06) (#3733) (858f11354)
- feat(wgsl): Compile raw WGSL models into field artifacts (#3720) (94fff84e0)
- feat(ui): Open each surface on the first view whose media it reads (#3719) (8f9d0cad5)
- feat(runtime): Admit field artifacts with their own content issue code (#3717) (bc6bcc369)
- feat(grammars): Highlight WGSL and WESL in every code surface (#3711) (e966c721e)
- feat(occt-core): Default kernel views to the high tessellation preset (#3708) (2b8f454ce)
- feat(field-core): Add the field artifact contract, version 0 (#3716) (26db0dcc0)
- feat(workbench-panes)!: Rename the kinematics pane to motion (#3701) (659b75d29)
- feat(viewer): Size ambient occlusion to the model (#3669) (f02ce56c1)
- feat(api-llm-gateway): Recommend GPT-6.3 Astra and keep GPT-6.2 Astra unrecommended (#3670) (a6d69267b)
- feat(viewer): Retire the neutral room from the viewer and its render profile (#3665) (bc314fd4a)
- feat: Parse project, publication and share ids where they enter the API (ID1) (#3659) (a86efc72f)
- feat(ui): Let a held copy keep in sync or become a separate project (W9) (#3414) (08aa2e50b)
- feat(viewer): light models with the softbox studio by default (#3655) (56ceaf45b)
- feat(image): Map the viewer render profile into captures on nanoraster 0.11.1 (#3653) (47ea0698e)
- feat(viewer): let lit parts light the floor under Lights on (#3639) (888acad97)
- feat(viewer): Ground the default scene with a soft overhead shadow and gradient backdrop (#3622) (2340cbf33)
- feat(viewer): let light sources light the model and add a lights-on presentation (#3627) (469bfb337)
- feat(viewer): glow lit light sources and keep them bright under AO (#3624) (d8577fb5b)
- feat(viewer)!: Add the softbox studio, retire the studio environment and fix software-tier reflections (#3616) (365eb74e3)
- feat(chat): Name each exported file and refuse clashing downloads (#3595) (66663899b)
- feat(oxlint): Refuse a hand-built Tau Cloud URL outside the cloud-path builder (#3589) (329b87bf0)
- feat(chat)!: Hand files to the person with send_files and fold every export (#3569) (18fe066cc)
- feat(chat): Cut the plain-language prose over to every chat and remove the human-prose flag (#3574) (d88873455)
- feat(tscircuit): render project-file models and .kicad_mod footprints (#3562) (84fbdb43c)
- feat(agent-host): Send a relaying worker's late subscriber the holder's tail (chat reconnect W3) (#3543) (847b1a8bf)
- feat(agent-host): Send a late live subscriber the open blocks first (chat reconnect W2) (#3540) (bd6668819)
- feat(ui): Hold only the turn in the chat session machine and release it from the log and the outbox (turn reduction W6b) (#3524) (d634cf1e8)
- feat(scripts): open flake owner issues on the private tracker and render INBOX.md (#3499) (9ab36955b)
- feat(grammars): Highlight C and C++ through the shared grammar registry (#3466) (db2d7ddc1)
- feat(ui): Close out the tool card audit with one row rhythm and outcome model (#3477) (cef1482e4)
- feat(tscircuit): Render KiCad parts in their real finishes (#3464) (88ac88cff)

### Fixes

- fix(api): Drop the per-account project ceiling and report a refused backup as itself (#3707) (671705fac)
- fix(camera): Keep a usable near clip plane when zooming into the model (#3689) (d37a4ab34)
- fix(project-library): Say the cloud, and finish W9's held-copy follow-ups (W10) (#3656) (f95d638fb)
- fix(parameters): Bind each tuple item independently before collapsing to /\* (#3654) (040831ffb)
- fix(bundler-core): Resolve peers as npm does so a project npm installs installs in Tau (#3596) (943da6c55)
- fix(ui): Name the cloud project, not the route key, at every Tau Cloud call (#3583) (a6d73e6bf)
- fix(desktop): Answer desktop ratings, read newer rating records and bound the purposes read (#3578) (4576d8555)
- fix(filesystem): Keep root compares on the registered index (STO-25 W6) (#3532) (7954a6a09)
- fix(filesystem): Read a new snapshot of a file a concurrent write invalidated (#3238) (4bb3a5469)

### Performance

- perf(revisions): Faster working-tree comparisons (STO-25 W4) (#3514) (420773d73)
- perf(revisions): Fetch the render closure first; mark only drawn geometry (E4f) (#3299) (c08e5cf72)

### Other changes

- refactor: Name the git storage plane's project by a repository id kind (ID3) (#3745) (da9481d83)
- refactor: Give run ids, project ids and branch names their kinds in revisions (ID3) (#3742) (63aec99a1)
- refactor: Give chat, turn and revision ids their kinds in revisions (ID3) (#3732) (d5fcaa117)
- refactor: Give checkout ids, branch names and revisions request ids their kinds (ID3) (#3730) (7bb93bd8a)
- refactor: Give revision and tree ids their kinds (ID3) (#3726) (7aa2cf85a)
- refactor: Give the remaining chat history ids and the worker connection their kinds (ID2) (#3702) (bbe3637bc)
- refactor: Give the agent host and ACP session ids their kinds (ID2) (#3698) (a3782ce3a)
- refactor: Give each kind of request id its own kind (ID2) (#3697) (4026bd43f)
- refactor: Give chat messages, turns and tool calls their id kinds (ID2) (#3696) (08c0145fb)
- refactor: Give the page's chat ids their kind (ID2) (#3693) (aa21f08c9)
- refactor: Give model attempt and chat ids their own kinds (ID2) (#3687) (12eb46e0b)
- refactor: Give run, command and operation ids their own kinds (ID2) (#3663) (84410f344)
- refactor: Name route keys as working-copy keys and type project ids in the app (ID1) (#3660) (cfa854d7e)
- test(revisions): Quarantine 1 flaky test (#3606) (3ae6f6957)
- test(root): Point 15 quarantine entries at the flake tracker (#3603) (aa4d0ff9f)
- refactor(filesystem)!: Delete row ids and the notice version (STO-25 D4) (#3529) (932869374)
- refactor(filesystem)!: Delete trust from rows (STO-25 D3) (#3517) (5550d6225)
- refactor(revisions)!: Delete the tree write's entry ids (STO-25 D2) (#3485) (3913ae63c)
- test(filesystem): Quarantine 1 flaky test (#3508) (61106fe5a)

## 0.17.0 (2026-12-08)

### Features

- feat(ui): List each working copy and open a project by its id (W8) (#3409) (42b155223)
- feat(ui): Give every working copy its own device key (W7) (#3397) (a694ca38e)
- feat(filesystem): Guard aliased folders and restore a clone's identity from its remote (W6) (#3390) (ac565f7dd)
- feat(ui): Key device state by working copy (W5) (#3383) (3ddbf4774)
- feat(revisions): Run revisions per working copy and hold a copied folder from the cloud (W4) (#3375) (993a3c337)
- feat(chat): Admit each tool part for display against its schemas and demote the unreadable ones (WP3) (#3366) (fed10370f)
- feat(ui): Offer Machines as one Experimental setting, off by default (#3339) (b4b4c9947)
- feat(api-llm-gateway): Move GPT-6 Astra and Sol to GPT-6.2 (#3344) (5183c2f02)
- feat(chat): Add a human-prose flag that selects plain-language reply guidance (#3312) (501f4146a)
- feat(chat-ui): Add the agent prose policy and its plain-words host text (#3321) (ee28f56c5)
- feat(desktop): Provision the Windows sandbox at install and set it up only on a click (#3320) (021b32a63)
- feat(ui): Draw agent question cards like Claude's decision card and tidy late answers (#3314) (de5e1ddc2)
- feat(runtime): Hand shared interrupt words to the client so a superseded build stops its running native call (#3302) (2e9a40121)

### Fixes

- fix(chat): Address review findings on the tool card overhaul (#3453) (908985c14)
- fix(revisions): Stop a camera save from flipping the project dirty in desktop Chrome (#3408) (ab9c39f7c)
- fix(ui): Close the tool part isolation review findings (privacy, gate, seam, approvals) (#3381) (522d66d55)
- fix(chat-ui): Address CodeRabbit findings from the chat reconnect W8 follow-up (#3295) (f4138ace3)
- fix(backup): Admit every first backup and ship backup admission observability (#3310) (4c6fa3ef3)

### Performance

- perf(revisions): Read cold chat records from the catalogue first (E4e) (#3296) (baddb4451)

### Other changes

- chore(root): Move to GeoSpec 0.7.1 (#3444) (726d12e4b)
- chore(root): Release the npm packages as v0.1.0-beta.10 (#3417) (8f87cc756)
- refactor(chat): Derive MyTools from the uiMessageTools registry (WP5) (#3380) (d5cc0cd89)
- refactor(ui): Render every tool part through one typed renderer map over the registry (WP4) (#3376) (29fce0352)
- refactor(revisions)!: Delete the row comparison (STO-25 close-out D1) (#3300) (3458f82c5)

## 0.16.0 (2026-12-03)

### Features

- feat(api): Run the billing and maintenance workers on one Machine and let staging scale to zero (#3292) (5f3da08d3)
- feat(ui): Keep chat ratings as a device record and deliver them until held (chat reconnect W8) (#3289) (e0ca5b03f)
- feat(vitest-ci): Adopt Vitest 5 attempts, last-failed, wait timeline and fake node timers (#3278) (8cb2b9764)
- feat(filesystem): Hold tree-write ids until verified; durable voidIds (E1b-VI) (#3265) (f27b09be7)
- feat(revisions): Answer a checkout's comparison from trust rows (E1b-3) (#3250) (54b18a6f9)
- feat(filesystem): Import placement rows and Project Index trust (E1b-5) (#3251) (026007740)
- feat(filesystem): Trust rule, switch and precondition from rows (E1b-2) (#3247) (4779f03d9)
- feat(filesystem): Trust rows carry ids; measured record and answered row (E1b-1) (#3249) (6b55b54fc)
- feat(revisions): Tree writes record entry ids and verify by path (E1b-4) (#3248) (465392c4a)
- feat(filesystem): Declare the E1b trust-from-rows contract (#3245) (bb617777b)
- feat(filesystem): Address project routes by a route id and drop duplicate-id from discovery (W2) (#3231) (b9db0192e)
- feat(revisions): Refuse a tree write over a file created at a path it owes (E1a) (#3229) (a0d4a3cb2)
- feat(project-core): Brand project and working-copy ids and key library rows by working copy (W1) (#3207) (194278f1b)
- feat(ui): Open the served folder as the project on a page tau serve served (#3191) (3847b53ca)
- feat(filesystem): Take a dead node host's roots out of service until a re-check admits them (#3190) (1f9bade3c)
- feat(ui): Number comments 1 to n and close them up after a delete (#3197) (6d15f8736)
- feat(ids): Brand ids through one helper and lint every boundary id (branded ids ID0) (#3171) (aa9060bb3)
- feat(filesystem): Recover unfinished appends, scope import placement and confine the agent host to .tau/chats (E1a) (#3179) (7a77608ba)
- feat(chat): Say that verdict calls may follow edits in the same response (OB-2) (#3163) (df2f89466)
- feat(ui): Line up agent models and effort as Claude Code's picker does (#2902) (eae0dd982)
- feat(filesystem): Recover a dead tab's staged files by owner lock before removing them (E1a) (#3160) (0f7353df3)
- feat(runtime): Key builds by the kernel options and resolved parameters they read (#3107) (506f066f8)
- feat(runtime): Bound deferred publications per edit and drain workers before terminating (#3115) (29700fa44)
- feat(filesystem): Check a tree write's origin and each file's expected bytes before writing (E1a) (#3146) (38e900149)
- feat(filesystem): Replace every OPFS edit through a staged sibling and move (E1a) (#3136) (3f61110d5)
- feat(ui): Admit panes one at a time behind the admissionOrder flag (E2c) (#3129) (fe4657af3)
- feat(filesystem): Void trust after unmarked writes with a canary, an unmarked lock and an epoch reset (E1a) (#3120) (f8a59b9f8)
- feat(filesystem): Mark and record each write in a trust table (E1a) (#3109) (aac6251c6)
- feat(filesystem): Route every writer through one write seam (E1a) (#3079) (a3cd95b00)
- feat(ui): Define the project open marks once and gate renders to first view (#3059) (9235cff24)
- feat(ui): Word chat recovery by its residual, each with its action (HA5) (#2942) (d4894a381)
- feat(filesystem): Serve an admitted root as one child directory only (TS-1) (#3061) (5d3146317)
- feat(rpc): Add a msgpack codec that keeps undefined apart from null (TS-1) (#3062) (4c8a21994)
- feat(agent-host): Let the skills a task needs be activated together (#3063) (6e6c89e9a)
- feat(ui): Say when the snapshot's file list is complete and carry tau.json in it (#3055) (b51be3314)
- feat(viewer): Let comment pins land on section caps (#3035) (60648d425)
- feat(viewer): Label viewer events with the rasterizer and count viewer sessions (#3039) (2481c8aca)
- feat(ui): Comment pins on a phone, pins on composer tiles, a light pin picture, and the mark up review fixes (#3020) (a84213144)
- feat(formal): Acknowledge reviewed sources with one review file per change (#3013) (c464e7274)
- feat(chat)!: Raise the AGENTS.md cap to 32 KiB and drop the line cut (#3012) (5ff767799)
- feat(filesystem): Reset only the watches a topology change can reach (FW5) (#2997) (1781e8aed)
- feat(ui): Keep no attachment state for a chat read from its file (HA2) (#2916) (a04dd4385)
- feat(python-kernel-core): Seal and run Build123d on Windows x64 (#2528) (cbf1e037f)
- feat(filesystem): Rank background provider calls behind interactive ones (FW4) (#2976) (046741121)
- feat(filesystem)!: Retire the .tau/AGENTS.md and .tau/skills registry rows (#2975) (7104d6697)
- feat(ui): Read a chat's own segment from the file and attach its settled run (HA1) (#2900) (8c6111685)
- feat(billing-ui): Show credits left and never credit holds (#2910) (a66096021)
- feat(api-auth): Prune Tau Desktop's rotated refresh tokens in the nightly maintenance pass (#2983) (3d6b1335d)
- feat(sandbox): Contain Windows native workers through the sandbox helper (#2527) (8392365d2)
- feat(api): Bill a stopped model step for what it used (D-3) (#2938) (7b181aca8)
- feat(revisions)!: Generate only the ignore lines stock Git needs, and stage under .tau/staging (#2909) (2ecef2c1c)
- feat(api-auth): Accept Tau Desktop's access token on Tau routes and keep governance on the web (#2962) (32a6ce135)
- feat(api-auth): Add the OAuth provider for Tau Desktop sign-in (#2947) (15b2895a7)
- feat(filesystem): Prove copies by probe and decide a delete under its lock (FW3) (#2934) (77007d9e0)
- feat(agent-tools)!: Follow the Agent Skills spec for skill frontmatter (#2922) (fa1a34f04)
- feat(ui)!: Read project instructions from a root AGENTS.md (#2919) (753bd5a71)
- feat(ui): Report chat read failures and pin the reattach harness (HA0) (#2869) (43d5b5ac6)
- feat(filesystem): Keep a discovery index that nominates while storage decides (FW2) (#2898) (f20a70475)
- feat(api-llm-gateway): Default every reasoning model to medium effort (#2868) (66ca9bb22)
- feat(filesystem): Count discovery scans and hold library mutations to a budget (FW0) (#2867) (9f8dc6f40)
- feat(ui): Pin comments on the model for the chat, behind the comment pins flag (#2881) (6eef56b86)
- feat(ui): Show the chat transcript without the AI SDK (T4) (#2846) (dccd460f0)
- feat(ui): Fold every finished turn with the time it worked (#2860) (72f23cd2d)
- feat(vitest-ci): Recorded retry in every Vitest config (FQ-4) (#2848) (d720510dd)
- feat(vitest-ci): Per-project quarantine.json, the reporter's verdict and validate-quarantine (FQ-5) (#2847) (d2dfede9f)
- feat(ui): Show the chat transcript as a synchronous fold of the projection (T2) (#2843) (bf3ba8cb5)
- feat(telemetry): Carry tool-result delivery and admission phases on agent.turn (B4) (#2839) (6bccb9b0e)
- feat(ui): Keep an open host's deployment answer fresh before a send (C7) (#2838) (dba203f81)
- feat(vitest-ci): Record one outcome row per test execution in every Vitest config (FQ-1) (#2824) (425b9beee)

### Fixes

- fix(runtime): Keep a preparation ready when its staging folder cannot be removed (#3291) (f78f283c7)
- fix(filesystem): Trust answer reads, fresh walk and monotone index merges (E1b-2P) (#3264) (62e0738c8)
- fix(filesystem): Name or remove the staged copy when a streamed write's move fails (#3246) (561ff0eea)
- fix(filesystem): Keep the staged copy when a move fails part way (#3242) (e5fe7fe36)
- fix(filesystem): Keep the sibling of a replace over an unrecorded file (#3240) (ecd4024f7)
- fix(filesystem): Keep every unapplied write route out of the record (E1a) (#3239) (5fda5ff55)
- fix(agent-host,filesystem): Answer pending interrupts behind the chat's writes and name the native watch backend (#2285) (#2949) (5002adc48)
- fix(occt-core): Report an open solid as a geometry error so evaluate_model is not ready (#3228) (1e53f79c2)
- fix(agent-tools): Name each source revision a GeoSpec run loaded once, and record M-1 (#3208) (1c968e72d)
- fix(vitest-ci): Keep end-to-end specs/ directories out of the never-quarantine formal models (#3184) (41b00cee5)
- fix(chat): Record Send now as a handoff, never as the person's Stop (#3165) (91effa769)
- fix(revisions): Let a save's cut take the running comparison's walk, so a save captures once (B1) (#3088) (60b0d3f69)
- fix(billing): Show saved usage as offline while the last-known owner cannot be checked (#3044) (48a6fe76a)
- fix(ui-e2e): Stream large e2e evidence instead of holding it in the Vitest process (#3076) (1ac6add87)
- fix(revisions): Mint every save at once; pushes stay debounced, mints are not (D11) (#3027) (691e2b948)
- fix(agent-host): Record the boot in the Node writer marker (HA6) (#2933) (069a2986d)
- fix(runtime): Key a document's display mesh by its build's evaluate options (#3067) (7d1e21a46)
- fix(api-billing): Finish every Stripe webhook source with a recorded outcome (#3060) (2bec0f085)
- fix(filesystem): Share watchTree so the agent-host chat store survives a directory becoming a file (#2931) (a32a82c23)
- fix(agent-host): Retry a refused claim to the still-closing bound and end applied queue items (HA4) (#2927) (d2a8da9af)
- fix(agent-host): Send evaluate_model's summary, mechanism, views and exports to the model and compact a passing test_model result (#3054) (9d4c3434d)
- fix(agent-host): Resolve an external request still flushing when its run ends (#3018) (9f4f1e550)
- fix(host): Make the host unit suite pass on Windows (#2398) (3ff5dc980)
- fix(agent-host): Keep observing chats when a workspace directory becomes a file (#2995) (94b52a37d)
- fix(revisions): Re-head the checkout a landed merge moved before the next cut (#3004) (909ef943c)
- fix(ui): Retry a lost remote read inside the host attachment (HA3) (#2920) (55ad58eb1)
- fix(vitest-ci): Never record an expected failure as a retried pass (#2937) (b66e73f26)
- fix(revisions): Pull again when the move stream's tail settles after the open pull (#2523) (9973c0483)
- fix(filesystem): Make worker spans readable from the page (#2014) (#2437) (c86e34395)
- fix(api): Load the OAuth provider with its own zod in the built API (#2960) (eaf64ad63)
- fix(api-billing): Keep operator-closed unattributed cases closed and make tier U a warning (#2946) (df85105ff)
- fix(ui): Unify thumbnail, preview and capture framing, and fix the e2e thumbnail, model-pane and headless capture rows (#2483) (4f10b162a)
- fix(root): Close twenty-six chat defects found by the launch audit (#2815) (84698890a)
- fix(ui): Hold a send its host refuses with a wait, and drop a queued prompt restored as a draft (#2880) (6fc9cb54b)
- fix(ui): Send straight into the thread when nothing runs, and let Stop take a pending send back (#2814) (0e2ca356c)
- fix(billing): remove the GPT-5 generation and bill Gemini 4 at standard price (#2871) (a643c2140)
- fix(project-library): Delete one copy of a duplicated project by its folder (W0) (#2831) (6252c602b)
- fix(desktop): Make the W9 packaged rows pass: real offline launch, safe mode in the native host (#2821) (1f18426ae)
- fix(archive-core): Outlast a two-minute DNS failure on every CI download (#2825) (bfd3ec8e3)
- fix(host): Keep an ACP adapter's last stderr in its exit report; make replicad.kernel.test work from a fresh checkout (#2809) (58e877b9e)
- fix(revisions): Refuse Tau Cloud sync in safe mode (W9 R5) (#2800) (9bac31444)

### Performance

- perf(revisions): Prune the row path's head listing by subtree id (E1b-HL) (#3266) (cbecfd478)
- perf(runtime): Evict compute store exports, then meshes, then builds (#3102) (210f89b72)
- perf(project-library): List a project's chats in one bridge call and watch chat metadata only for mounted readers (FW6) (#3056) (a977c26bb)
- perf(host): Prewarm the ACP adapter when the agent is selected (WP-18 step 1) (#2993) (da9fd4ed3)
- perf(agent-host): Parse each row once, fold the ledger incrementally, and write compact chat logs (WP-10 A5, WP-11, WP-17) (#2943) (d2d86dadf)
- perf(agent-observability): Reuse an undecided purposes answer too (WP-02) (#2966) (cafd4acec)
- perf(agent-host): Mark each leg of a chat turn on the performance timeline (WP-00) (#2905) (f480fbc95)
- perf(filesystem): Walk a warm statTree's nodes once, with no entry per file (#2475) (e5c4be40c)
- perf(billing): Read a chat's receipts in one batch request on reopen (WP-13) (#2928) (204c5b705)
- perf(agent-observability): Reuse a recent granted purposes answer for 10 s (WP-02) (#2929) (f7a9c58f6)
- perf: Hold from the settled prefix, gzip gateway bodies and share the OpenAI cache key (WP-15) (#2923) (2b58d92a4)
- perf(agent-host): Pipelined durability barrier on OPFS, Node and the provider leg (WP-10 step B) (#2921) (f839ddbfb)
- perf(ui): Publish live chat changes once per frame and make the selector view cheap (WP-06) (#2914) (9d1231f9b)
- perf(api): Warm connections and one-transaction model admission (WP-05, WP-14) (#2907) (70fb0d893)
- perf(agent-host): Write a batch of log rows with one fence check and one flush (WP-10 step A) (#2912) (4593df4d2)
- perf(ui): Bound the agent host's code load and read consent once per moment (WP-02, WP-03) (#2903) (4dbf5f342)
- perf(agent-host): Conflate live deltas at the source, one per block per frame (WP-08) (#2901) (f866862d2)
- perf(project-library): Drop the discovery scans nothing needs (#2896) (58a372f56)
- perf(ui): Name a new project while its prompt is written (C1) (#2840) (84dbf8e6f)

### Other changes

- build(root): Upgrade Nx from 22.7.12 to 24.1.0 (#3277) (281b7726c)
- test(filesystem): Gate unmarked and unscoped writes and prove the E1a properties (#3237) (0a844dd2c)
- refactor(filesystem): Scope manifest, identity and commit writes (E1a) (#3212) (bc17d6d94)
- ci(root): Start the e2e rows that restore no queue build when the plan ends (#3223) (c279ebe5b)
- test(desktop-e2e): Host attachment rows 12 and 17 on a shared tau serve folder (#3204) (9cb4b1996)
- ci(root): Run Windows unit revisions as one row per test shard (P-E C) (#3150) (188d37186)
- build(root): Upgrade Vitest to 5.1.2 (#3077) (226e3706f)
- ci(formal): Give api-billing's EventualResolution liveness check a 4 GB heap (#3090) (fea43761a)
- refactor(agent-host)!: Schedule a response's tool calls through one shared or exclusive gate per run (#3032) (198358ece)
- ci(formal): Give api-billing's nightly checks shards and three-attempts a 4 GB heap (#2986) (e9798f30b)
- Revert the WP-16 step economy prompt guidance and record its measurement (#2985) (17d6bd697)
- Ask the agent to write a step's files together and update the task list beside its next call (#2979) (09be7ffc8)
- Keep the chat id out of the system prompt so new chats share the OpenAI cache (#2970) (8afe99eb4)
- ci(root): Add the Windows unit lane and gate merges on it (R2) (#2389) (d4f7651b1)
- ci(root): Move CI to Node 26 LTS and keep a Node 24 floor lane (#2764) (914e58791)

## 0.15.0 (2026-11-24)

### Features

- feat(ui): Read plan facts as a union and fix the unresolved-plan consumers (adaptive app W4) (#2670) (219e67899)
- feat(ui): Add the deployment mode owner and the three-valued build ceiling (adaptive app W1, W2) (#2658) (096e87616)
- feat(api-projects): One stable cloud link per project (#2646) (51a10acd3)
- feat(api-llm-gateway): Add Gemini 4 Neon as a recommended model (#2645) (fc4fd4728)
- feat(agent-tools): Report build reuse and cost in evaluate_model; compose GLB and glTF exports from kept meshes (G3, N14) (#2624) (d9e9f7bf0)
- feat(replicad): Adopt @taulabs/replicad 1.2.0-beta.2, release each build's handles and bound the live tier by bytes (P7, E12) (#2611) (ea3261776)
- feat(ui): Name the cloud and the account as things, not the product (#2585) (b2ef2b157)
- feat(desktop): Resilient startup, safe mode, folder states and Locate (#2548) (ad1fac8ba)
- feat(host): Choose every host's billing layer from the deployment answer (#2586) (945108c65)
- feat(ui): Offer Tau Desktop and rewrite the update notice in a shared sidebar notice stack (#2557) (f78bf9c5d)
- feat(cadmpeg): Open native CAD files from the import picker and /convert (#2608) (e881dc389)
- feat(cadmpeg): Add the cadmpeg plugin for native CAD import and export (#2588) (dd3b27f9d)
- feat(ui): Move every React Router consumer to 8.5.1 (RR8) (#2595) (adbb7170d)
- feat(ui): Build ui and www with the Vite Environment API and Netlify adapter 4 (RR5) (#2589) (498ab141a)
- feat(filesystem): Open the model viewer at first view by holding reads of paths a tree write owes (SP5-model) (#2412) (33ea80864)
- feat(desktop): sign an external agent in from Tau's own Terminal (#2567) (865ea23e3)
- feat(sandbox): Add the Windows shell sandbox behind its flag (Q15, L5) (#2405) (cf22c13af)
- feat(agent-host): Choose the billing layer per run from the deployment answer (#2566) (7d6365770)
- feat(image): Render captures with nanoraster 0.10's smooth AO falloff and clear the t-slot-rail parity gap (#2559) (37254e54b)
- feat(host): Report machine admission and preparation from tau serve and desktop (T19) (#2546) (a79706036)
- feat(revisions): Report each turn admission's phases and the Git and bridge work it waited on (#2499) (cb0563c58)
- feat(api): Publish the deployment answer at GET /v1/deployment (#2501) (5d828ddaf)

### Fixes

- fix(desktop): Postpone an offline update check quietly (W9 R6) (#2795) (3b426063d)
- fix(fs-bridge): Accept an unmeasured file in a tree listing (#2797) (b1432a86a)
- fix(scripts): Class queue runs by failed job in the queue-health report (DC-21) (#2794) (c8c516889)
- fix(runtime): Throw RenderAbortedError once a superseded operation's signal is aborted (#2775) (ac1e89483)
- fix(replicad): Close the gaps in cancelling a superseded build (#2763) (201ec16b7)
- fix(ui): Bound a retired revisions client's pending calls (#2749) (e31b88ff8)
- fix(ui): Replace the kernel worker and reload into the destination on code-load failures (#2740) (e52106e2c)
- fix(ui): Replace a module worker whose code failed to load with a new worker, within a bound (FP10) (#2721) (cddd58f32)
- fix(revisions): Keep a project with no revision unknown across a remote attach (I7) (#2675) (bf1f2c9e8)
- fix(desktop): Keep a dependency\x27s src when its entry runs from it, so the staged updater loads (#2666) (03a8bf424)
- fix(replicad): Pick mesh memo candidates by usability; harden build report admission and timing (P8c) (#2640) (14f0d88d7)
- fix(runtime): Enforce the plugin surface in each plugin instead of from runtime (#2622) (1e57d8af5)
- fix(root): Make Nx and package scripts start on Windows (#2600) (60fc2929c)
- fix(filesystem): Close a workspace service only once its index snapshot writes end (#2534) (71beba6e8)
- fix(api-database): Upgrade postgres.js to 4.1.1 and bound recovery batches (#2568) (e57a17854)
- fix(picovoxel,telemetry): Count the PicoVoxel tape limit and retire the export-triangle limit ids (#2543) (5ba0b9f56)
- fix(runtime): Keep built geometry reusable across closes and slider frames (#2503) (7abb090f5)
- fix(agent-host): forward the launcher's monotonic clock to its hosts (#2552) (bd7e9a304)
- fix(agent-host): Name the run in every model call's attempt id, funded or not (#2493) (d3e80afc4)
- fix(agent-host): Never reopen a chat writer after the host's close drops its logs (#2541) (8ec1e41f4)
- fix(host): Record the lost-session notice so a Claude chat can continue (#2538) (754e79951)
- fix(viewer): Replace GTAO's hard thickness slab with a smooth falloff (AO profile H2) (#2481) (630cf6239)
- fix(ui): Start the file service Home first with deadlines, classes and reports (#2422) (2059276e5)
- fix(filesystem): Retry a Windows atomic-write rename, re-admitting each attempt (#2521) (32b6af523)
- fix(filesystem): Keep the node channel when the host fails to describe its disk (#2495) (eaeb6d5c5)
- fix(filesystem): Admit a Windows watch once its native watcher is listening (#2477) (abce9b711)
- fix(occt-core): Stop a superseded run without source-mapping its abort (#2525) (6619a37e1)
- fix(agent-host): Release chat writers when part of a launcher close fails (#2461) (76973369b)
- fix(ui): Delete a trashed project permanently and show only trashed projects in Trash (#2453) (4d992018f)
- fix(api): Accept an invitation with its token in the body, not the path (#2496) (776a277ab)
- fix(desktop): Main boot hardening and local diagnostics (WP5) (#2414) (cc757cd9c)

### Performance

- perf(ui,revisions): Bring a cold open's info/refs to the click (SP6-preconnect-2) (#2653) (bb1156cff)
- perf(revisions): Cut a cold open's local pack import (SP6-import) (#2634) (a8a82df73)
- perf(runtime): Key bundled builds on the bundle output so comment edits hit (G1, N10) (#2621) (639cae84d)
- perf(replicad): Keep glTF pack facts with the mesh memo and trust kernel meshes (N5, N6) (#2617) (88e3657aa)
- perf(revisions): Land a cold open's entry before reading the whole tree (SP6-apply) (#2601) (5d5cf1eeb)
- perf(ui): Open the viewer on the loaded manifest and time first_view from the page (SP6-boot) (#2599) (f8a384b08)
- perf(revisions): Read a cold open's pack ahead in one wave (SP6-waves) (#2597) (89407ec1b)
- perf(formal): Deal agent-host's 75 mutants over three queue jobs by measured seconds (#2573) (46a458667)
- perf(formal): Run mutants side by side within the runner's cores (#2564) (d09ada380)
- perf(agent-host): Write the fresh-seed differential corpora in four parts at once (#2561) (33fed344a)
- perf(formal): Shard and cache agent-host's formal:nightly:check in the queue (#2560) (fff7f28b4)

### Other changes

- refactor(ui): Add project-library for the shared project surfaces (layering W5) (#2742) (aee4ea131)
- refactor(ui): Add chat-surfaces for the shared chat surfaces (layering W4) (#2739) (bab8af1ba)
- refactor(ui-core): Move the agent-host adapters into a new agent-host-ui library (layering W3) (#2737) (47ba752f8)
- build(root): Enforce UI app library layers with ui tags, an allowlist and a shrink-only debt test (#2728) (04aaa076e)
- ci(root): Shard lint, typecheck, build, pkgcheck and revisions:test by seconds (#2581) (be5095325)
- refactor(ui): Move the revision hooks into revisions-ui behind injected services (UI wave D) (#2594) (efe8cb53a)
- ci(scripts): Require an edge or input for every cross-root read (#2579) (aebf2d7cf)
- refactor(telemetry): Share the per-origin answer cache (#2502) (9906bb84d)
- test(runtime): Add the T04, T07 and T23 observability acceptance tests (#2545) (b2fdaa9b4)
- chore(filesystem): Raise the size limit for the Windows readiness fixes (#2486) (85729a8d5)
- test(filesystem): Prove a swapped listing never lands foreign bytes (#2009) (#2445) (6c8deb84e)

## 0.14.0 (2026-11-17)

### Features

- feat(filesystem): Settle each project root on its own with a status (WP1) (#2384) (cdc8f73c2)
- feat(types): Catalogue the native CAD formats cadmpeg reads (#2376) (42d170e28)
- feat(heif): Add @taucad/heif so HEIC photos convert to JPEG in the composer, desktop and CLI (#2337) (b388a4315)
- feat(api-llm-gateway): Add Gemini 4 Hydrogen and retire Gemini 3 (#2329) (297731779)
- feat(ui): Convert composer images in a runtime worker and refuse by format (#2336) (66bd84d6e)
- feat(host): Convert ACP agent images the chat cannot store as sent (#2335) (0b98b03c9)
- feat(ui): Replay editor text a reload left unsaved, and keep a refused close cut owed (A7e) (#2317) (35858af88)
- feat(agent-host): Decide what every host stores with one attachment storage policy (#2319) (52b874e3d)
- feat(image)!: Add raster transcoder and rename transcoder ids to render, svg, raster (#2316) (ac237eec9)
- feat(ui): Guard the critical path before changing it (progressive loading PL0) (#2306) (2f827b7fd)
- feat(agent-observability): Label tool facts and report resumed runs (LW17, LU14) (#2205) (afdc792de)

### Fixes

- fix(agent-host): Write chat logs and attachments on Windows without a directory fsync (#2420) (4e83b1db7)
- fix(agent-tools): Report a refused main entry in model results (#2368) (8a9228f32)
- fix(api-git-core): Keep one lease host's boot sweep off another's leases (#2362) (3be870333)
- fix(revisions): Flush a large-object fill by its own paths (SP4-fill) (#2357) (92041b491)
- fix(ui): Show arriving files in a tree listed before its apply (SP4-tree) (#2355) (2cc515c6d)
- fix(ui): Render the model once its own files are here, not every large object (#2263) (d08c7460e)
- fix(revisions): Retry LFS downloads on the held action and verify a fill flush by its written paths (#2326) (44a6024cb)
- fix(ui): Keep an approval's opening in its stream and let a paused run be stopped (#2327) (6ef27a031)
- fix(api-billing): Admit Together model ids and refuse bad admission fields as 400 (#2311) (947cdfd45)
- fix(agent-host): Label chat attachments from their bytes on every host (#2310) (0bd33827a)
- fix(host): Refresh Grok's model list from its \_x.ai/models/update push (#2277) (541ff9fb5)
- fix(api): Keep runtime counts across restarts and stop the crash-loop alert counting deploys (#2273) (9050cdda1)
- fix(revisions): Answer a warm reopen from a comparison record instead of re-reading the checkout (#2270) (067bb7a80)

### Performance

- perf(revisions): Pipeline a cold open's blobs and read whole trees in parallel (SP5) (#2386) (c771da099)
- perf(ui): Open a file pane on its own landing during a cloud open (SP4-panes) (#2365) (6ddf74179)
- perf(ui): Open chats, Agents and a new chat before the whole download (SP2h) (#2354) (d1c44b336)
- perf(filesystem): Net the change-event flood of a replacement and scope overflow resets (SP2g) (#2352) (23d2ecd9d)
- perf(ui): Open the file tree and editor before the whole download (SP2f) (#2343) (9edf272da)
- perf(ui): Cut the AI SDK and Home's three.js from the runtime entry (PL1) (#2332) (1f2bce237)

### Other changes

- test(api-git-core): Push the last released UI's commits through the pre-receive hook (#2434) (df3a4ba97)
- refactor(api): Remove the old kernel instruments and the runtime dual-write (#2427) (687c7ea0b)
- test(api): Grade L2 entries from compact results and add a library-first task (#2371) (b0a671b44)
- refactor(runtime)!: Derive transcoded route fidelity from edge formats (#2301) (8447753cd)
- ci(root): Run nightly-green e2e suites in the merge queue when affected (#2299) (084b1ad9c)

## 0.13.0 (2026-11-15)

### Features

- feat(telemetry): Retire the legacy observability middleware and put every producer under the one consent rule (PR-7) (#2259) (8ba8f3552)
- feat(api-email): Receive signed Resend delivery events (#2255) (665aeef9f)
- feat(ui): Trim Settings → Viewer and size every settings control alike (#1983) (21c5bd82e)
- feat(api-llm-gateway): Recommend Gemini 4 Carbon so it shows in the picker (#2231) (143c097f1)
- feat(agent-observability): Let a tool fact carry its run's host, kernel and model labels (LW17) (#2199) (9e7a63ede)

### Fixes

- fix(host): Make every ACP agent work from desktop-app and CLI installs (#2262) (7caef4598)
- fix(api-git-core): Move pre-receive's version-object loop out of a command substitution (#2260) (2b896847d)
- fix(api-git-core): Keep pre-receive's Node checks out of command substitutions for macOS sh (#2249) (a360ce848)
- fix(revisions): Keep a rename when only another ref of the atomic push moved (#2188) (d91fe9505)
- fix(revisions): Keep every address out of identity records (I3) (#2194) (a4e060aeb)
- fix(cli): Back up `tau version` tags and send origin from disk hosts (#2191) (02b06cae3)
- fix(api-agent-observability): Count a trace unit for a root that reconciliation finds (#2189) (5bcd6d4a8)
- fix(api): Report a shared readiness dependency only when two probes in a row find it down (#2186) (63ab660ed)
- fix(api-git-core): Refuse a push that moves a backed-up version to another entry (#2151) (ae7272fa3)

### Performance

- perf(revisions): Read cold-open pack ranges past the HTTP cache (#2261) (cfeb76969)
- perf(ui): Load the RPC handler stack and semver on demand (LB4d) (#2237) (3d4520907)

### Other changes

- refactor(desktop-services-host): extract the desktop utility hosts into an app library (DS-2) (#2005) (ade95913f)

## 0.12.0 (2026-11-14)

### Features

- feat(api): Record runtime telemetry in production (Runtime Observability PR-9) (#2090) (5667d397a)
- feat(api): Enable the session cookie cache on prod-us at 60 s (WP6) (#2083) (5cb07ba32)
- feat(revisions): keep the person's staging and wait out their Git operations (TG4, TG7b) (#2058) (fe7b4dfa8)
- feat(api-git-core): back up commits you make with git (TG3) (#2053) (9b2f1aa2a)
- feat(api): Enable the session cookie cache on staging at 60 s (WP6) (#2051) (ed12973b0)
- feat(api-auth): Strip the session snapshot at the request boundary and gate the cookie cache (#2043) (d87455e33)
- feat(api-auth): Resolve sessions once per request through a single-flight resolver (#2027) (5617b2054)
- feat(ui): Offer Undo on the Merged and Closed toasts (#2025) (56d89e740)
- feat(api-llm-gateway): Add Gemini 4 Carbon to the model catalog (#1981) (cc9a966bf)

### Fixes

- fix(revisions): pin the engine's common dir, refuse planted commondir, warn on rebase exec (LP4, LP7) (#2148) (1abaf069d)
- fix(revisions): Refuse a merge built on history an undo took back (#2111) (82fc8f4b5)
- fix(revisions): Back up past a v<n> tag that is not a version (#2107) (2c5a458e0)
- fix(agent-observability): Let a host claim the protection the API reads for the account (#2052) (475b2f403)
- fix(agent-tools): Keep test statuses and source revisions in a reduced test_model result (#2017) (7fe168ed2)
- fix(agent-observability): Do not let a todo update after the last check hide task success (#2023) (89fa095c4)
- fix(api): Remove only conflict lines through the audited ref verb (#2021) (d83a5354e)
- fix(api-agent-observability): Ask again at admission when the early purpose lookup refused (#2006) (b8dc4cfe0)

### Other changes

- ci(formal): Run each TLA+ family in a parallel target of its own (#2092) (2cdaf1520)
- chore(api): Restore the staging files service after the STO-26 drill (#2044) (b03d4898c)
- chore(api): Roll staging LFS downloads back to presigned URLs for the STO-26 drill (#2026) (00b36e44c)

## 0.11.0 (2026-11-13)

### Features

- feat(api): Point prod LFS downloads at the files service on files.tau.new (#1979) (f6686dfa3)
- feat(api): Log each ref's answer in a push's report-status (#1955) (89bf969c5)
- feat(chat): PR 9 of the onboarding plan, the person block and its switch (#1938) (a5a509d44)
- feat(revisions): Name version tags by number (T1) (#1923) (668f9cf16)
- feat(ui): PR 7b of the onboarding plan, setup's live preview and its end-to-end specs (#1926) (ef40512ea)
- feat(ui): Draw a lane per branch in History (D2) (#1921) (f42cb91a2)
- feat(ui): PR 4b of the onboarding plan, the agent and the plugin page set view fields as commands (#1916) (c649e2c76)
- feat(ui): PR 4 of the onboarding plan, view settings inherit from you, then the view (#1911) (5278d2439)
- feat(revisions): Carry each branch's remote head for the boundary (D4) (#1920) (b2a57c813)
- feat(revisions): Title an agent turn's History entry by the person's request (Q9) (#1914) (3ee36b240)
- feat(telemetry): Report how automatic kernel selection resolves, and rank selector search (AKS-10, AKS-9) (#1905) (0f26bbd21)
- feat(ui): Create entry-less projects from Home Auto and adopt the first model (AKS-6) (#1890) (0bd287354)
- feat(ui)!: Call a save a history entry and a named point a version (C1, C8) (#1878) (13ae1b6fa)
- feat(api-email): Alert when Resend refuses an email, and list the sender variables (#1887) (88ca8bccc)
- feat(revisions)!: Restore and switch at once and offer Undo (C7) (#1864) (54fcb140f)
- feat(api-git-mirror): Inventory stored LFS checksums for STO-17 (#1856) (ed43e11dc)
- feat(agent-host): Land compaction at a fifth of the context window (#1780) (59b0d4c5c)
- feat(agent-host): Carry effort in the transcript, bind replay per model (#1803) (8f3d37c53)
- feat(api-git-mirror): Give legacy LFS relocation a maintenance command (#1855) (b51629692)
- feat(revisions)!: Type a history row's who and name its capture (B2) (#1833) (88796b065)

### Fixes

- fix(runtime): Render a watched document's edit that a request revalidated first (#1962) (1ea013741)
- fix(revisions): Never push over a branch that lacks the remote's head (#1954) (32f5b8a9e)
- fix(chat): Read an empty question record as no record (#1932) (dbb4a543a)
- fix(agent-host): Bind transcript effort markers into the prefix stamp (#1893) (eb50e4f46)
- fix(formal): Make the formal nightly green: simulate every graph, split agent-host's nightly (#1871) (934db8cba)
- fix(api): Retry the maintenance standby database check briefly (#1886) (df392eb14)
- fix(desktop): Retry failed update checks and restart from one request (#1847) (9e770caf4)
- fix(revisions): retry thrown fill checks and keep Try again from filling twice (#1860) (286ad1069)
- fix(api): give the image build the files CI hashes, so Nx hits the remote cache (#1867) (d4cafb68e)
- fix(api): Run the storage readiness heads together under one deadline (#1854) (f3760deaf)
- fix(api): Fit Postgres pools to the session pooler and count them (#1863) (507c65bcc)

### Other changes

- ci(nx): Give the React event-layer counter only to the projects that run it (#1971) (6b8f4ab3c)
- refactor(formal): Rename the formal Nx target to formal:tla (#1968) (27a0c168f)
- test(api): resume kernel-routing live runs and report spend (#1976) (d177dc911)
- refactor(viewer)!: Move the last graphics effects into actors and catch defects at each root (G12, part 2) (#1961) (57d2a258b)
- refactor(formal): Infer the formal and formal:lean targets from specs (#1891) (19c0fb264)
- refactor(desktop-terminal): Extract the Terminal concern into a library (#1885) (be5efe706)
- refactor(shell-service): Extract the host shell service into libs/shell-service (#1876) (769f5bd62)
- ci(docker): keep Buildx builders and build the API image on CI's Node (#1846) (1e2022f50)

## 0.10.0 (2026-11-12)

### Features

- feat(revisions): Name imported commits by their git author and register linked projects as GitHub (B3, B4c) (#1827) (43ecc4fbd)
- feat(chat): Route the kernel in turn from the chat's kernel preference (AKS M4) (#1825) (394893654)
- feat(revisions): Number versions once per project, allocated by Tau Cloud (B6) (#1816) (2252cbe73)
- feat(revisions)!: Require a typed identity and write trailer version 2 (B1) (#1818) (84e6d2c51)
- feat(api-agent-observability): Carry ledger cost on each generation and drop tau.financial rows (LW4) (#1811) (618ca6da0)
- feat(api-agent-observability): Write ratings, run termination and task success as Langfuse scores (LW7) (#1809) (e286e92ea)
- feat(agent-observability): Name tools and send run root and tool content from every host (LW5, LW6) (#1808) (b9b45beda)
- feat(revisions): Start every project with V1 · Start (#1766) (1c9fd4ee3)

### Fixes

- fix(api-database): Close the Supabase Data API and require signed bearer tokens (#1829) (1cfbd0870)
- fix(revisions): Write nothing tracked at open and fold Tau's setup entries (#1756) (cf6478ef2)
- fix(billing): Accept plan_expiry journal kind on the balance wire (#1820) (18401b34f)

### Other changes

- test(api): Add the kernel routing L2 runner on a real tau mcp process (AKS-3b) (#1828) (63284ed05)
- Langfuse LW17: host labels from browser, desktop and daemon, and per-run release and tags (#1819) (d516ab2d9)
- refactor(agent-host): Delete two model-call middlewares nothing calls (#1753) (b8a5e12a5)
- test(api): Add the kernel routing spike runner and live suite (AKS-S1) (#1783) (c3ed122d8)
- Content evidence: cap parts in UTF-8 bytes, label interrupted output truncated (#1817) (2f39ceeac)
- test(ui): Add the UI-wide React event-layer lint ceiling (#1710) (b4602c669)

## 0.9.0 (2026-11-11)

### Features

- feat(api-agent-observability): Count Langfuse units and alert at 70% of Hobby's allowance (LW24) (#1806) (f56bc5601)
- feat(ui): Redesign billing screens, copy and shared components (#1786) (91ffe6243)
- feat(api-llm-gateway): Carry host, build, kernel and model labels into the provider fact (Langfuse LW17) (#1798) (a5440ce14)
- feat(revisions): Read and write a turn's base cut as the person's (#1767) (dbabc0025)
- feat(api): Refuse pushed revisions that do not name the pusher (#1788) (665276e5f)
- feat(api-agent-observability): Langfuse v5 mapping, one trace and root per run, and trust Langfuse's delete (LW1, LW2) (#1800) (87c6fc46e)
- feat(api-email): Send each kind of email from its purpose's sender (#1797) (897a2c3b4)
- feat(camera): Give the camera actor input states, provenance and atomic events (G3) (#1761) (5b14f8f52)
- feat(agent-host): Keep the request prefix across a chat's settings (#1782) (560c9ffc9)

### Fixes

- fix(api-git-mirror): Cap blob collection and retire the unattended R2 writers (#1802) (0137fe33a)
- fix(api-billing): Require the output field Together requests carry (#1763) (bcf3929e0)
- fix(api-billing): Name the expected output field and record refusals before admission (#1792) (2584fb51f)
- fix(agent-tools): Run the GeoSpec harness test on a valid BRep in the test shards (#1779) (aa1fb2edf)
- fix(filesystem): Serialize native watcher subscribe and unsubscribe (#1776) (008728315)
- fix(revisions): give every checkout its fill word, so a new project's viewer leaves "Downloading model files" (#1742) (d8581a532)

### Other changes

- ci(root): Select native hosts and viewer parity in the CI plan, merge queue only (#1773) (0dbd19d92)
- chore(root): Apply the brand policy to names, one-liners and avatars (#1760) (ca9355b24)
- refactor(revisions): Make revision identity changes events on the open client (#1707) (20abec4ff)
- ci(api): Select the Docker smoke test by the API image's own Nx target (#1768) (fc735509b)
- refactor(ui): Cut the ui-core app library from the app's lib, utils and constants (UI wave E, first slice) (#1686) (ead76cc3d)

## 0.8.0 (2026-11-10)

### Features

- feat(api-llm-gateway): Admit an effort level carried in the transcript (#1747) (550a6fa80)
- feat(telemetry): Count each prompt-prefix break with what it cost in cache (#1741) (4ad7fd01e)
- feat(api): Turn on Free-tier cloud sync and remove its flag (#1744) (182df355d)
- feat(api): Allow funded model steps 10 minutes in production (#1740) (10bcfb96c)
- feat(agent-host): Replay native reasoning only under the prefix that minted it (#1737) (51d463248)
- feat(camera): Add the CameraAuthority TLA+ spec and its formal target (#1709) (57c5e68ca)
- feat(api-llm-gateway): Admit Anthropic's thinking binding controls (#1735) (68df918fa)
- feat(api-llm-gateway): Refuse a rejected reasoning replay with its own code (#1721) (ae04dcbb0)
- feat(agent-host): Stamp each reply with its request prefix and count typed breaks (#1716) (85bad0f83)
- feat(ui): Load PicoGK by digest from each environment's dependency mirror (#1676) (8f31a0772)
- feat(api): Report R2 usage per bucket role and add the R2 buckets dashboard (#1689) (1f0ce143a)

### Fixes

- fix(revisions): stop a model download ending in "Couldn't download model files" (#1724) (a41bcb503)
- fix(agent-host): Store the reply as the provider wrote it and normalize math at render (#1736) (4b53bf3f3)
- fix(api): cut and settle at once when Fly repeats the stop signal (#1734) (984772f97)
- fix(tscircuit): Give the 3D board a matte solder mask (#1712) (dc97df044)
- fix(api-email): Fix email rendering across clients and the sign-up verification flow (#1701) (8f9053c81)
- fix(api): Accept Cloudflare's null GraphQL errors in the R2 analytics pass (#1700) (a2045069e)

### Other changes

- test(native-process-core): Qualify the macOS Terminal own-pty rule in shell conformance (#1690) (645be1a1e)
- ci(nx): Take the workflow files out of sharedGlobals and hash the environment tests read (#1715) (7e04defbb)
- ci(desktop): Cut a staging candidate when desktop or its renderer is affected (#1671) (3d776f30f)
- test(camera): Add the camera machine totality baseline (#1705) (4060083f6)
- refactor(api-llm-gateway): Run self-host helpers on the provider wires and remove LangChain (#1606) (6259bfe1a)
- chore(picogk): Pin the PicoGK browser host to manifest 313d375b1617 (#1698) (9c56d753e)
- refactor(api): Extract api-projects, api-agent-observability and api-chat, and run the API lane on affected projects (#1685) (564371eb3)

## 0.7.0 (2026-11-09)

### Features

- feat(agent-host): Send each model step's turn step and gap as gateway headers (#1675) (cd28b4d93)

### Fixes

- fix(api-llm-gateway): Disable the Morph DeepSeek V4.1 Flash model for now (#1687) (6d7bd925b)

### Other changes

- refactor(ui): Cut the chat-ui app library from the chat domain (UI wave B) (#1678) (9ff51774b)
- refactor(api): Extract api-git-core and api-git-mirror libraries (#1682) (9c9f1c241)
- refactor(runtime): Rename runtime payloads to dependency files (#1673) (007c14ee7)

## 0.6.0 (2026-11-09)

### Features

- feat(agent-host): Ask Anthropic for a one-hour prompt cache and key OpenAI and xAI caches by chat (#1643) (bbcde6478)
- feat(nx): Add the shell tag, pin the shell import surface, and adopt the package rule (#1644) (a973dfa77)
- feat(api): Drop the retired supplier budget holds and cost evidence (0067) (#1621) (15d30731a)
- feat(billing): price Anthropic one-hour cache writes and admit prompt cache keys (#1597) (5213a7c2d)
- feat(telemetry): Report agent-loop safeguards and compactions from the Pi host (R9) (#1623) (1ab6c548e)
- feat(agent-tools): Restore web search and web browsing on the Pi agent host (#1605) (79bbd572f)
- feat(api): refresh Morph catalog to the models Morph serves today (#1631) (9fa28f697)

### Fixes

- fix(agent-host, ui): Restore the LangChain plane's interrupt reminder, recent skills, read dedup, result offloading and outage resume (R2–R6) (#1634) (723bf4c3f)
- fix(agent-host): unblock Together turns; refresh Together catalog to the cheapest provider per model (#1640) (d143e0d21)
- fix(agent-host): Keep the prompt prefix identical across turns and steps (#1629) (5fbe770fb)

### Performance

- perf(ui): Verify an installed project route without catalog discovery (#1625) (cea01b6f4)

### Other changes

- ci(cli-e2e): Run the CLI end-to-end suites in their own gated lane (#1670) (1f8e6d7e2)
- test(telemetry): Stop Grafana and OTel bootstrap edits from selecting telemetry and the native rows (#1662) (569643b0a)
- refactor(host): Move the X1C qualifier from bambu to host:qualify-x1c (#1651) (8d6c13f46)
- ci(nx): Harden the remote cache relay, write from main and the merge queue, upload behind Nx (#1645) (302ddc9ff)
- test(telemetry): Stop kernel-plugin changes from selecting telemetry, host and agent-tools (#1639) (6c5f87c2e)

## 0.5.0 (2026-11-09)

### Features

- feat(api): record free accounts by default until they opt out (#1543) (9dba60326)
- feat(api-billing): Add read-only list-cases lifecycle operation (#1611) (57c14cf56)
- feat(api-billing): Label open cases by attribution and add age gauge (#1607) (195e6fa92)
- feat(filesystem, desktop): Import a desktop folder or opened file by copying it host-side (W7.4) (#1584) (2305062c9)
- feat(api): Measure gateway upload, admission and first-step prompt-cache hits (#1578) (5321d3e8a)
- feat(filesystem, ui, api): Confirm editor saves before close and stream exports and publications (W12) (#1581) (be2ffdbcc)
- feat(revisions): Honour the checkout's own Git ignore rules on both legs (#1572) (a01585196)

### Fixes

- fix(api-billing): Refuse new collection only for an account a spend-blocking case names (#1614) (805d4d7f6)
- fix(ui): Light the Terminal's text on macOS and turn on ls colours (#1592) (a25024279)
- fix(api): Boot without a tariff and pause only billing (#1593) (bec7e7673)
- fix: report a failed Linux sandbox setup as not started, give shell cleanup a realistic deadline, and stop the location chip loop from #1558 (#1586) (595c1737d)
- fix(revisions): Give the compute worker realm its own Buffer global (#1505) (5476c70ba)
- fix(api): Idle the billing workers while Tau Cloud is off instead of exiting (#1548) (2a8303d86)

### Performance

- perf(api-llm-gateway): Sign Vertex bearer tokens locally instead of exchanging them (#1599) (2e4140a92)
- perf(api-llm-gateway): Reuse the Vertex access token across requests (#1590) (9ea11f5e2)

### Other changes

- docs(www): simplify legal documents and describe agent recording (#1457) (d2d039df7)
- ci(nx): Read and write the self-hosted Nx remote cache (#1603) (e59e3bd22)
- refactor(api): Split the API into ten module libraries and run only affected package tests (#1576) (735d178dc)
- ci(root): Run the standalone oracles only when they are affected, plus nightly (#1549) (6fc04b8d6)
- refactor(chat): share the model catalog wire schema so the UI stops importing the API (#1568) (cb1b424f4)
- test(api): pin the HTTP route table and schema-migration parity before the library split (#1565) (d5387548a)

## 0.4.0 (2026-11-08)

### Features

- feat(filesystem, revisions): Land desktop large objects by cloning them from the repository's store (W11.3) (#1564) (8a2e24c9a)
- feat(billing): Expire plan credits when Pro ends (#1536) (bf5b12040)
- feat(revisions): One .gitattributes-derived large-object rule on both legs, and native large-object read/store (W11.2) (#1561) (a98ac1f16)
- feat(filesystem, revisions, ui): Stage a linked GitHub import in the worker and build its first revision from recorded blob ids (W7.3) (#1545) (4ad3a41e0)
- feat(billing): Update billing terms and pass provider prices through (#1535) (3a1a77218)
- feat(filesystem, ui, api): Import a GitHub archive through the worker's staging, measured once from its read-back (W7.2) (#1524) (c7cc6bdef)
- feat(agent-tools, lsp-fs): Search and probe the Project Index instead of walking (W9) (#1523) (b38008c62)
- feat(filesystem): Desktop parity with batched Node writes, an incremental native mint and lazy large objects (W11) (#1522) (56e03caeb)
- feat(filesystem): Stream a disk import through staging on the compute worker (W7.1) (#1521) (f61685bf3)
- feat(revisions): Capture from index changes, stream LFS downloads and pace mints (W6.4) (#1517) (9aa5546fc)
- feat(ui): Staging browser tracing and Chromium crash/CSP reports (SB17, SB6) (#1516) (ddc45b47a)

### Fixes

- fix(api): Write the runtime.operation event without the request's fields (#1539) (020b9d3d5)
- fix(picogk): Keep the PicoGK browser runtime at one address across deploys (#1567) (d280df612)
- fix(billing): Treat a portal return as a billing update and close the checkout return defects (#1551) (62afa4b9a)
- fix(manifold): Label normals on a setMaterial part that several glTF nodes share (#1534) (067e7cdfd)
- fix: Close the kernel batching and budget audit findings (#1528) (bf8542254)
- fix(api): keep a deleted project's agent traces until retention expires them (#1526) (5ec390f16)

### Other changes

- test(api): Run the live questions and task-list evals on any model; record Opus 5.5 (W7) (#1571) (c74172bff)
- refactor(billing): Drop the retired refund intent table (#1566) (8f7a85dd2)
- refactor(billing): Remove the operator refund commands (#1540) (0ce00c2e3)
- test(api): Measure the asking-questions and task-tracking evals live (W7) (#1537) (c28d18805)

## 0.3.0 (2026-11-07)

### Features

- feat(revisions): Open a project viewer-first by readiness stage, and write every path by oid diff (W4) (#1507) (3bb734746)
- feat(openrscad): consume per-solid manifold meshes and keep module selection (#1500) (779b7d1e0)
- feat(fs-bridge): Wire v3, bridge protocol 9 with long calls, events and index queries (W10) (#1501) (011e2237b)
- feat(agent-tools): Consume geospec 0.5.2-next.412 and report accuracy refusals (#1504) (2d170cd42)
- feat(runtime): Retire tessellation downgrades and the preview triangle budget (#1498) (96fe856c0)
- feat(api): Langfuse run root span, timed children, real release labels and failure class (W5) (#1495) (36ee7d7fc)
- feat(agent-host): Bound the wait on a pending model attempt by the gateway's settlesBy (#1494) (b3e34a134)
- feat(filesystem): Change sets, watch plane and the virtualised tree (W8) (#1466) (dd575de6a)
- feat(build123d): Mesh Build123d and SMLibPy once, with no triangle budget (#1469) (774eb73b7)
- feat(cli)!: Remove the Rhino kernel and the @taucad/rhino package (#1472) (f131f5d99)
- feat(api): Allow a 600 s funded model step deadline and set it on staging (#1480) (8f69af8ce)
- feat(jscad): Mesh JSCAD, Manifold and OpenSCAD once, with no triangle budget (#1470) (41b741841)
- feat(middleware): Detect fallback edges at any triangle count (#1468) (a7a04baa4)
- feat(opencascade): Tessellate OpenCascade, Replicad and SMLib once, with no triangle budget (#1467) (cd7139d22)
- feat(desktop): offer to move Tau to Applications and say so when it cannot update in place (#1458) (813824334)
- feat(revisions): Compute worker, pack Range serving and the catalogue cold open (W5) (#1449) (7eb3193c2)
- feat(ui): Render captures with the light scheme's black edges (#1452) (396626a1e)

### Fixes

- fix(revisions): Read a moved ref from the server's compare-and-set, never from a held lock (W6.2) (#1511) (ce1488c0a)
- fix(telemetry): Fix two T12 re-run defects (machine entries from tau mcp, CLI export transcoder) (#1464) (fbffcbb41)
- fix(native-process-core): Start the sandbox again when its Linux bridge is slow (#1497) (624306ee9)
- fix(api): Boot without Better Auth CLI noise; report real worker errors (#1492) (106c7bde0)
- fix(api): settle a failed evidence delivery attempt on its own row (#1478) (2347b1b07)
- fix(api): Ignore a repeated SIGTERM or SIGINT during the graceful drain (W1) (#1471) (0912a9fc8)
- fix(tscircuit): Give every part a 3D body, show enum view options, end the pin-number flicker, edge the board by toggle (#1450) (e24ddec85)
- fix(api): Confirm Langfuse erasure on the v2 observations read and alert on stuck rechecks (W0) (#1462) (5e5dd13ac)
- fix(smlib): Draw SMLib and SMLibPy edges through the face mesh's own boundary samples (#1453) (7eb81f118)

### Performance

- perf(revisions): Sync does only the work a change needs (W6.1) (#1510) (20a72e6b1)
- perf(filesystem): Answer a warm stat from the file handle a listing kept (W3.2) (#1509) (a6d3ae3cf)
- perf(smlib): Read edge ends, fallback edges and drawing curves once per body or edge (#1484) (876c9a763)
- perf(occt-core): Return gp value types without the exception proxy (#1487) (2fc9f118b)
- perf(manifold): Read each source manifold's mesh once when adding missing normals (#1485) (73efcef29)
- perf(zoo): Answer offline topology queries with one OCCT pass per shape (#1488) (6e6077890)
- perf(replicad): Walk each STEP interface product's faces once and free the wrappers (#1489) (288d79693)
- perf(tscircuit): Build copper and silkscreen strokes as one CrossSection per side (#1486) (8deb1977b)

### Other changes

- chore(host): Bump geospec to 0.6.0 (#1508) (330eff5eb)
- test(smlib): Pin wasm call counts per kernel and trace OpenCascade, Manifold and OpenRSCAD calls (#1473) (eb273e392)

## 0.2.0 (2026-11-05)

### Features

- feat(filesystem): Split metadata from content and keep a validated Project Index (W3) (#1443) (f55d4a097)
- feat(image): Draw card thumbnails from the viewer render profile's card edge weight (#1442) (1b9e943c3)
- feat(revisions): Keep .git off the pipeline with Tau's own pack reader and object store (W2) (#1441) (00410dfd3)
- feat(tscircuit): real KiCad parts, layer-built 3D boards and themed PCB and schematic views (#1422) (e48adb095)
- feat(image): Render captures from one viewer render profile on nanoraster 0.9 (#1414) (7cc511237)
- feat(filesystem): Make the changeset the only mutation, with one lock set, one event and one notice each (W1) (#1429) (22d06913f)

### Fixes

- fix(ui): Keep sign-in and app links on the host the page loaded from (#1454) (4dd3140d4)
- fix(desktop): run native kernel workers through Tau's own bwrap on Linux (#1408) (e57844129)
- fix(host): Judge S01 supervisor memory from its ready reply, not before it loads (#1437) (9e86696bb)

### Performance

- perf(skills): Serve system skills without background downloads and keep them out of executor views (#1446) (ed80de016)
- perf(geometry-core): Draw closed solids one-sided in every kernel (#1406) (cb9028a8c)

### Other changes

- docs(tscircuit): teach the skill real KiCad parts, layout, looks and visual checks (#1423) (3bd265d6a)

## 0.1.1 (2026-11-05)

### Fixes

- fix(api): Keep Redis reconnecting and alert before its memory fills (#1419) (7324347fe)

## 0.1.0 (2026-11-05)

First tracked release of this application.
