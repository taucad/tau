import { ListTodo } from 'lucide-react';
import type { UIMessagePart } from 'ai';
import type { ToolName } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import type { AdmittedDynamicToolPart, AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ChatMessageToolWebSearch } from '#routes/w.$workspace.$project/chat-message-tool-web-search.js';
import { ChatMessageToolWebBrowser } from '#routes/w.$workspace.$project/chat-message-tool-web-browser.js';
import { ChatMessageToolFileEdit } from '#routes/w.$workspace.$project/chat-message-tool-edit-file.js';
import { ChatMessageToolTestModel } from '#routes/w.$workspace.$project/chat-message-tool-test-model.js';
import { ChatMessageToolUseSkill } from '#routes/w.$workspace.$project/chat-message-tool-use-skill.js';
import { ChatMessageToolReadFile } from '#routes/w.$workspace.$project/chat-message-tool-read-file.js';
import { ChatMessageToolListDirectory } from '#routes/w.$workspace.$project/chat-message-tool-list-directory.js';
import { ChatMessageToolCreateFile } from '#routes/w.$workspace.$project/chat-message-tool-create-file.js';
import { ChatMessageToolDeleteFile } from '#routes/w.$workspace.$project/chat-message-tool-delete-file.js';
import { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';
import { ChatMessageToolGlobSearch } from '#routes/w.$workspace.$project/chat-message-tool-glob-search.js';
import { ChatMessageToolGetKernelResult } from '#routes/w.$workspace.$project/chat-message-tool-get-kernel-result.js';
import { ChatMessageToolScreenshot } from '#routes/w.$workspace.$project/chat-message-tool-screenshot.js';
import { ChatMessageToolRevisions } from '#routes/w.$workspace.$project/chat-message-tool-revisions.js';
import { ChatMessageToolExportGeometry } from '#routes/w.$workspace.$project/chat-message-tool-export-geometry.js';
import { ChatMessageToolInstallPackages } from '#routes/w.$workspace.$project/chat-message-tool-install-packages.js';
import { ChatMessageToolShell } from '#routes/w.$workspace.$project/chat-message-tool-shell.js';
import { ChatMessageToolArrangeWorkbench } from '#routes/w.$workspace.$project/chat-message-tool-arrange-workbench.js';
import { ChatMessageToolRequestJob } from '#routes/w.$workspace.$project/chat-message-tool-request-job.js';
import { ChatMessageToolExternal } from '#routes/w.$workspace.$project/chat-message-tool-external.js';
import {
  ChatMessageToolAskQuestions,
  ChatMessageToolExternalOrQuestion,
} from '#routes/w.$workspace.$project/chat-message-tool-ask-questions.js';
import { ChatMessagePartUnknown } from '#routes/w.$workspace.$project/chat-message-tool-unknown.js';

/*
 * The seam's renderer map (chat tool part isolation blueprint R4, "The seam"): the one place a tool card is mounted
 * from. Every registered tool has exactly one entry (TPI-6): a new `uiMessageTools` key fails typecheck here until it
 * has one, and T-REGISTRY holds the keys equal to the registry's. A card takes only an `AdmittedToolPart`, which only the
 * gate (`admitToolPart`) produces, and `ChatMessage` mounts it inside `ChatPart`; T-SEAM fails a `chat-message-tool-*`
 * card imported anywhere else. See the `adding-tools` skill, steps 15 and 22.
 */

/** A registered tool's card: it reads the part the gate admitted for that tool. */
export type ToolPartRenderer<K extends ToolName> = (props: { readonly part: AdmittedToolPart<K> }) => React.ReactNode;

/** One renderer per registered tool. */
export type ToolPartRenderers = { readonly [K in ToolName]: ToolPartRenderer<K> };

/** Tau's own tools without a bespoke card: the generic card shows them under their own name. */
type GenericToolName =
  | typeof toolName.getParameters
  | typeof toolName.applyParameterOperation
  | typeof toolName.listMachines
  | typeof toolName.getMachine
  | typeof toolName.machineAction
  | typeof toolName.stopMachine
  | typeof toolName.getPrintProfiles
  | typeof toolName.checkJob;

/** A part of one of those tools: whichever tool it is, the generic card reads the same fields. */
type GenericToolPart = { readonly [K in GenericToolName]: AdmittedToolPart<K> }[GenericToolName];

/**
 * The generic external card for a tool of Tau's own that has no bespoke card, under the tool's own name.
 *
 * @param name - The tool.
 * @returns Its renderer.
 */
const genericToolRenderer = (
  name: GenericToolName,
): ((props: { readonly part: GenericToolPart }) => React.JSX.Element) =>
  function GenericToolRenderer({ part }: { readonly part: GenericToolPart }): React.JSX.Element {
    return <ChatMessageToolExternal part={{ ...part, type: 'dynamic-tool', toolName: name }} />;
  };

/**
 * A task-list update. The chat's latest list is drawn as the task card by its group, and every other update draws no
 * row; a part the gate could not read reaches here as its failed step, so the reader still sees it.
 *
 * @param props - The admitted `update_todos` part.
 * @returns The failed step, or nothing.
 */
function TaskListUpdateRenderer({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.updateTodos>;
}): React.JSX.Element | undefined {
  return part.state === 'output-error' ? (
    <ChatToolError errorText={part.errorText} icon={ListTodo} noun='task list update' />
  ) : undefined;
}

/** Every registered tool's card, by name. */
export const toolPartRenderers = {
  [toolName.webSearch]: ChatMessageToolWebSearch,
  [toolName.webBrowser]: ChatMessageToolWebBrowser,
  [toolName.testModel]: ChatMessageToolTestModel,
  [toolName.useSkill]: ChatMessageToolUseSkill,
  [toolName.readFile]: ChatMessageToolReadFile,
  [toolName.editFile]: ChatMessageToolFileEdit,
  [toolName.arrangeWorkbench]: ChatMessageToolArrangeWorkbench,
  [toolName.listDirectory]: ChatMessageToolListDirectory,
  [toolName.createFile]: ChatMessageToolCreateFile,
  [toolName.deleteFile]: ChatMessageToolDeleteFile,
  [toolName.grep]: ChatMessageToolGrep,
  [toolName.globSearch]: ChatMessageToolGlobSearch,
  [toolName.evaluateModel]: ChatMessageToolGetKernelResult,
  [toolName.exportModel]: ChatMessageToolExportGeometry,
  [toolName.screenshot]: ChatMessageToolScreenshot,
  [toolName.history]: ChatMessageToolRevisions,
  [toolName.updateTodos]: TaskListUpdateRenderer,
  [toolName.askQuestions]: ChatMessageToolAskQuestions,
  [toolName.installPackages]: ChatMessageToolInstallPackages,
  [toolName.requestJob]: ChatMessageToolRequestJob,
  [toolName.shell]: ChatMessageToolShell,
  /* The machine tools other than `request_job` read, check or act on what the job card and the Print pane already
   * show, so the generic card is enough; the pane's History records every action and stop with how the machine
   * confirmed it. */
  [toolName.getParameters]: genericToolRenderer(toolName.getParameters),
  [toolName.applyParameterOperation]: genericToolRenderer(toolName.applyParameterOperation),
  [toolName.listMachines]: genericToolRenderer(toolName.listMachines),
  [toolName.getMachine]: genericToolRenderer(toolName.getMachine),
  [toolName.machineAction]: genericToolRenderer(toolName.machineAction),
  [toolName.stopMachine]: genericToolRenderer(toolName.stopMachine),
  [toolName.getPrintProfiles]: genericToolRenderer(toolName.getPrintProfiles),
  [toolName.checkJob]: genericToolRenderer(toolName.checkJob),
} satisfies ToolPartRenderers;

/**
 * The card for a dynamic part: an external agent's tool, an MCP tool Tau does not show natively, or a retired tool.
 * An external agent's question shows as its question card; every other call as the generic external card.
 */
export const dynamicToolPartRenderer: (props: { readonly part: AdmittedDynamicToolPart }) => React.ReactNode =
  ChatMessageToolExternalOrQuestion;

/** A part of a type Tau does not know, shown as such so the record is never silently dropped. */
export const unknownPartRenderer: (props: { readonly part: UIMessagePart<never, never> }) => React.ReactNode =
  ChatMessagePartUnknown;
