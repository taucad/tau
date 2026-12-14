import type { OmegaIssue } from '#omega.protocol.js';

/** Structured issues returned by the Omega worker for one request. @public */
export class OmegaWorkerError extends Error {
  public readonly issues: OmegaIssue[];

  public constructor(issues: readonly OmegaIssue[]) {
    super(issues.map(({ message }) => message).join('; '));
    this.issues = [...issues];
    this.name = 'OmegaWorkerError';
  }
}
