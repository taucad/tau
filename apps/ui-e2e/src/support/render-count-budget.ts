/**
 * The render-count gate's budget (UI state-to-render review U1; STO-25 E0, gate G7): React commits and component
 * renders from navigation start to a warm reopen's first view, the medians of `runs` opens, as
 * `project-open-render-count.spec.ts` measures them. Growth past `tolerance` fails; landing under a budget by more than
 * `ratchetMargin` fails too, until it is lowered, so a gain is kept. Recorded at e8cce62612 plus the E0 marks, self-host tier, headless Chromium on the reference Mac: commits 109–116, renders 5,445–5,805 over six opens; the budget is their median.
 */
export const renderCountBudget = {
  runs: 3,
  tolerance: 0.1,
  ratchetMargin: 0.15,
  warm: { commits: 115, renders: 5490 },
} as const;
