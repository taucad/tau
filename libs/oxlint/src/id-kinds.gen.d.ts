/** One id kind, as `scripts/src/check-id-kinds.ts` indexes it. */
export type IdKind = {
  /** The module that declares it, workspace-relative. */
  readonly file: string;
  /** The root of the project that declares it. */
  readonly project: string;
  /** The specifier its package exports it under. */
  readonly import?: string;
  /** Its schema's name. */
  readonly schema?: string;
  /** The first sentence of its doc comment. */
  readonly summary?: string;
  /** The kinds a union holds. */
  readonly of?: readonly string[];
};

export const idKinds: Readonly<Record<string, IdKind>>;
