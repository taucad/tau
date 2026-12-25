import type { WorkbenchUtilityPanelId } from '#routes/w.$workspace.$project/project-workspace-context.panels.js';

const titles = {
  browser: 'Browser',
  parameters: 'Parameters',
  model: 'Model tree',
  print: 'Print',
  motion: 'Motion',
  revisions: 'History',
  agents: 'Agents',
  jobs: 'Jobs',
  export: 'Export',
  share: 'Share',
  details: 'Details',
  kernel: 'Telemetry',
  console: 'Console',
  terminal: 'Terminal',
} as const satisfies Record<WorkbenchUtilityPanelId, string>;

/** Display title for a built-in workbench pane; record IDs remain lowercase. */
export const paneTitle = (pane: WorkbenchUtilityPanelId): string => titles[pane];
