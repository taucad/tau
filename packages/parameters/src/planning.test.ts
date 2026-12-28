import { createActor, createAsyncLogic, waitFor } from 'xstate';
import { parameterSetMachine, submitParameterRequest } from '#parameter-set.machine.js';
import { commitParameterChange } from '#authority.js';
import type { ParameterAuthority } from '#authority.js';
import { contentDigest } from '@taucad/cache-core';
import { createQuantity, convert } from '@taucad/units/quantity';
import { expect, it } from 'vitest';
import {
  compileParameterManifest,
  parameterRecordInputValues,
  resolveParameterSnapshot,
  planParameterChange,
  resolveEffectiveParameterBinding,
  resolveParameterInputValues,
  readParameterRecord,
} from '@taucad/parameters';
import type { ParameterSetTarget, ParameterSetRequest } from '#types.js';
import type { ParameterSnapshot } from '#snapshot.js';
import type { ParameterSetLoadInput } from '#parameter-set.machine.js';
import type { CheckedFileWriteResult } from '@taucad/types';
import type { ParameterChange } from '#planning.js';
import { parameterRequestIdSchema } from '@taucad/project-core/parameter-request-id';

const target: ParameterSetTarget = {
  authority: 'memory',
  root: '/project',
  entry: 'main.ts',
};
const path = '.tau/parameters/main.ts.json';
const digest = contentDigest({ value: `sha256:${'1'.repeat(64)}` });

const manifest = async (sourceUnit = true, revision = digest) =>
  compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: 'urn:test:parameters',
        $uses: ['JSONSchemaUnits'],
        name: 'Parameters',
        type: 'object',
        properties: { width: { type: 'double', ucumUnit: 'mm', minimum: 0 } },
      },
      defaults: { width: 100 },
      bindings: {
        '/width': {
          parameterId: 'width',
          quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
          space: 'linear',
          ...(sourceUnit
            ? {
                unit: 'mm',
                sourceUnitCapability: 'change-source-unit:preserve-size:v1',
              }
            : {}),
        },
      },
    },
    scope: {
      kind: 'source',
      authority: 'memory',
      root: '/project',
      entry: 'main.ts',
    },
    source: {
      id: 'fixture',
      version: '1',
      revision,
      capability: 'json-structure',
    },
    dependency: revision,
    middleware: digest,
  });

const bindinglessScalarManifest = async () =>
  compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: 'urn:test:bindingless-scalars',
        $uses: ['JSONSchemaUnits'],
        name: 'Parameters',
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          label: { type: 'string' },
          settings: { type: 'object', properties: { enabled: { type: 'boolean' } } },
        },
      },
      defaults: { enabled: false, label: 'box', settings: { enabled: false } },
    },
    scope: {
      kind: 'source',
      authority: target.authority,
      root: target.root,
      entry: target.entry,
    },
    source: {
      id: 'fixture',
      version: '1',
      revision: digest,
      capability: 'json-structure',
    },
    dependency: digest,
    middleware: digest,
  });

it('plans a native-value edit named by group, pointer and value alone on an unbound field', async () => {
  const admitted = await bindinglessScalarManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('boolean'),
      pressure: 'final',
      expected: current.identity,
      operation: { kind: 'native-value', group: 'default', pointer: '/enabled', value: true },
    },
  });

  expect(plan).toMatchObject({
    status: 'prepared',
    proposed: { entry: { groups: { default: { values: { enabled: true } } } } },
  });
});

it('refuses a pointer the pinned manifest declares nowhere as an unknown field', async () => {
  const admitted = await bindinglessScalarManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('unknown'),
      pressure: 'final',
      expected: current.identity,
      operation: { kind: 'native-value', group: 'default', pointer: '/enabeld', value: true },
    },
  });

  expect(plan).toMatchObject({
    status: 'rejected',
    code: 'UNKNOWN_FIELD',
    message: 'main.ts declares no parameter at /enabeld. Use a pointer that get_parameters lists.',
  });
});

it('refuses a native-value edit that addresses an object', async () => {
  const admitted = await bindinglessScalarManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('object'),
      pressure: 'final',
      expected: current.identity,
      operation: { kind: 'native-value', group: 'default', pointer: '/settings', value: { enabled: true } },
    },
  });

  expect(plan).toMatchObject({
    status: 'rejected',
    code: 'REPRESENTATION_UNSUPPORTED',
    message: '/settings is an object. Edit one of its fields, or replace the group values.',
  });
});

it('refuses a unit-value on a declared field that carries no unit', async () => {
  const admitted = await bindinglessScalarManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('unit-on-unbound'),
      pressure: 'final',
      expected: current.identity,
      operation: { kind: 'unit-value', group: 'default', pointer: '/label', inputUnit: 'mm', value: '2' },
    },
  });

  expect(plan).toMatchObject({
    status: 'rejected',
    code: 'REPRESENTATION_UNSUPPORTED',
    message: '/label declares no unit; send native-value.',
  });
});

it('plans one checked first write without creating a record during resolution', async () => {
  const admitted = await manifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  expect(current.bytes).toBeNull();
  const before = structuredClone(current);
  const request: ParameterSetRequest = {
    requestId: parameterRequestIdSchema.parse('edit:1'),
    fingerprint: 'caller-label',
    pressure: 'final',
    expected: current.identity,
    operation: {
      kind: 'native-value',
      group: 'default',
      pointer: '/width',
      value: 101,
    },
  };
  const plan = planParameterChange({ current, request });
  if (plan.status !== 'prepared') {
    throw new Error(JSON.stringify(plan));
  }
  // The sidecar's own bytes are the only precondition: no source file is pinned or digested.
  expect(plan.write.preconditions).toEqual([{ path, expected: null }]);
  expect(plan.proposed.entry.groups['default']?.values).toEqual({ width: 101 });
  expect(current).toEqual(before);
  expect(planParameterChange({ current, request })).toEqual(plan);
});

it('rejects deleting the last group through the pure API', async () => {
  const current = resolveParameterSnapshot({ target, manifest: await manifest(), path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('delete'),
      fingerprint: 'delete',
      pressure: 'final',
      expected: current.identity,
      operation: { kind: 'delete-group', group: 'default' },
    },
  });
  expect(plan).toMatchObject({ status: 'rejected', code: 'LAST_GROUP_DELETE' });
});

it('names the missing group when a value edit addresses one that does not exist', async () => {
  const admitted = await manifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('edit:absent'),
      fingerprint: 'absent',
      pressure: 'final',
      expected: current.identity,
      operation: {
        kind: 'native-value',
        group: 'metric',
        pointer: '/width',
        value: 101,
      },
    },
  });
  expect(plan).toMatchObject({ status: 'rejected', code: 'GROUP_NOT_FOUND' });
});

it('requires explicit source-unit confirmation before one record write', async () => {
  const admitted = await manifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const request: ParameterSetRequest = {
    requestId: parameterRequestIdSchema.parse('source-unit'),
    fingerprint: 'untrusted-label',
    pressure: 'final',
    expected: current.identity,
    operation: {
      kind: 'source-unit',
      mode: 'preserve-size',
      group: 'default',
      pointer: '/width',
      unit: 'cm',
      producerCapability: {
        producer: 'fixture',
        sourceRevision: admitted.source.revision,
        capability: 'change-source-unit:preserve-size:v1',
      },
    },
  };
  const plan = planParameterChange({ current, request });
  expect(plan.status).toBe('prepared');
  if (plan.status !== 'prepared' || plan.confirmation === undefined) {
    throw new Error('Expected confirmation plan');
  }
  let writes = 0;
  const authority: Pick<ParameterAuthority, 'writeChecked'> = {
    writeChecked: async (write) => {
      writes += 1;
      return {
        status: 'applied',
        content: typeof write.data === 'string' ? new TextEncoder().encode(write.data) : write.data,
      };
    },
  };
  await expect(
    commitParameterChange({ change: plan, authority, signal: new AbortController().signal }),
  ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED', applicationState: 'known-not-applied' });
  expect(writes).toBe(0);
  const actor = createActor(
    parameterSetMachine.provide({
      actors: {
        loadParameterSet: createAsyncLogic<ParameterSnapshot, ParameterSetLoadInput>({ run: async () => current }),
        commitParameterSet: createAsyncLogic<CheckedFileWriteResult, Extract<ParameterChange, { status: 'prepared' }>>({
          run: async ({ input: change, signal }) => commitParameterChange({ change, signal, authority }),
        }),
      },
    }),
    { input: { target } },
  );
  actor.start();
  await waitFor(actor, (snapshot) => snapshot.matches({ open: 'ready' }));
  const submission = submitParameterRequest(actor, request);
  await waitFor(actor, (snapshot) => snapshot.matches({ open: 'confirmation' }));
  expect(writes).toBe(0);
  actor.send({ type: 'confirm', requestId: request.requestId, fingerprint: `${request.requestId}:not-the-plan` });
  expect(actor.getSnapshot().matches({ open: 'confirmation' })).toBe(true);
  actor.send({ type: 'confirm', requestId: request.requestId, fingerprint: plan.confirmation.planFingerprint });
  await expect(submission).resolves.toMatchObject({ status: 'committed', write: 'applied' });
  expect(writes).toBe(1);
  if (request.operation.kind !== 'source-unit') {
    throw new Error('Expected a source-unit operation');
  }
  const cancelled = submitParameterRequest(actor, {
    ...request,
    requestId: parameterRequestIdSchema.parse('source-unit-cancel'),
    expected: plan.proposed.identity,
    operation: { ...request.operation, unit: 'mm' },
  });
  await waitFor(actor, (snapshot) => snapshot.matches({ open: 'confirmation' }));
  actor.send({ type: 'cancel', requestId: parameterRequestIdSchema.parse('source-unit-cancel') });
  await expect(cancelled).resolves.toEqual({ status: 'cancelled-before-apply', requestId: 'source-unit-cancel' });
  expect(writes).toBe(1);
  actor.stop();
});

it('executes unknown numbers, array units, and affine text while refusing decimal execution', async () => {
  const admitted = await compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: 'urn:test:numeric-coverage',
        $uses: ['JSONSchemaUnits'],
        name: 'NumericCoverage',
        type: 'object',
        properties: {
          opaque: { type: 'double' },
          exact: { type: 'decimal' },
          samples: { type: 'array', items: { type: 'double', ucumUnit: 'mm' } },
          temperature: { type: 'double', ucumUnit: 'Cel' },
        },
      },
      defaults: { opaque: 2, exact: '0.1234567890123456789', samples: [1, 2], temperature: 0 },
      bindings: {
        '/temperature': {
          quantityKind: 'http://qudt.org/vocab/quantitykind/Temperature',
          space: 'point',
          reference: 'urn:taucad:reference:thermodynamic-absolute-zero',
        },
      },
    },
    scope: { kind: 'source', ...target },
    source: { id: 'fixture', version: '1', revision: digest, capability: 'json-structure' },
    dependency: digest,
    middleware: digest,
  });

  const resolved = resolveParameterInputValues(admitted, {
    opaque: 3,
    samples: ['1 cm', '2 cm'],
    temperature: '32 °F',
  });
  expect(resolved).toMatchObject({ opaque: 3, samples: [10, 20] });
  // Affine conversion through absolute zero leaves one ulp of 273.15; the value is persisted as computed.
  expect(resolved['temperature']).toBe(Number.EPSILON * 256);
  expect(() => resolveParameterInputValues(admitted, { exact: '0.1234567890123456789' })).toThrow(
    'Decimal parameter data is preserved but cannot be executed exactly.',
  );
});

it('converts unit-bearing text once while retaining native numeric overrides', async () => {
  const admitted = await manifest();

  const unitBearing = resolveParameterInputValues(admitted, {
    width: '1/2 in',
  });
  expect(unitBearing['width']).toBeCloseTo(12.7, 12);
  expect(resolveParameterInputValues(admitted, { width: 150 })).toEqual({
    width: 150,
  });
});

it('should render a sourceUnits field as unit-bearing text and a units-only field as its number', () => {
  expect(
    parameterRecordInputValues({
      activeGroup: 'default',
      groups: {
        default: {
          values: { sourceLength: 20, labelledLength: 30 },
          units: { '/sourceLength': 'in', '/labelledLength': 'cm' },
          sourceUnits: { '/sourceLength': 'in' },
        },
        inactive: { values: { sourceLength: 99 } },
      },
    }),
  ).toEqual({ sourceLength: '20 in', labelledLength: 30 });
});

it('should leave a null source-unit value unchanged', () => {
  expect(
    parameterRecordInputValues({
      activeGroup: 'default',
      groups: {
        default: {
          values: { width: null },
          units: { '/width': 'in' },
          sourceUnits: { '/width': 'in' },
        },
      },
    }),
  ).toEqual({ width: null });
});

it.each([
  { name: 'in', storedUnit: '[in_i]', storedValue: 2, nativeUnit: 'mm', nativeValue: 50.8 },
  { name: 'ft', storedUnit: '[ft_i]', storedValue: 2, nativeUnit: 'mm', nativeValue: 609.6 },
  { name: 'cm', storedUnit: 'cm', storedValue: 2, nativeUnit: 'mm', nativeValue: 20 },
  { name: 'm', storedUnit: 'm', storedValue: 2, nativeUnit: 'mm', nativeValue: 2000 },
  {
    name: 'point space',
    storedUnit: '[degF]',
    storedValue: 32,
    nativeUnit: 'Cel',
    nativeValue: Number.EPSILON * 256,
  },
  { name: 'safe integer', storedUnit: 'mm', storedValue: 5, nativeUnit: 'mm', nativeValue: 5, integer: true },
])('should convert a stored value identically as text and as a number ($name)', async (testCase) => {
  const admitted = await compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: `urn:test:record-input:${testCase.name}`,
        $uses: ['JSONSchemaUnits'],
        name: 'RecordInput',
        type: 'object',
        properties: {
          value: { type: testCase.integer === true ? 'integer' : 'double', ucumUnit: testCase.nativeUnit },
        },
      },
      defaults: { value: testCase.nativeValue },
      ...(testCase.name === 'point space'
        ? {
            bindings: {
              '/value': {
                quantityKind: 'http://qudt.org/vocab/quantitykind/Temperature',
                space: 'point',
                reference: 'urn:taucad:reference:thermodynamic-absolute-zero',
              },
            },
          }
        : {}),
    },
    scope: { kind: 'source', ...target },
    source: { id: 'fixture', version: '1', revision: digest, capability: 'json-structure' },
    dependency: digest,
    middleware: digest,
  });
  const recordInput = parameterRecordInputValues({
    activeGroup: 'default',
    groups: {
      default: {
        values: { value: testCase.storedValue },
        units: { '/value': testCase.storedUnit },
        sourceUnits: { '/value': testCase.storedUnit },
      },
    },
  });
  const numeric = createQuantity({
    value: testCase.storedValue,
    representation: testCase.integer === true ? 'safe-integer' : 'binary64',
    unit: testCase.storedUnit,
    space: testCase.name === 'point space' ? 'point' : 'linear',
    ...(testCase.name === 'point space'
      ? {
          kind: 'http://qudt.org/vocab/quantitykind/Temperature',
          reference: 'urn:taucad:reference:thermodynamic-absolute-zero',
        }
      : {}),
  });
  if (numeric.status !== 'success') {
    throw new Error(JSON.stringify(numeric.diagnostic));
  }
  const converted = convert({ quantity: numeric.value, to: testCase.nativeUnit });
  if (converted.status !== 'success') {
    throw new Error(JSON.stringify(converted.diagnostic));
  }

  expect(resolveParameterInputValues(admitted, recordInput)).toEqual({ value: converted.value.value });
});

it('writes arbitrary JSON property names without traversing object prototypes', async () => {
  const admitted = compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: 'urn:test:prototype-keys',
        $uses: ['JSONSchemaUnits'],
        name: 'Parameters',
        type: 'object',
        properties: {
          ['__proto__']: {
            type: 'object',
            properties: {
              unitsAuditMarker: { type: 'double', ucumUnit: 'mm' },
            },
          },
          constructor: {
            type: 'object',
            properties: {
              prototype: {
                type: 'object',
                properties: {
                  value: { type: 'double', ucumUnit: 'mm' },
                },
              },
            },
          },
          'safe/branch': {
            type: 'object',
            properties: {
              '~leaf': { type: 'double', ucumUnit: 'mm' },
            },
          },
        },
      },
      defaults: {},
      bindings: {
        '/__proto__/unitsAuditMarker': {
          parameterId: 'prototype-marker',
        },
        '/constructor/prototype/value': { parameterId: 'constructor-value' },
        '/safe~1branch/~0leaf': { parameterId: 'escaped-value' },
      },
    },
    scope: {
      kind: 'source',
      authority: 'memory',
      root: '/project',
      entry: 'main.ts',
    },
    source: {
      id: 'fixture',
      version: '1',
      revision: digest,
      capability: 'json-structure',
    },
    dependency: digest,
    middleware: digest,
  });
  const current = resolveParameterSnapshot({
    target,
    manifest: await admitted,
    path,
    bytes: null,
  });
  const operation: ParameterSetRequest = {
    requestId: parameterRequestIdSchema.parse('write-prototype-keys'),
    fingerprint: 'fingerprint:write-prototype-keys',
    expected: current.identity,
    pressure: 'final',
    operation: {
      kind: 'batch',
      group: 'default',
      edits: [
        {
          pointer: '/__proto__/unitsAuditMarker',
          value: 42,
        },
        {
          pointer: '/constructor/prototype/value',
          value: 7,
        },
        {
          pointer: '/safe~1branch/~0leaf',
          value: 3,
        },
      ],
    },
  };

  try {
    const plan = planParameterChange({ current, request: operation });
    expect(plan.status).toBe('prepared');
    if (plan.status !== 'prepared') {
      throw new Error('Expected a ready plan');
    }
    expect(Object.hasOwn(plan.proposed.entry.groups['default']!.values, '__proto__')).toBe(true);
    expect(plan.proposed.entry.groups['default']!.values).toMatchObject({
      constructor: { prototype: { value: 7 } },
      'safe/branch': { '~leaf': 3 },
    });
    const decoded = readParameterRecord(plan.proposed.bytes!);
    expect(decoded.status).toBe('current');
    if (decoded.status !== 'current') {
      throw new Error('Expected current record');
    }
    expect(Object.hasOwn(decoded.record.groups['default']!.values, '__proto__')).toBe(true);
    expect(Reflect.get(decoded.record.groups['default']!.values, '__proto__')).toEqual({
      unitsAuditMarker: 42,
    });
    expect(Reflect.get({}, 'unitsAuditMarker')).toBeUndefined();
  } finally {
    Reflect.deleteProperty(Object.prototype, 'unitsAuditMarker');
  }
});

it('uses the captured sidecar bytes if the caller mutates input during manifest admission', async () => {
  const admitted = await manifest();
  const input: Parameters<typeof resolveParameterSnapshot>[0] = { target, manifest: admitted, path, bytes: null };
  const loaded = resolveParameterSnapshot(input);
  Object.assign(input, { bytes: new TextEncoder().encode('invalid') });
  expect(loaded).toMatchObject({ bytes: null, entry: { activeGroup: 'default' } });
});

const twoFieldManifest = async () =>
  compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: 'urn:test:parameters',
        $uses: ['JSONSchemaUnits'],
        name: 'Parameters',
        type: 'object',
        properties: {
          width: { type: 'double', ucumUnit: 'mm', minimum: 0 },
          height: { type: 'double', ucumUnit: 'mm', minimum: 0 },
        },
      },
      defaults: { width: 100, height: 14 },
      bindings: {
        '/width': {
          parameterId: 'width',
          quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
          space: 'linear',
        },
        '/height': {
          parameterId: 'height',
          quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
          space: 'linear',
        },
      },
    },
    scope: { kind: 'source', authority: 'memory', root: '/project', entry: 'main.ts' },
    source: { id: 'fixture', version: '1', revision: digest, capability: 'json-structure' },
    dependency: digest,
    middleware: digest,
  });

const fieldBase = (pointer: string, value: number): NonNullable<ParameterSetRequest['base']> => ({
  pointer,
  value,
  binding: {
    unit: 'mm',
    quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
    space: 'linear',
    representation: 'binary64',
  },
});

const fieldRequest = (
  input: Readonly<{
    requestId: string;
    pointer: string;
    value: number;
    expected: ParameterSetRequest['expected'];
    base?: ParameterSetRequest['base'];
  }>,
): ParameterSetRequest => ({
  requestId: parameterRequestIdSchema.parse(input.requestId),
  fingerprint: `${input.requestId}:label`,
  pressure: 'final',
  expected: input.expected,
  ...(input.base === undefined ? {} : { base: input.base }),
  operation: {
    kind: 'native-value',
    group: 'default',
    pointer: input.pointer,
    value: input.value,
  },
});

it('keeps another field change when this field still matches its captured base', async () => {
  const admitted = await twoFieldManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const first = planParameterChange({
    current,
    request: fieldRequest({
      requestId: 'width:1',
      pointer: '/width',
      value: 101,
      expected: current.identity,
    }),
  });
  if (first.status !== 'prepared') {
    throw new Error(JSON.stringify(first));
  }
  // The record moved; its identity did not, because only the manifest is named there.
  expect(first.proposed.bytes).not.toEqual(current.bytes);
  expect(first.proposed.identity).toEqual(current.identity);

  // The height editor still holds the pre-edit revision and has never been refreshed.
  const second = planParameterChange({
    current: first.proposed,
    request: fieldRequest({
      requestId: 'height:1',
      pointer: '/height',
      value: 15,
      expected: current.identity,
      base: fieldBase('/height', 14),
    }),
  });
  if (second.status !== 'prepared') {
    throw new Error(JSON.stringify(second));
  }
  expect(second.proposed.entry.groups['default']?.values).toEqual({ width: 101, height: 15 });

  const wrongBase = planParameterChange({
    current: first.proposed,
    request: fieldRequest({
      requestId: 'height:wrong-base',
      pointer: '/height',
      value: 15,
      expected: current.identity,
      base: fieldBase('/height', 13),
    }),
  });
  expect(wrongBase).toMatchObject({ status: 'rejected', code: 'STALE_MANIFEST' });
});

it('refuses a rebase when the field the draft touches changed underneath it', async () => {
  const admitted = await twoFieldManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const first = planParameterChange({
    current,
    request: fieldRequest({
      requestId: 'width:1',
      pointer: '/width',
      value: 101,
      expected: current.identity,
    }),
  });
  if (first.status !== 'prepared') {
    throw new Error(JSON.stringify(first));
  }
  const conflicting = planParameterChange({
    current: first.proposed,
    request: fieldRequest({
      requestId: 'width:2',
      pointer: '/width',
      value: 102,
      expected: current.identity,
      base: fieldBase('/width', 100),
    }),
  });
  expect(conflicting).toMatchObject({ status: 'rejected', code: 'STALE_MANIFEST' });
});

it('never rebases across a manifest revision change', async () => {
  const admitted = await twoFieldManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const stale = planParameterChange({
    current,
    request: fieldRequest({
      requestId: 'height:1',
      pointer: '/height',
      value: 15,
      expected: { ...current.identity, manifestRevision: `${current.identity.manifestRevision}-old` },
      base: fieldBase('/height', 14),
    }),
  });
  expect(stale).toMatchObject({ status: 'rejected', code: 'STALE_MANIFEST' });
});

it('confines field-scoped rebase to a value edit of the same pointer in the active group', async () => {
  const admitted = await twoFieldManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const first = planParameterChange({
    current,
    request: fieldRequest({
      requestId: 'width:1',
      pointer: '/width',
      value: 101,
      expected: current.identity,
    }),
  });
  if (first.status !== 'prepared') {
    throw new Error(JSON.stringify(first));
  }
  const stale = current.identity;
  const heightBase = fieldBase('/height', 14);
  const scoped: ReadonlyArray<readonly [string, ParameterSetRequest]> = [
    [
      'another pointer',
      fieldRequest({
        requestId: 'cross',
        pointer: '/width',
        value: 5,
        expected: stale,
        base: heightBase,
      }),
    ],
    [
      'a batch',
      {
        requestId: 'batch',
        pressure: 'final',
        expected: stale,
        base: heightBase,
        operation: {
          kind: 'batch',
          group: 'default',
          edits: [{ pointer: '/height', value: 1 }],
        },
      } as unknown as ParameterSetRequest,
    ],
    [
      'a group reset',
      {
        requestId: 'reset',
        pressure: 'final',
        expected: stale,
        base: heightBase,
        operation: { kind: 'reset-group', group: 'default' },
      } as unknown as ParameterSetRequest,
    ],
  ];
  const plans = await Promise.all(
    scoped.map(async ([label, request]) => [label, planParameterChange({ current: first.proposed, request })] as const),
  );
  for (const [label, plan] of plans) {
    expect(plan, label).toMatchObject({ status: 'rejected', code: 'INVALID_REQUEST' });
  }

  const inactive = planParameterChange({
    current: first.proposed,
    request: {
      ...fieldRequest({
        requestId: 'inactive',
        pointer: '/height',
        value: 15,
        expected: stale,
        base: heightBase,
      }),
      operation: {
        kind: 'native-value',
        group: 'other',
        pointer: '/height',
        value: 15,
      },
    },
  });
  // A base never reaches a group the record does not hold; the record itself refuses the edit.
  expect(inactive).toMatchObject({ status: 'rejected', code: 'GROUP_NOT_FOUND' });
});

it('should refuse SOURCE_UNIT_REBIND_REQUIRED at admission for a marked claim whose producer no longer advertises the capability', async () => {
  const admitted = await manifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const plan = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('unit'),
      pressure: 'final',
      expected: current.identity,
      operation: {
        kind: 'source-unit',
        mode: 'preserve-size',
        group: 'default',
        pointer: '/width',
        unit: 'cm',
        producerCapability: {
          producer: 'fixture',
          sourceRevision: admitted.source.revision,
          capability: 'change-source-unit:preserve-size:v1',
        },
      },
    },
  });
  if (plan.status !== 'prepared') {
    throw new Error(JSON.stringify(plan));
  }
  const bytes = typeof plan.write.data === 'string' ? new TextEncoder().encode(plan.write.data) : plan.write.data;
  const edited = await manifest(true, contentDigest({ value: `sha256:${'2'.repeat(64)}` }));
  const later = resolveParameterSnapshot({ target, manifest: edited, path, bytes });
  const edit = planParameterChange({
    current: later,
    request: {
      requestId: parameterRequestIdSchema.parse('value'),
      pressure: 'final',
      expected: later.identity,
      operation: {
        kind: 'native-value',
        group: 'default',
        pointer: '/width',
        value: 12,
      },
    },
  });
  expect(edit.status).toBe('prepared');

  // The producer no longer advertises the source-unit capability, so the saved claim is refused.
  const undeclared = await manifest(false, contentDigest({ value: `sha256:${'3'.repeat(64)}` }));
  const snapshot = resolveParameterSnapshot({ target, manifest: undeclared, path, bytes });
  expect(
    planParameterChange({
      current: snapshot,
      request: {
        requestId: parameterRequestIdSchema.parse('value:rebind'),
        pressure: 'final',
        expected: snapshot.identity,
        operation: {
          kind: 'native-value',
          group: 'default',
          pointer: '/width',
          value: 12,
        },
      },
    }),
  ).toMatchObject({ code: 'SOURCE_UNIT_REBIND_REQUIRED' });
});

const boundedManifest = async () =>
  compileParameterManifest({
    declaration: {
      schema: {
        $schema: 'https://json-structure.org/meta/extended/v0/#',
        $id: 'urn:test:bounded-parameters',
        $uses: ['JSONSchemaUnits'],
        name: 'BoundedParameters',
        type: 'object',
        properties: { width: { type: 'double', minimum: 10, maximum: 1000 } },
      },
      defaults: { width: 100 },
      bindings: {
        '/width': {
          parameterId: 'width',
          quantityKind: 'http://qudt.org/vocab/quantitykind/Length',
          space: 'linear',
          unit: 'mm',
          sourceUnitCapability: 'change-source-unit:preserve-size:v1',
          provenance: {
            unit: {
              origin: 'inferred',
              producer: 'fixture',
              sourceRevision: digest,
              profile: 'test-v1',
              rule: 'width-unit',
              evidence: '/width',
            },
          },
        },
      },
    },
    scope: { kind: 'source', ...target },
    source: { id: 'fixture', version: '1', revision: digest, capability: 'json-structure' },
    dependency: digest,
    middleware: digest,
  });

it('should convert a claim marked in sourceUnits and only relabel a units-only claim', async () => {
  const admitted = await boundedManifest();
  const binding = admitted.bindings['/width']!;

  expect(
    resolveEffectiveParameterBinding(admitted, '/width', binding, {
      values: { width: 10 },
      units: { '/width': 'cm' },
      sourceUnits: { '/width': 'cm' },
    }),
  ).toMatchObject({ unit: 'cm', constraints: { minimum: 1, maximum: 100 } });
  expect(
    resolveEffectiveParameterBinding(admitted, '/width', binding, {
      values: { width: 10 },
      units: { '/width': 'cm' },
    }),
  ).toMatchObject({ unit: 'cm', constraints: { minimum: 10, maximum: 1000 } });
});

it('should restate bounds in the chosen unit on a capability field', async () => {
  const admitted = await boundedManifest();
  expect(
    resolveEffectiveParameterBinding(admitted, '/width', admitted.bindings['/width']!, {
      values: {},
      units: { '/width': 'cm' },
      sourceUnits: { '/width': 'cm' },
    }).constraints,
  ).toEqual({ minimum: 1, maximum: 100 });
});

it('should keep bounds unchanged for a relabel', async () => {
  const admitted = await boundedManifest();
  expect(
    resolveEffectiveParameterBinding(admitted, '/width', admitted.bindings['/width']!, {
      values: {},
      units: { '/width': 'cm' },
    }).constraints,
  ).toEqual({ minimum: 10, maximum: 1000 });
});

it('should remove the claim when the producer unit is chosen again', async () => {
  const admitted = await boundedManifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  const capability = {
    producer: admitted.source.id,
    sourceRevision: admitted.source.revision,
    capability: 'change-source-unit:preserve-size:v1',
  };
  const chooseCentimetres = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('centimetres'),
      pressure: 'final',
      expected: current.identity,
      operation: {
        kind: 'source-unit',
        mode: 'preserve-size',
        group: 'default',
        pointer: '/width',
        unit: 'cm',
        producerCapability: capability,
      },
    },
  });
  if (chooseCentimetres.status !== 'prepared') {
    throw new Error(JSON.stringify(chooseCentimetres));
  }
  const chooseProducerUnit = planParameterChange({
    current: chooseCentimetres.proposed,
    request: {
      requestId: parameterRequestIdSchema.parse('millimetres'),
      pressure: 'final',
      expected: current.identity,
      operation: {
        kind: 'source-unit',
        mode: 'preserve-size',
        group: 'default',
        pointer: '/width',
        unit: 'mm',
        producerCapability: capability,
      },
    },
  });
  if (chooseProducerUnit.status !== 'prepared') {
    throw new Error(JSON.stringify(chooseProducerUnit));
  }
  expect(chooseProducerUnit.proposed.entry.groups['default']).toEqual({ values: { width: 100 } });
});

it('should keep a renamed group in its display position', async () => {
  const admitted = await manifest();
  let current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  for (const group of ['middle', 'last']) {
    const created = planParameterChange({
      current,
      request: {
        requestId: parameterRequestIdSchema.parse(`create:${group}`),
        pressure: 'final',
        expected: current.identity,
        operation: { kind: 'create-group', group },
      },
    });
    if (created.status !== 'prepared') {
      throw new Error(JSON.stringify(created));
    }
    current = created.proposed;
  }
  const renamed = planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('rename'),
      pressure: 'final',
      expected: current.identity,
      operation: { kind: 'rename-group', group: 'middle', nextGroup: 'renamed' },
    },
  });
  if (renamed.status !== 'prepared') {
    throw new Error(JSON.stringify(renamed));
  }
  expect(Object.keys(renamed.proposed.entry.groups)).toEqual(['default', 'renamed', 'last']);
});

const missingGroupOperations: ReadonlyArray<ParameterSetRequest['operation']> = [
  { kind: 'select-group', group: 'missing' },
  { kind: 'reset-group', group: 'missing' },
  { kind: 'replace-group-values', group: 'missing', values: {} },
  {
    kind: 'native-value',
    group: 'missing',
    pointer: '/width',
    value: 1,
  },
  {
    kind: 'unit-value',
    group: 'missing',
    pointer: '/width',
    inputUnit: 'cm',
    value: '1',
  },
  {
    kind: 'batch',
    group: 'missing',
    edits: [{ pointer: '/width', value: 1 }],
  },
  {
    kind: 'source-unit',
    mode: 'preserve-size',
    group: 'missing',
    pointer: '/width',
    unit: 'cm',
    producerCapability: {
      producer: 'fixture',
      sourceRevision: digest,
      capability: 'change-source-unit:preserve-size:v1',
    },
  },
];

it.each(missingGroupOperations)('should refuse GROUP_NOT_FOUND for in-place $kind', async (operation) => {
  const admitted = await manifest();
  const current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  expect(
    planParameterChange({
      current,
      request: {
        requestId: parameterRequestIdSchema.parse(`missing:${operation.kind}`),
        pressure: 'final',
        expected: current.identity,
        operation,
      },
    }),
  ).toMatchObject({ status: 'rejected', code: 'GROUP_NOT_FOUND' });
});

/*
 * A form submits its whole group after each change, built from the values it last rendered. The
 * form renders the record late, so that snapshot can still hold another field's older value; a
 * replacement that writes the snapshot wholesale silently reverts that field's newer write.
 */
const groupReplacement = async (
  writes: ReadonlyArray<Readonly<Record<string, unknown>>>,
): Promise<ParameterSnapshot> => {
  const admitted = await bindinglessScalarManifest();
  let current = resolveParameterSnapshot({ target, manifest: admitted, path, bytes: null });
  for (const [index, values] of writes.entries()) {
    const plan = planParameterChange({
      current,
      request: {
        requestId: parameterRequestIdSchema.parse(`write-${String(index)}`),
        pressure: 'final',
        expected: current.identity,
        operation: { kind: 'replace-group-values', group: 'default', values: values as Record<string, never> },
      },
    });
    if (plan.status !== 'prepared') {
      throw new Error(JSON.stringify(plan));
    }
    current = plan.proposed;
  }
  return current;
};

const replaceFrom = (
  current: ParameterSnapshot,
  base: Readonly<Record<string, unknown>>,
  values: Readonly<Record<string, unknown>>,
) =>
  planParameterChange({
    current,
    request: {
      requestId: parameterRequestIdSchema.parse('form'),
      pressure: 'final',
      expected: current.identity,
      operation: {
        kind: 'replace-group-values',
        group: 'default',
        values: values as Record<string, never>,
        base: base as Record<string, never>,
      },
    },
  });

it('writes only the fields a group replacement changed from its base, keeping a newer write of another field', async () => {
  const current = await groupReplacement([{ label: 'lid' }]);
  // The form rendered before `label` was written and changed only `enabled`.
  expect(replaceFrom(current, {}, { enabled: true })).toMatchObject({
    status: 'prepared',
    proposed: { entry: { groups: { default: { values: { enabled: true, label: 'lid' } } } } },
  });
});

it('removes the field a group replacement reset and keeps the rest of the record', async () => {
  const current = await groupReplacement([{ label: 'lid', enabled: true }]);
  const plan = replaceFrom(current, { label: 'lid', enabled: true }, { enabled: true });
  expect(plan).toMatchObject({ status: 'prepared' });
  expect(plan.status === 'prepared' ? plan.proposed.entry.groups['default']?.values : undefined).toEqual({
    enabled: true,
  });
});

it('merges a nested field a group replacement changed into a record that moved elsewhere', async () => {
  const current = await groupReplacement([{ label: 'lid' }]);
  expect(replaceFrom(current, {}, { settings: { enabled: true } })).toMatchObject({
    status: 'prepared',
    proposed: { entry: { groups: { default: { values: { label: 'lid', settings: { enabled: true } } } } } },
  });
});

it('refuses a group replacement that changed a field another write moved since its base', async () => {
  const current = await groupReplacement([{ label: 'lid' }]);
  expect(replaceFrom(current, {}, { label: 'cap' })).toMatchObject({
    status: 'rejected',
    code: 'STALE_MANIFEST',
  });
});
