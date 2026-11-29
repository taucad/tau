/**
 * The render-count gate's budget (UI state-to-render review U1; STO-25 E0, gate G7): React commits and component
 * renders from navigation start to a warm reopen's first view, the medians of `runs` opens, as
 * `project-open-render-count.spec.ts` measures them. Growth past `tolerance` fails; landing under a budget by more than
 * `ratchetMargin` fails too, until it is lowered, so a gain is kept. Self-host tier, headless Chromium on the reference Mac. The budget (commits 115, renders 5,490) is the median of six opens at e8cce62612 plus the E0 marks; at 535e7a5ba1 three opens measured commits 114–116 and renders 5,408–5,434 (median 115 and 5,417).
 */
export const renderCountBudget = {
  runs: 3,
  tolerance: 0.1,
  ratchetMargin: 0.15,
  warm: { commits: 115, renders: 5490 },
} as const;
