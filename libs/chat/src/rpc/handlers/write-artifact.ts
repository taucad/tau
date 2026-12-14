import type { ToolCallId } from '@taucad/project-core/chat-history-id';
import type { RpcFileSystem } from '#rpc/rpc-dependencies.js';
import { isSafeRelativePath } from '@taucad/utils/path';

const artifactsDirectory = '.tau/artifacts';

/**
 * Slugify a source-file path so it can be embedded into an artifact filename
 * without colliding with directory separators or filesystem-reserved chars.
 * Path separators become `_`; any character outside `[a-zA-Z0-9._-]` becomes `_`.
 */
export function slugifyTargetFile(targetFile: string): string {
  return targetFile.replaceAll(/[/\\]/g, '_').replaceAll(/[^\w.-]/g, '_');
}

/**
 * The name a written export file takes. A one-file export is named by the call's `name` when it gives one
 * (`roof.3mf`), and otherwise after its source (`card-holder.stl` where a kernel wrote `model.stl`), so an STL and a
 * STEP of one part share a name and parts in one download stay apart. A set of several files keeps the producer's
 * names, because they refer to one another (an OBJ to its MTL).
 *
 * @param source - The export call's source.
 * @param source.targetFile - The project-relative source the export was made from.
 * @param source.name - The call's name for a one-file export, without its extension; one that already ends with the
 *   export's extension keeps it once.
 * @param producerNames - Every file name the producer wrote, in order.
 * @param producerName - The one file name to rename.
 * @returns The file name to write.
 * @public
 */
export function exportFileName(
  source: { readonly targetFile: string; readonly name?: string | undefined },
  producerNames: readonly string[],
  producerName: string,
): string {
  const { targetFile, name } = source;
  if (producerNames.length !== 1) {
    return producerName;
  }
  const extensionDot = producerName.indexOf('.');
  const extension = extensionDot === -1 ? '' : producerName.slice(extensionDot);
  if (name !== undefined) {
    return extension !== '' && name.toLowerCase().endsWith(extension.toLowerCase()) ? name : `${name}${extension}`;
  }
  const sourceName = targetFile.slice(targetFile.lastIndexOf('/') + 1);
  const sourceDot = sourceName.indexOf('.');
  const stem = sourceDot <= 0 ? sourceName : sourceName.slice(0, sourceDot);
  return `${stem}${extension}`;
}

/** JSON with every object's keys in order, so equal values give equal text. */
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );

/**
 * The variant of an export made with parameter overrides: 8 hex characters of an FNV-1a hash of the overrides in
 * canonical JSON. Two exports of one source with different overrides write to two places, so the card never takes
 * them for one part (chat file send naming blueprint, N5).
 *
 * @param parameters - The call's parameter overrides.
 * @returns The variant, or undefined for a call without overrides.
 * @public
 */
export function exportVariantOf(parameters: Readonly<Record<string, unknown>> | undefined): string | undefined {
  if (parameters === undefined || Object.keys(parameters).length === 0) {
    return undefined;
  }
  let hash = 0x81_1c_9d_c5;
  for (const unit of new TextEncoder().encode(canonicalJson(parameters))) {
    // oxlint-disable-next-line no-bitwise -- FNV-1a mixes each byte in with XOR and keeps 32 unsigned bits.
    hash = Math.imul(hash ^ unit, 0x01_00_01_93) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * The source key of an artifact path: the slugged source of the export that wrote it, with its variant when it was made
 * with parameter overrides. An export lands in `.tau/artifacts/<call>__<source, slugged>[~<variant>]-<format>/`, so two
 * exports of one source and one variant share a key, and exports of two sources or two variants never do. The card reads a file's place through this, not through a pattern of its own.
 *
 * @param artifactPath - A project-relative path.
 * @returns The key, or undefined for a path that is not an export's artifact.
 * @public
 */
export function artifactSourceKey(artifactPath: string): string | undefined {
  const segments = artifactPath.split('/');
  if (segments.length !== 4 || segments[0] !== '.tau' || segments[1] !== 'artifacts') {
    return undefined;
  }
  const directory = segments[2]!;
  const callEnd = directory.indexOf('__');
  if (callEnd <= 0) {
    return undefined;
  }
  const afterCall = directory.slice(callEnd + 2);
  /* The source slug keeps its extension (`models_card-holder.ts`), so the format starts at the first `-` after its
   * last dot, past a `~<variant>` of hex digits; a format such as `step-ap214` keeps its own hyphen. A source with no
   * extension splits at the last `-`. */
  const sourceDot = afterCall.lastIndexOf('.');
  const formatAt = sourceDot === -1 ? afterCall.lastIndexOf('-') : afterCall.indexOf('-', sourceDot);
  return formatAt <= 0 ? undefined : afterCall.slice(0, formatAt);
}

/**
 * Where a model's render lives beside an export's primary file: under the primary's own name, so `send_files` finds it
 * with one stat.
 *
 * @param artifactPath - The primary file's artifact path.
 * @returns The render's path.
 * @public
 */
export function modelRenderPath(artifactPath: string): string {
  return `${artifactPath}.render.webp`;
}

/** One file successfully retained by the record filesystem owner. @public */
export type WrittenArtifactFile = {
  readonly name: string;
  readonly artifactPath: string;
  readonly mimeType: string;
  readonly byteLength: number;
};

/**
 * Retain an ordered artifact set through the caller's record filesystem authority.
 * @param options - Trusted invocation identity and actual file bytes.
 * @param fileSystem - The record filesystem owned by this host.
 * @returns Written references, or undefined when the set could not be retained.
 * @public
 */
export async function writeArtifactSet(
  options: {
    readonly toolCallId: ToolCallId;
    readonly targetFile: string;
    readonly format: string;
    /** An export's variant, from {@link exportVariantOf}; the folder names it after the source. */
    readonly variant?: string;
    readonly files: ReadonlyArray<{
      readonly name: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array<ArrayBuffer>;
    }>;
  },
  fileSystem: RpcFileSystem,
): Promise<WrittenArtifactFile[] | undefined> {
  if (options.files.length === 0) {
    return undefined;
  }

  const names = new Set<string>();
  for (const file of options.files) {
    if (!isSafeRelativePath(file.name) || names.has(file.name)) {
      return undefined;
    }
    names.add(file.name);
  }

  // Provider tool call ids can hold characters paths refuse (OpenAI Responses ids join `call_…|fc_…`).
  // ponytail: ids differing only in those characters share a directory; add a digest of the raw id if that ever matters.
  const variant = options.variant === undefined ? '' : `~${options.variant}`;
  const directory = `${artifactsDirectory}/${slugifyTargetFile(options.toolCallId)}__${slugifyTargetFile(options.targetFile)}${variant}-${options.format}`;
  const written = options.files.map((file) => ({
    name: file.name,
    artifactPath: `${directory}/${file.name}`,
    mimeType: file.mimeType,
    byteLength: file.bytes.byteLength,
  }));

  try {
    for (const [index, file] of options.files.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- Artifact order and fail-fast behavior are part of the tool contract.
      await fileSystem.writeBinaryFile(written[index]!.artifactPath, file.bytes);
    }
    return written;
  } catch {
    return undefined;
  }
}
