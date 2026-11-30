import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { brandedIdSignatureRule } from './branded-id-signature.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
  },
});

const source = 'packages/runtime/src/client/runtime-client.ts';

/**
 * @template {{ filename?: string }} T
 * @param {T[]} cases
 * @returns {T[]}
 */
const inSource = (cases) => cases.map((testCase) => ({ filename: source, ...testCase }));

describe('branded-id-signature', () => {
  it('requires an id in an exported signature to be typed with its kind', () => {
    ruleTester.run('branded-id-signature', brandedIdSignatureRule, {
      valid: inSource([
        {
          code: 'export type P = { componentIds: string[]; agentId: string; labelElementId: string };',
          name: 'E not-ids, plurals and DOM element ids',
        },
        {
          code: 'export function F() { const fieldId = useId(); } export type Props = { fieldId: string };',
          name: 'E a name bound to useId',
        },
        {
          code: 'export const f = useCb((rId: string) => rId);',
          name: 'a callback passed inside an exported initializer',
        },
        {
          code: 'export class C { private open(kId: string) {} #close(lId: string) {} private get mId(): string { return ""; } }',
          name: 'private and # methods and accessors',
        },
        {
          code: 'type Local = { aId: string }; export function f(o: Other): void {}',
          name: 'a local type no export reaches',
        },

        { code: 'export type Row = { projectId: ProjectId; routeId?: WorkingCopyId };' },
        { code: 'export const open = (chatId: ChatId): void => {};' },
        { code: 'type Local = { projectId: string };', name: 'not exported' },
        { code: 'export type Cut = { cutId: string };', options: [{ notIds: ['cutId'] }] },
        { code: 'export const label = (projectName: string): string => projectName;' },
        { code: 'export type Pane = { paneId: PaneId };', name: 'a closed-set alias' },
        // Beyond the blueprint's cases:
        {
          code: 'export function load(projects: string[]) { return projects.map((projectId: string) => projectId); }',
          name: "a callback inside an exported function's body",
        },
        {
          code: 'export function load() { type Local = { projectId: string }; const f = (chatId: string) => chatId; }',
          name: 'local declarations inside an exported body',
        },
        { code: 'function load(projectId: string) {}', name: 'a function that is not exported' },
        { code: 'export type Wire = { tool_call_id: string };', name: 'a third-party payload field' },
        {
          code: 'export class Store { private projectId: string; constructor(private readonly chatId: string) {} }',
          name: 'private members',
        },
        {
          code: 'export type Row = { projectIds: readonly ProjectId[]; hostId: number };',
          name: 'kinds and non-strings',
        },
        { code: 'export const load = ({ projectId }) => projectId;', name: 'no annotation' },
        { code: 'export const load = (projectId, chatId = "") => projectId;', name: 'unannotated parameters' },
        {
          code: 'export type Row = { projectId: string };',
          filename: 'packages/runtime/src/client/runtime-client.test.ts',
          name: 'a test',
        },
        {
          code: 'export type Row = { projectId: string };',
          filename: 'packages/runtime/src/generated/row.ts',
          name: 'generated code',
        },
        {
          code: 'export type Row = { projectId: string };',
          filename: 'packages/runtime/src/types/row.d.ts',
          name: 'a declaration file',
        },
      ]),
      invalid: inSource([
        {
          code: 'type Context = { chatId: string }; export const machine = setup({ types: { context: {} as Context } });',
          errors: [{ messageId: 'plainId' }],
          name: 'a local type an exported initializer names inside a call',
        },
        {
          code: 'export type T = { hostId: string & {} };',
          errors: [{ messageId: 'plainId' }],
          name: 'string & {} is a string',
        },
        // The review probes (packages/probe/src/sig.ts):
        {
          code: 'type Local = { aId: string }; type Deeper = { inner: Local }; export function f1(o: Deeper): void {}',
          errors: [{ messageId: 'plainId' }],
          name: 'S1 a local type an exported signature reaches',
        },
        {
          code: 'export function f2(...bIds: string[]): void {}',
          errors: [{ messageId: 'plainId' }],
          name: 'S2 a rest parameter',
        },
        {
          code: 'export default (cId: string) => cId;',
          errors: [{ messageId: 'plainId' }],
          name: 'S3 a default arrow',
        },
        { code: "export type T4 = { 'dId': string };", errors: [{ messageId: 'plainId' }], name: 'S4 a string key' },
        {
          code: 'export type T5 = { eIds: Set<string>; fIds: ReadonlyArray<string>; gIds: Readonly<string[]>; hIds: ReadonlySet<string> };',
          errors: [
            { messageId: 'plainId' },
            { messageId: 'plainId' },
            { messageId: 'plainId' },
            { messageId: 'plainId' },
          ],
          name: 'S5 sets and readonly arrays',
        },
        {
          code: 'export type T6 = { hId: string | ProjectId };',
          errors: [{ messageId: 'plainId' }],
          name: 'S6 a union that collapses to string',
        },
        {
          code: "export class C8 { get jId(): string { return ''; } accessor lId: string = ''; set nId(value: string) {} }",
          errors: [{ messageId: 'plainId' }, { messageId: 'plainId' }, { messageId: 'plainId' }],
          name: 'S8 getters, setters and accessors',
        },
        {
          code: 'export type T13 = { sId: String };',
          errors: [{ messageId: 'plainId' }],
          name: 'S13 the String wrapper',
        },

        { code: 'export type Row = { projectId: string };', errors: [{ messageId: 'plainId' }] },
        { code: 'export interface Run { runId?: string | undefined }', errors: [{ messageId: 'plainId' }] },
        { code: 'export function load(projectId: string) {}', errors: [{ messageId: 'plainId' }] },
        { code: 'export const drop = (ids: readonly string[]) => ids;', errors: [{ messageId: 'plainId' }] },
        // oxlint-disable-next-line no-template-curly-in-string -- TypeScript source holding a template literal type
        { code: 'export type Ref = { publicationId: `pub_${string}` };', errors: [{ messageId: 'plainId' }] },
        // Beyond the blueprint's cases:
        {
          code: 'export type Row = { chatIds: string[] };',
          errors: [{ message: '`chatIds` is an id: type it with its kind (`ChatId`), not `string[]`.' }],
          name: 'the message names the kind',
        },
        {
          code: 'export type Row = { id: string | null };',
          errors: [{ messageId: 'plainId', data: { name: 'id', type: 'string | null', suggestion: 'its kind' } }],
        },
        {
          code: 'type Row = { projectId: string }; export type { Row };',
          errors: [{ messageId: 'plainId' }],
          name: 'a later export list',
        },
        { code: 'const load = (projectId: string) => {}; export { load };', errors: [{ messageId: 'plainId' }] },
        { code: 'export default function load(projectId: string) {}', errors: [{ messageId: 'plainId' }] },
        {
          code: 'export class Store { projectId: string; constructor(readonly chatId: string) {} open(runId: string = "") {} }',
          errors: [{ messageId: 'plainId' }, { messageId: 'plainId' }, { messageId: 'plainId' }],
          name: 'class members, parameter properties and method parameters',
        },
        {
          code: 'export interface Client { open(projectId: string): void; on: (event: string, chatId: string) => void }',
          errors: [{ messageId: 'plainId' }, { messageId: 'plainId' }],
          name: 'method signatures and function types',
        },
        {
          code: 'export function open({ projectId }: { projectId: string }) {}',
          errors: [{ messageId: 'plainId' }],
          name: 'a destructured parameter',
        },
        {
          code: 'export type Row = { projectIds: Array<string>; hostIds?: ReadonlyArray<string> };',
          errors: [{ messageId: 'plainId' }, { messageId: 'plainId' }],
        },
        { code: 'export declare function load(hostID: string): void;', errors: [{ messageId: 'plainId' }] },
      ]),
    });
  });
});
