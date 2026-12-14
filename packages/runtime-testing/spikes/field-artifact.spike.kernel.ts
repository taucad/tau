/**
 * SPIKE S-01 (docs/research/wgsl-kernel-gpu-render-output-blueprint.md, section 10). Disposable evidence, not production.
 *
 * A stub kernel written on the public author surface that offers one view, `field`, under the proposed field MIME
 * and returns contract v0's `envelope.json` as string content. With every parameter at its default the content is
 * the fixture's text, byte for byte. When `width` differs, only `uniforms.values.width` and `uniforms.hash` change,
 * which is what a real field kernel does for a live (uniform-backed) parameter.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineKernel } from '@taucad/runtime/kernel';

/** The media type proposed by contract v0, section 1. */
export const fieldMimeType = 'model/vnd.taucad.field+json';

/** Contract v0 `envelope.json`, byte-equal to `/mnt/project-files/wgsl-kernel/contract-v0/envelope.json`. */
export const envelopeText = readFileSync(new URL('field-artifact.spike.envelope.json', import.meta.url), 'utf8');

/** Counts what the stub kernel ran, so a test can tell a cache hit from a second run. */
export type FieldStubCounters = { builds: number; renders: number; snapshots: number; restores: number };

/** A fresh counter set. */
export const createFieldStubCounters = (): FieldStubCounters => ({ builds: 0, renders: 0, snapshots: 0, restores: 0 });

type Handle = { readonly width: number };
type Envelope = {
  uniforms: { values: Record<string, number>; hash: string };
  module: { hash: string; code: string };
};

const defaultWidth = 60;

/** The envelope a field kernel would return for `width`: same module, new values and values hash. */
export const envelopeForWidth = (width: number): string => {
  if (width === defaultWidth) {
    return envelopeText;
  }
  const envelope = JSON.parse(envelopeText) as Envelope;
  envelope.uniforms.values['width'] = width;
  envelope.uniforms.hash = `sha256:${createHash('sha256').update(JSON.stringify(envelope.uniforms.values)).digest('hex')}`;
  return `${JSON.stringify(envelope, undefined, 2)}\n`;
};

/** Options of the stub kernel: `snapshots: false` omits the handle serializer, as several real kernels do. */
export type FieldStubOptions = { readonly counters?: FieldStubCounters; readonly snapshots?: boolean };

/** The stub field kernel. */
export const createFieldStubKernel = ({
  counters = createFieldStubCounters(),
  snapshots = true,
}: FieldStubOptions = {}) =>
  defineKernel({
    id: 'field-stub',
    name: 'Field stub (spike S-01)',
    version: '0.0.0-spike',
    extensions: ['fieldstub'],
    sourceIdentity: 'files',
    views: { field: { title: 'Field', mimeType: fieldMimeType } },
    exports: {},
    async initialize() {
      return {};
    },
    async resolve({ entryPath }) {
      return { resolved: [entryPath], unresolved: [] };
    },
    async describe() {
      return {
        success: true,
        data: {
          parameters: {
            schema: {
              $schema: 'https://json-structure.org/meta/extended/v0/#',
              $id: 'urn:taucad:spike:field-stub',
              $uses: ['JSONSchemaUnits'],
              name: 'FieldStubParameters',
              type: 'object',
              properties: { width: { type: 'double' } },
            },
            defaults: { width: defaultWidth },
          },
        },
        issues: [],
      };
    },
    async evaluate({ parameters }) {
      counters.builds++;
      const width = typeof parameters['width'] === 'number' ? parameters['width'] : defaultWidth;
      const handle: Handle = { width };
      return { handle, views: ['field'], exports: [], issues: [] };
    },
    async render({ handle }) {
      counters.renders++;
      return { content: envelopeForWidth(handle.width) };
    },
    ...(snapshots
      ? {
          serializeHandle({ handle }: { handle: Handle }) {
            counters.snapshots++;
            return { width: handle.width };
          },
          deserializeHandle({ serialized }: { serialized: unknown }): Handle {
            counters.restores++;
            return { width: (serialized as Handle).width };
          },
        }
      : {}),
  })();
