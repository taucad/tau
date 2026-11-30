/**
 * The render-count gate's budget (UI state-to-render review U1; STO-25 E0, gate G7, which tightens and never loosens):
 * React commits and component renders from navigation start to a warm reopen's first view, the medians of `runs`
 * opens, as `project-open-render-count.spec.ts` measures them. Growth past a tolerance fails; landing under a budget by
 * more than its ratchet margin fails too, until it is lowered, so a gain is kept. Self-host tier, headless Chromium on
 * the reference Mac.
 *
 * - `warm` counts the whole page, a coarse guard: most of its renders are the shell's, so a regression inside the
 *   project moves it less than its spread. Its budget (commits 114, renders 5,092) is the median of nine opens after
 *   the UI review's U2 boundaries (E2a: registry status, revision frames shared and read by facet, the route state
 *   value, `useProjects` and the sidebar rows), which measured commits 113–118 and renders 5,007–5,389 against
 *   115 and 5,531–5,952 (median 5,627) on its base, 522e767936.
 * - `project` counts the focused project's subtree (`FocusedProjectView` and below) to the same mark, each count with a
 *   tolerance above its spread over nine opens at 79528cb9ae: commits 73–76 (4%), renders 3,024–3,319 (10%, two
 *   clusters of runs), mounts 1,290–1,292 (0.2%). The budget is their median; renders moved to 3,167, the median
 *   of nine opens after U2 (3,083–3,464). A remount of `Chat` on mount fails it
 *   (mounts 1,300 against a ceiling of 1,294). Three seeded regressions that do no extra work before the warm first
 *   view pass, with every count inside the real spread: an identity selector in `ChatViewerContent` on the project
 *   actor (median renders 3,024) or on its graphics actor (3,026), and one extra `ChatWithProvider` re-render (3,062).
 */
export const renderCountBudget = {
  runs: 9,
  tolerance: 0.1,
  ratchetMargin: 0.15,
  warm: { commits: 114, renders: 5092 },
  project: {
    commits: { budget: 73, tolerance: 0.1, ratchetMargin: 0.1 },
    renders: { budget: 3167, tolerance: 0.15, ratchetMargin: 0.15 },
    mounts: { budget: 1292, tolerance: 0.002, ratchetMargin: 0.005 },
  },
} as const;
