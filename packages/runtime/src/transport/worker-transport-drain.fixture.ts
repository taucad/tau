/**
 * Worker entry for `worker-transport-drain.test.ts`, written as an application-owned entry is: one
 * kernel whose build has a snapshot, and one whole-build reuse middleware shaped like the geometry
 * cache, whose publication encodes slowly enough that a client closing right after the delivery
 * finds it still queued or running.
 *
 * @internal
 */

import { contentDigest } from '@taucad/cache-core';
import { nodeWorkerHost } from '#transport/node-worker-host.js';
import { defineKernelV2 as defineKernel } from '#types/runtime-kernel-v2.types.js';
import { defineMiddlewareV2 as defineMiddleware } from '#middleware/runtime-middleware-v2.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { createRuntimeWorker } from '#worker/create-runtime-worker.js';

/** How long one publication's encode takes: far longer than a client takes to close. */
const encodeMilliseconds = 250;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const snapshotKernel = defineKernel({
  id: 'drain-fixture',
  extensions: ['fixture'],
  name: 'DrainFixtureKernel',
  version: '1.0.0',
  views: { model: { title: 'Model', mimeType: 'model/gltf-binary' } },
  exports: {},
  async initialize() {
    return {};
  },
  async resolve({ entryPath }) {
    return { resolved: [entryPath], unresolved: [] };
  },
  async describe() {
    const schema = {
      $schema: 'https://json-structure.org/meta/extended/v0/#',
      $id: 'urn:taucad:test:drain-fixture-parameters',
      $uses: ['JSONSchemaUnits'],
      name: 'DrainFixtureParameters',
      type: 'object',
    } as const;
    return { success: true, data: { parameters: { schema, defaults: {} } }, issues: [] };
  },
  async evaluate() {
    return { handle: { label: 'built' }, views: ['model'] as const };
  },
  async render() {
    return { content: textEncoder.encode('model') };
  },
  serializeHandle: ({ handle }) => handle,
  deserializeHandle: ({ serialized }) => serialized,
});

const slowBuildReuse = defineMiddleware({
  id: 'slow-build-reuse',
  name: 'Slow build reuse',
  version: '1.0.0',
  async wrapEvaluate(input, handler, { compute, dependencyHash }) {
    if (compute.status !== 'on') {
      return handler(input);
    }
    const codec = { id: 'test.drain-snapshot', version: '1', mediaType: 'application/json' } as const;
    const result = await compute.evaluate({
      action: {
        schemaVersion: 1,
        namespace: 'test.drain',
        producer: { id: 'test.drain', version: '1', implementationAssets: [] },
        operation: 'evaluate',
        inputs: [
          {
            kind: 'content',
            role: 'runtime-dependency-set',
            digest: contentDigest({ value: `sha256:${dependencyHash}` }),
          },
        ],
        arguments: {},
        environment: {},
        codec,
      },
      codec: {
        ...codec,
        encode: async ({ value }) => {
          const snapshot = value.success ? value.serializeHandleSnapshot?.() : undefined;
          if (snapshot === undefined) {
            throw new Error('A reusable build requires its snapshot.');
          }
          await new Promise((resolve) => {
            setTimeout(resolve, encodeMilliseconds);
          });
          return textEncoder.encode(JSON.stringify(snapshot));
        },
        decode: ({ bytes }) => ({
          success: true,
          data: {},
          issues: [],
          serializedHandle: JSON.parse(textDecoder.decode(bytes)) as unknown,
        }),
      },
      policy: 'best-effort',
      compute: async () => handler(input),
    });
    return result.value;
  },
});

await nodeWorkerHost({
  worker: createRuntimeWorker({
    runtime: defineRuntime({ kernels: [snapshotKernel()], middleware: [slowBuildReuse()] }),
  }),
}).open();
