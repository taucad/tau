import type { AdmittedPartMark } from '@taucad/chat/schemas/tool-part-admission';

/**
 * A part marked as the gate marks the parts it admits, for a card's own unit test, which mounts the card directly with
 * a part it built. Only `admitToolPart` produces the mark in the app (TPI-2); a test that goes through the chat uses the
 * real gate.
 *
 * @param part - The part the test built.
 * @returns The same part, typed as admitted.
 */
export const admittedForTest = <Part extends Readonly<{ state: unknown }>>(part: Part): Part & AdmittedPartMark =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the mark is type-only; a card's unit test stands in for the gate.
  part as Part & AdmittedPartMark;
