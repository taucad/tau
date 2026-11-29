/**
 * The claims the chat tool registry declares, read as the session's queue reads them: two calls of one response run
 * in the order written when their claims conflict, and overlap when they do not (parallel tool calls blueprint,
 * "Claim keys" and the parallelism audit A1 to A29).
 */
import { undeclaredToolClaims } from '@taucad/agent-host';
import type { HostToolClaim, JsonValue } from '@taucad/agent-host';
import { describe, expect, it, vi } from 'vitest';

import { createChatToolRegistry } from '#registry/tool-registry.js';
import { createEntryAdoptionLatch } from '#runtime/entry-adoption.js';
import type { ChatToolRegistryOptions } from '#registry/tool-registry.js';
import type { RpcFileSystem } from '@taucad/chat/rpc';

// oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- claims never reach a file system.
const fileSystem = {} as RpcFileSystem;

const isParts = (input: JsonValue): boolean => JSON.stringify(input).includes('"parts"');
const tools = createChatToolRegistry({
  fileSystemFor: () => fileSystem,
  testingEnabled: true,
  kernelClient: { evaluateModel: vi.fn() },
  graphics: { exportModel: vi.fn() },
  images: { captureImages: vi.fn() },
  geospec: { runTests: vi.fn() },
  skillResolver: { resolveSkill: vi.fn() },
  parameters: { getParameters: vi.fn(), applyParameterOperation: vi.fn() },
  revisions: { log: vi.fn(), diff: vi.fn(), describe: vi.fn(), conflict: vi.fn() },
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- listing never calls a client.
  machines: { available: true } as unknown as NonNullable<ChatToolRegistryOptions['machines']>,
  print: { projectId: 'proj_listed', readArtifact: vi.fn() },
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- listing never calls a client.
  web: {} as unknown as NonNullable<ChatToolRegistryOptions['web']>,
  shell: { identity: { platform: 'linux', kind: 'bash', shellVersion: '5.2.21(1)-release' }, run: vi.fn() },
}).list();

type Call = readonly [name: string, input?: JsonValue];

const claimsOf = ([name, input = {}]: Call): readonly HostToolClaim[] => {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool?.claims === undefined) {
    throw new Error(`${name} is not listed or declares no claims.`);
  }
  return tool.claims(input);
};

/* `ResourceQueue`'s own rule, restated so this test fails if a key scheme stops meaning what the queue reads. */
const covers = (claim: HostToolClaim, key: string): boolean =>
  claim.key === key || (claim.descendantPrefix !== undefined && key.startsWith(claim.descendantPrefix));
const conflict = (left: Call, right: Call): boolean =>
  claimsOf(left).some((one) =>
    claimsOf(right).some(
      (other) => (one.shared !== true || other.shared !== true) && (covers(one, other.key) || covers(other, one.key)),
    ),
  );

const file = (name: string, targetFile: string, extra: Record<string, JsonValue> = {}): Call => [
  name,
  { targetFile, ...extra },
];
const editMain = file('edit_file', 'main.ts');
const readMain = file('read_file', 'main.ts');

describe('calls that must run in the order written', () => {
  it.each<{ name: string; first: Call; second: Call }>([
    { name: 'two edits to one file (A1)', first: editMain, second: editMain },
    { name: 'create then edit on one path (A2)', first: file('create_file', 'main.ts'), second: editMain },
    { name: 'edit then read on one path (A3)', first: editMain, second: readMain },
    { name: 'a write then evaluate_model (A4)', first: editMain, second: file('evaluate_model', 'main.ts') },
    { name: 'a write then test_model (A4)', first: editMain, second: ['test_model'] },
    { name: 'a write then screenshot (A4)', first: editMain, second: file('screenshot', 'main.ts') },
    { name: 'a write then get_parameters (A4)', first: editMain, second: file('get_parameters', 'main.ts') },
    { name: 'delete then edit on one path (A5)', first: file('delete_file', 'main.ts'), second: editMain },
    {
      name: 'deleting a directory then writing inside it (A5)',
      first: file('delete_file', 'parts'),
      second: file('create_file', 'parts/bolt.ts'),
    },
    { name: 'a write then grep (A6)', first: editMain, second: ['grep', { pattern: 'roof' }] },
    { name: 'a write then glob_search (A6)', first: editMain, second: ['glob_search', { pattern: '**/*.ts' }] },
    { name: 'a write then list_directory (A6)', first: editMain, second: ['list_directory'] },
    { name: 'a write then history (A6)', first: editMain, second: ['history', { action: 'describe' }] },
    {
      name: 'a skill file written then use_skill (A6)',
      first: file('create_file', '.agents/skills/thread/SKILL.md'),
      second: ['use_skill', { skillName: 'thread' }],
    },
    { name: 'two update_todos (A7)', first: ['update_todos'], second: ['update_todos'] },
    { name: 'export_model then a write (A8)', first: file('export_model', 'main.ts'), second: editMain },
    { name: 'shell then a read (A20)', first: ['shell', { command: 'make' }], second: readMain },
    {
      name: 'arrange_workbench then screenshot of that view (A21)',
      first: ['arrange_workbench'],
      second: ['screenshot', { workbenchView: 'front-cut' }],
    },
    { name: 'a write then arrange_workbench', first: editMain, second: ['arrange_workbench'] },
    { name: 'two ask_questions', first: ['ask_questions'], second: ['ask_questions'] },
    {
      name: 'two spellings of one path on a case-insensitive checkout (A24)',
      first: file('edit_file', 'Main.ts'),
      second: file('read_file', './main.ts'),
    },
    {
      name: 'two actions on one machine',
      first: ['machine_action', { machineId: 'm1', componentId: 'c', action: 'run.pause' }],
      second: ['stop_machine', { machineId: 'm1' }],
    },
    {
      name: 'an action on the only machine bound and one that names it',
      first: ['stop_machine'],
      second: ['stop_machine', { machineId: 'm1' }],
    },
    { name: 'a write then a job that slices the file', first: editMain, second: file('request_job', 'main.ts') },
    { name: 'install_packages then evaluate_model', first: ['install_packages'], second: ['evaluate_model'] },
  ])('$name', ({ first, second }) => {
    expect(conflict(first, second)).toBe(true);
  });
});

describe('calls that overlap', () => {
  it.each<{ name: string; first: Call; second: Call }>([
    { name: 'edits to different files', first: editMain, second: file('edit_file', 'part.ts') },
    { name: 'a file and one whose name it prefixes', first: editMain, second: file('edit_file', 'main.ts.bak') },
    {
      name: 'deleting a file and writing a sibling it prefixes',
      first: file('delete_file', 'part'),
      second: file('create_file', 'part.ts'),
    },
    { name: 'two reads of one file', first: readMain, second: readMain },
    { name: 'a read and an edit of another file', first: readMain, second: file('edit_file', 'part.ts') },
    { name: 'evaluate_model and test_model (Q4)', first: ['evaluate_model'], second: ['test_model'] },
    { name: 'evaluate_model and screenshot (A19)', first: ['evaluate_model'], second: file('screenshot', 'main.ts') },
    { name: 'evaluate_model and a read', first: ['evaluate_model'], second: readMain },
    { name: 'get_parameters and grep', first: ['get_parameters'], second: ['grep'] },
    { name: 'update_todos and a write', first: ['update_todos'], second: editMain },
    { name: 'ask_questions and a write', first: ['ask_questions'], second: editMain },
    {
      name: 'arrange_workbench and a capture of the model',
      first: ['arrange_workbench'],
      second: file('screenshot', 'main.ts'),
    },
    { name: 'web_search and a write (A18)', first: ['web_search'], second: editMain },
    { name: 'web_search and shell', first: ['web_search'], second: ['shell'] },
    { name: 'get_machine and a write (A23)', first: ['get_machine'], second: editMain },
    {
      name: 'list_machines and a machine action',
      first: ['list_machines'],
      second: ['stop_machine', { machineId: 'm1' }],
    },
    {
      name: 'actions on two machines',
      first: ['stop_machine', { machineId: 'm1' }],
      second: ['stop_machine', { machineId: 'm2' }],
    },
    { name: 'a machine action and a write', first: ['stop_machine', { machineId: 'm1' }], second: editMain },
  ])('$name', ({ first, second }) => {
    expect(conflict(first, second)).toBe(false);
  });
});

describe('a call whose claims cannot be known', () => {
  it.each<{ name: string; call: Call }>([
    { name: 'a path that escapes the project (A25)', call: file('read_file', '../outside.ts') },
    { name: 'an absolute path', call: file('edit_file', '/etc/passwd') },
    { name: 'a missing path', call: ['create_file', {}] },
    { name: 'a path that is not a string', call: ['delete_file', { targetFile: 7 }] },
    { name: 'an input that is not an object', call: ['read_file', 'main.ts'] },
  ])('$name claims everything, so it runs alone', ({ call }) => {
    expect(claimsOf(call)).toBe(undeclaredToolClaims);
    expect(conflict(call, ['update_todos'])).toBe(true);
    expect(conflict(call, readMain)).toBe(true);
  });

  it('deleting the project root claims the project, not a prefix that matches nothing', () => {
    expect(claimsOf(file('delete_file', ''))).toStrictEqual([{ key: 'fs:', descendantPrefix: 'fs:' }]);
  });

  it('keeps state that is not a project file outside the project subtree', () => {
    const outside = [
      ...claimsOf(['update_todos']),
      ...claimsOf(['ask_questions']),
      ...claimsOf(['stop_machine', { machineId: 'm1' }]),
      ...claimsOf(['arrange_workbench']).filter((claim) => claim.shared !== true),
    ];
    expect(outside.map((claim) => claim.key).filter((key) => key.startsWith('fs:'))).toStrictEqual([]);
  });
});

/* WP-4: on a host that adopts an entry-less project's first model, a verdict's claims depend on the adoption latch. */
describe('claims on a host that adopts', () => {
  const adoptingTools = () => {
    const latch = createEntryAdoptionLatch();
    const registry = createChatToolRegistry({
      fileSystemFor: () => fileSystem,
      testingEnabled: true,
      kernelClient: { evaluateModel: vi.fn() },
      geospec: { runTests: vi.fn() },
      images: { captureImages: vi.fn() },
      entryAdoption: latch,
    });
    const claims = (name: string, input: JsonValue = {}): readonly HostToolClaim[] =>
      registry
        .list()
        .find((tool) => tool.name === name)
        ?.claims?.(input) ?? [];
    return { latch, registry, claims };
  };
  const manifestClaim = { key: 'fs:tau.json' };
  const shared = [{ key: 'fs:', descendantPrefix: 'fs:', shared: true }];

  it.each(['evaluate_model', 'test_model'])(
    'adds an exclusive claim on tau.json to %s while the project may be entry-less',
    (name) => {
      const { latch, claims } = adoptingTools();
      expect(claims(name)).toStrictEqual([...shared, manifestClaim]);
      latch.settle('main.ts');
      expect(claims(name)).toStrictEqual(shared);
    },
  );

  it('leaves every other tool its own claims while the project may be entry-less', () => {
    const { claims } = adoptingTools();
    expect(claims('screenshot')).toStrictEqual(shared);
    expect(claims('read_file', { targetFile: 'tau.json' })).toStrictEqual([{ key: 'fs:tau.json', shared: true }]);
  });

  it.each<[string, string, JsonValue]>([
    ['an edit of tau.json', 'edit_file', { targetFile: 'tau.json', oldString: 'a', newString: 'b' }],
    ['a delete of the entry', 'delete_file', { targetFile: 'main.ts' }],
    ['a delete of a directory that holds the entry', 'delete_file', { targetFile: 'parts' }],
    ['a call whose input does not resolve', 'edit_file', { targetFile: '../outside.ts' }],
  ])('unsettles the latch when %s is admitted', (_name, tool, input) => {
    const { latch, claims } = adoptingTools();
    latch.settle(tool === 'delete_file' && isParts(input) ? 'parts/main.ts' : 'main.ts');
    claims(tool, input);
    expect(latch.mayAdopt()).toBe(true);
    expect(claims('evaluate_model')).toContainEqual(manifestClaim);
  });

  it.each<[string, string, JsonValue]>([
    ['an edit of the entry', 'edit_file', { targetFile: 'main.ts', oldString: 'a', newString: 'b' }],
    ['a write of another file', 'create_file', { targetFile: 'part.ts', content: '' }],
    ['a read of tau.json', 'read_file', { targetFile: 'tau.json' }],
    ['a verdict', 'evaluate_model', { targetFile: 'main.ts' }],
  ])('keeps the latch settled when %s is admitted', (_name, tool, input) => {
    const { latch, claims } = adoptingTools();
    latch.settle('main.ts');
    claims(tool, input);
    expect(latch.mayAdopt()).toBe(false);
  });

  it('unsettles the latch again when a call that can take the entry away has finished', async () => {
    const { latch, registry } = adoptingTools();
    /* A verdict written before the delete settles the latch while the delete still waits for it. */
    latch.settle('main.ts');
    await registry
      .invoke({
        toolCallId: 'call-1',
        toolName: 'delete_file',
        input: { targetFile: 'main.ts' },
        signal: AbortSignal.abort(),
      })
      .catch(() => undefined);
    expect(latch.mayAdopt()).toBe(true);
  });
});
