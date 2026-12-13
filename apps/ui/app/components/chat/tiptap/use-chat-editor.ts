import { useState, useCallback, useRef, useMemo } from 'react';
import { useEditor } from '@tiptap/react';
import { Document } from '@tiptap/extension-document';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { HardBreak } from '@tiptap/extension-hard-break';
import { History } from '@tiptap/extension-history';
import { Placeholder } from '@tiptap/extension-placeholder';
import type { Editor, JSONContent } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { ChatRecord } from '@taucad/chat/schemas';
import {
  cadReferenceFromGeometryComponent,
  cadReferenceToken,
  geometryComponentReferenceSchema,
  maxCadReferences,
} from '@taucad/chat/references';
import type { CadReference } from '@taucad/chat/references';
import type { FileEntry } from '@taucad/types';
import type { FileTreeService } from '@taucad/fs-client/file-tree-service';
import type { ChipType } from '@taucad/chat-ui/components/context-chip';
import { buildPastedContent, invocationTokenRegex } from '@taucad/chat-ui/utils/at-reference.utils';
import type { PastedContentSegment } from '@taucad/chat-ui/utils/at-reference.utils';
import { ContextChipNode } from '@taucad/chat-surfaces/components/chat/context-chip-node';
import { SubmitOnEnter } from '@taucad/chat-ui/components/tiptap/submit-on-enter';
import { ChatInputDropHandler } from '@taucad/chat-ui/components/tiptap/chat-input-drop-handler';
import { ContextMention } from '@taucad/chat-ui/components/tiptap/context-suggestion';
import {
  SlashCommand,
  defaultCommands,
  getEnabledSlashCommandItems,
} from '@taucad/chat-ui/components/tiptap/slash-command-suggestion';
import { buildContextItemsFromSearch } from '@taucad/chat-ui/components/tiptap/context-suggestion.utils';
import { chatComposerPlaceholder } from '@taucad/chat-ui/components/chat-input-styles';
import { pageProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import type { ClipboardPasteEvent } from '@taucad/chat-ui/components/chat-paste-handler';
import type {
  ContextSuggestionItem,
  SlashCommandItem,
  SuggestionPopupState,
  SuggestionRenderCallbacks,
} from '@taucad/chat-ui/components/tiptap/suggestion-types';

export type ContextChip = {
  id: string;
  label: string;
  chipType: ChipType;
  path?: string;
  referenceToken?: string;
  geometryReference?: string;
};

export type ChatInputContent = {
  text: string;
  contextChips: ContextChip[];
};

/**
 * Convert resolved paste segments into a Tiptap JSON document.
 * Rehydrates chip segments as `contextChip` nodes and handles
 * newline boundaries by creating separate paragraphs.
 *
 * Always returns a JSON document so literal HTML-like text is never handed to
 * Tiptap's string parser as markup.
 */
export function buildEditorContentJson(segments: PastedContentSegment[]): JSONContent {
  const paragraphs: JSONContent[] = [];
  let currentContent: JSONContent[] = [];

  const flushParagraph = (): void => {
    paragraphs.push({
      type: 'paragraph',
      content: currentContent.length > 0 ? currentContent : undefined,
    });
    currentContent = [];
  };

  for (const segment of segments) {
    if (segment.type === 'text') {
      const lines = segment.value.split('\n');
      let isFirst = true;
      for (const line of lines) {
        if (!isFirst) {
          flushParagraph();
        }
        isFirst = false;
        if (line.length > 0) {
          currentContent.push({ type: 'text', text: line });
        }
      }
    } else {
      currentContent.push({
        type: 'contextChip',
        attrs: {
          id: segment.id,
          label: segment.label,
          chipType: segment.chipType,
          path: segment.path,
          referenceToken: segment.referenceToken,
          geometryReference: segment.geometryReference,
        },
      });
    }
  }

  flushParagraph();

  return { type: 'doc', content: paragraphs };
}

function walkChildren(node: JSONContent, visitor: (child: JSONContent) => void): void {
  if (node.content) {
    for (const child of node.content) {
      visitor(child);
    }
  }
}

/**
 * Forget the editor's undo history, keeping the document and selection it holds.
 *
 * One editor serves every chat's draft, and the history plugin records the content swap of a chat switch like any other
 * edit. Left alone, an undo in the chat the composer moved to reverts the swap, shows the previous chat's draft and
 * reports it as an edit, which saves it into this chat. A history is a draft's own, so it ends where the draft does:
 * the state is rebuilt from the same document with the same plugins, which starts every plugin state, the history
 * among them, afresh, and emits no update.
 *
 * @param editor - The composer's editor.
 */
export const forgetEditorHistory = (editor: Editor): void => {
  const { doc, selection, plugins } = editor.state;
  editor.view.updateState(EditorState.create({ doc, selection, plugins }));
};

/**
 * The structured references the composer's geometry chips hold (blueprint D6), in document order, without duplicates.
 * A chip whose stored reference does not parse contributes nothing; its token still names it in the text.
 */
export function cadReferencesOfChips(chips: readonly ContextChip[]): CadReference[] {
  const references = new Map<string, CadReference>();
  for (const chip of chips) {
    if (chip.geometryReference === undefined || references.size >= maxCadReferences) {
      continue;
    }
    let stored: unknown;
    try {
      stored = JSON.parse(chip.geometryReference);
    } catch {
      continue;
    }
    const parsed = geometryComponentReferenceSchema.safeParse(stored);
    if (!parsed.success) {
      continue;
    }
    const reference = cadReferenceFromGeometryComponent(parsed.data);
    references.set(cadReferenceToken(reference), reference);
  }
  return [...references.values()];
}

export function extractContent(editor: Editor): ChatInputContent {
  const editorDocument = editor.getJSON();
  const contextChips: ContextChip[] = [];
  const textParts: string[] = [];
  let paragraphCount = 0;

  function walk(node: JSONContent): void {
    if (node.type === 'contextChip') {
      const attributes = node.attrs as Record<string, string> | undefined;
      contextChips.push({
        id: attributes?.['id'] ?? '',
        label: attributes?.['label'] ?? '',
        chipType: (attributes?.['chipType'] as ChipType | undefined) ?? 'file',
        path: attributes?.['path'],
        referenceToken: attributes?.['referenceToken'],
        geometryReference: attributes?.['geometryReference'],
      });
      const chipPath = attributes?.['path'];
      const referenceToken = attributes?.['referenceToken'];
      textParts.push(referenceToken ?? (chipPath ? `@${chipPath}` : (attributes?.['label'] ?? '')));
      return;
    }
    if (node.type === 'text') {
      textParts.push(node.text ?? '');
      return;
    }
    if (node.type === 'hardBreak') {
      textParts.push('\n');
      return;
    }
    if (node.type === 'paragraph') {
      if (paragraphCount > 0) {
        textParts.push('\n');
      }
      paragraphCount++;
    }
    walkChildren(node, walk);
  }

  walk(editorDocument);

  return { text: textParts.join(''), contextChips };
}

export type UseChatEditorOptions = {
  onSubmit: () => void;
  onEscape?: () => void;
  onUpdate?: (content: ChatInputContent) => void;
  handleImagePaste?: (event: ClipboardPasteEvent) => boolean;
  treeService: FileTreeService | undefined;
  chats: ChatRecord[];
  actionItems?: ContextSuggestionItem[];
  slashCommandItems?: SlashCommandItem[];
  onSlashCommand?: (item: SlashCommandItem) => void;
  onContextAction?: (item: ContextSuggestionItem) => void;
  placeholder?: string;
  initialText?: string;
};

export type UseChatEditorReturn = {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Tiptap returns null for uninitialized editor
  editor: Editor | null;
  contextSuggestionState: SuggestionPopupState<ContextSuggestionItem> | undefined;
  slashCommandState: SuggestionPopupState<SlashCommandItem> | undefined;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  contextKeydownRef: React.RefObject<((event: KeyboardEvent) => boolean) | undefined>;
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React ref object
  slashKeydownRef: React.RefObject<((event: KeyboardEvent) => boolean) | undefined>;
  clearEditor: () => void;
};

/* oxlint-disable react/refs -- The `use no memo` boundary preserves Tiptap's long-lived editor callbacks while refs expose the latest React inputs. */
export function useChatEditor({
  onSubmit,
  onEscape,
  onUpdate,
  handleImagePaste,
  treeService,
  chats,
  actionItems,
  slashCommandItems,
  onSlashCommand,
  onContextAction,
  placeholder = chatComposerPlaceholder,
  initialText,
}: UseChatEditorOptions): UseChatEditorReturn {
  'use no memo';

  const [contextSuggestionState, setContextSuggestionState] = useState<
    SuggestionPopupState<ContextSuggestionItem> | undefined
  >(undefined);
  const [slashCommandState, setSlashCommandState] = useState<SuggestionPopupState<SlashCommandItem> | undefined>(
    undefined,
  );
  const contextKeydownRef = useRef<((event: KeyboardEvent) => boolean) | undefined>(undefined);
  const slashKeydownRef = useRef<((event: KeyboardEvent) => boolean) | undefined>(undefined);

  const treeServiceRef = useRef(treeService);
  treeServiceRef.current = treeService;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const actionItemsRef = useRef(actionItems);
  actionItemsRef.current = actionItems;
  const slashCommandItemsRef = useRef(slashCommandItems);
  slashCommandItemsRef.current = slashCommandItems;
  const knownItemsCacheRef = useRef<{ items?: SlashCommandItem[]; byToken: ReadonlyMap<string, SlashCommandItem> }>({
    byToken: new Map(),
  });
  /** Enabled agent items keyed by their exact invocation token (`/brep-design`, `$imagegen`). */
  const getKnownItems = useCallback((): ReadonlyMap<string, SlashCommandItem> => {
    const cache = knownItemsCacheRef.current;
    if (cache.items !== slashCommandItemsRef.current) {
      cache.items = slashCommandItemsRef.current;
      cache.byToken = new Map(getEnabledSlashCommandItems(cache.items ?? []).map((item) => [item.label, item]));
    }
    return cache.byToken;
  }, []);
  const onContextActionRef = useRef(onContextAction);
  onContextActionRef.current = onContextAction;
  const onSlashCommandRef = useRef(onSlashCommand);
  onSlashCommandRef.current = onSlashCommand;

  const contextRenderCallbacks = useMemo<SuggestionRenderCallbacks<ContextSuggestionItem>>(
    () => ({
      onStateChange: setContextSuggestionState,
      keydownHandlerRef: contextKeydownRef,
    }),
    [],
  );

  const slashRenderCallbacks = useMemo<SuggestionRenderCallbacks<SlashCommandItem>>(
    () => ({
      onStateChange: setSlashCommandState,
      keydownHandlerRef: slashKeydownRef,
    }),
    [],
  );

  const getContextItems = useCallback(async (query: string): Promise<ContextSuggestionItem[]> => {
    const service = treeServiceRef.current;
    if (!service) {
      return buildContextItemsFromSearch({
        fileEntries: [],
        chats: chatsRef.current,
        actionItems: actionItemsRef.current,
      });
    }
    const fileEntries = await service.searchFilesDebounced(query, { maxResults: 20, caller: 'chat-mention' });
    return buildContextItemsFromSearch({
      fileEntries,
      chats: chatsRef.current,
      actionItems: actionItemsRef.current,
    });
  }, []);

  const handleContextAction = useCallback((item: ContextSuggestionItem) => {
    onContextActionRef.current?.(item);
  }, []);

  const handleSlashCommand = useCallback((item: SlashCommandItem) => {
    onSlashCommandRef.current?.(item);
  }, []);

  const getSlashCommandItems = useCallback((query: string): SlashCommandItem[] => {
    const all = getEnabledSlashCommandItems([...(slashCommandItemsRef.current ?? []), ...defaultCommands]);
    if (!query) {
      return all;
    }
    const q = query.toLowerCase();
    return all.filter((item) => item.label.toLowerCase().includes(q) || item.description.toLowerCase().includes(q));
  }, []);

  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const handleImagePasteRef = useRef(handleImagePaste);
  handleImagePasteRef.current = handleImagePaste;

  // Local measurement only: from this composer's first render to its editor's creation, once per composer instance.
  const [composerMountSpan] = useState(() => pageProjectOpenPerformance().begin('composer.mount'));
  const editor = useEditor({
    // The base rules live in app/styles/tiptap-base.css: an injected <style> added on mount and removed on unmount
    // re-resolves every element's style on WebKit.
    // eslint-disable-next-line @typescript-eslint/naming-convention -- tiptap's option name.
    injectCSS: false,
    content: initialText === undefined ? undefined : buildEditorContentJson([{ type: 'text', value: initialText }]),
    extensions: [
      Document,
      Paragraph,
      Text,
      HardBreak,
      History,
      Placeholder.configure({ placeholder }),
      ContextChipNode,
      ChatInputDropHandler,
      SubmitOnEnter.configure({
        onSubmit: () => {
          onSubmitRef.current();
        },
        onEscape: () => {
          onEscapeRef.current?.();
        },
      }),
      ContextMention.configure({
        getItems: getContextItems,
        renderCallbacks: contextRenderCallbacks,
        onAction: handleContextAction,
      }),
      SlashCommand.configure({
        getItems: getSlashCommandItems,
        getKnownItems,
        renderCallbacks: slashRenderCallbacks,
        onCommand: handleSlashCommand,
      }),
    ],
    editorProps: {
      attributes: {
        class: 'outline-none',
        // An editable div only takes a name through a role; Shift+Enter adds lines.
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': placeholder,
      },
      handlePaste: (_view: EditorView, event: ClipboardEvent) => {
        const imagePasteEvent: ClipboardPasteEvent = {
          clipboardData: event.clipboardData ?? undefined,
          preventDefault: () => {
            event.preventDefault();
          },
        };
        if (handleImagePasteRef.current?.(imagePasteEvent)) {
          return true;
        }

        const text = event.clipboardData?.getData('text/plain');
        if (!text) {
          return false;
        }

        const hasAtRef = text.includes('@');
        const hasInvocation = new RegExp(invocationTokenRegex.source).test(text);
        if (!hasAtRef && !hasInvocation) {
          return false;
        }

        const lazyTree: Map<string, FileEntry> =
          treeServiceRef.current?.getTreeSnapshot() ?? new Map<string, FileEntry>();
        const segments = buildPastedContent(text, {
          fileTree: lazyTree,
          chats: chatsRef.current,
          knownTokens: new Set(getKnownItems().keys()),
        });
        const json = buildEditorContentJson(segments);

        const { schema } = _view.state;
        if (!schema.nodes['contextChip']) {
          return false;
        }

        const pastedDocument = schema.nodeFromJSON(json);
        _view.dispatch(_view.state.tr.replaceSelection(new Slice(pastedDocument.content, 1, 1)));

        return true;
      },
      handleKeyDown: (_view, event) => {
        const suggestionHandler = contextKeydownRef.current ?? slashKeydownRef.current;
        if (!suggestionHandler) {
          return false;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Enter' || event.key === 'Escape') {
          return suggestionHandler(event);
        }
        return false;
      },
    },
    onCreate: () => {
      composerMountSpan.finish('ok');
    },
    onUpdate: ({ editor: updatedEditor }) => {
      onUpdateRef.current?.(extractContent(updatedEditor));
    },
  });

  const clearEditor = useCallback(() => {
    editor.commands.clearContent();
  }, [editor]);

  // Catalog settlement is external to Tiptap transactions; derive the open menu without mirroring it in state.
  const popupItems = slashCommandState === undefined ? [] : getSlashCommandItems(slashCommandState.query);
  const triggerPosition = editor.state.selection.from - (slashCommandState?.query.length ?? 0) - 1;
  const trigger = triggerPosition < 0 ? '' : editor.state.doc.textBetween(triggerPosition, triggerPosition + 1);
  const currentSlashCommandState =
    slashCommandState === undefined
      ? undefined
      : {
          ...slashCommandState,
          items: trigger === '$' ? popupItems.filter((item) => item.label.startsWith('$')) : popupItems,
        };

  return {
    editor,
    contextSuggestionState,
    slashCommandState: currentSlashCommandState,
    contextKeydownRef,
    slashKeydownRef,
    clearEditor,
  };
}
/* oxlint-enable react/refs */
