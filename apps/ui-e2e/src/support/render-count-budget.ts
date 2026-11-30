/**
 * The render-count gate's budget (UI state-to-render review U1; STO-25 E0, gate G7, which tightens and never loosens):
 * React commits and component renders from navigation start to a warm reopen's first view, the medians of `runs`
 * opens, as `project-open-render-count.spec.ts` measures them. Growth past a tolerance fails; landing under a budget by
 * more than its ratchet margin fails too, until it is lowered, so a gain is kept. Self-host tier, headless Chromium on
 * the reference Mac.
 *
 * - `warm` counts the whole page, a coarse guard: most of its renders are the shell's, so a regression inside the
 *   project moves it less than its spread. Its budget (commits 114, renders 5,082) is the UI review's U2 boundaries
 *   (E2a: registry status, revision frames shared and read by facet, the route state value, `useProjects` and the
 *   sidebar rows). Nine opens measured renders 4,970–5,358 (median 5,082) against 5,515–5,955 (median 5,797) on their
 *   base, 00a066f124; commits 111–118 (median 116) against 112–119 (114), so commits keep 114.
 * - `project` counts the focused project's subtree (`FocusedProjectView` and below) to the same mark, each count with a
 *   tolerance above its spread over nine opens at 79528cb9ae: commits 73–76 (4%), renders 3,024–3,319 (10%, two
 *   clusters of runs), mounts 1,290–1,292 (0.2%). The budget is their median; after U2, nine opens measured renders
 *   3,081–3,474 (median 3,157) against 3,065–3,463 (3,386) on 00a066f124, mounts 1,289–1,292 (1,290), and commits
 *   72–77 (75) against 71–77 (73), so commits keep 73. A remount of `Chat` on mount fails it
 *   (mounts 1,300 against a ceiling of 1,292). Three seeded regressions that do no extra work before the warm first
 *   view pass, with every count inside the real spread: an identity selector in `ChatViewerContent` on the project
 *   actor (median renders 3,024) or on its graphics actor (3,026), and one extra `ChatWithProvider` re-render (3,062).
 */
export const renderCountBudget = {
  runs: 9,
  tolerance: 0.1,
  ratchetMargin: 0.15,
  warm: { commits: 114, renders: 5082 },
  project: {
    commits: { budget: 73, tolerance: 0.1, ratchetMargin: 0.1 },
    renders: { budget: 3157, tolerance: 0.15, ratchetMargin: 0.15 },
    mounts: { budget: 1290, tolerance: 0.002, ratchetMargin: 0.005 },
  },
} as const;
