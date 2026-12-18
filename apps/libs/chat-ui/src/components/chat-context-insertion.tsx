import { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import type { GeometryComponentReference } from '@taucad/types';
import { formatCadReferenceToken } from '@taucad/chat/references';
import type { ChipType } from '#components/context-chip.js';

export type ChatContextReference = {
  id: string;
  label: string;
  chipType: ChipType;
  path?: string;
  referenceToken?: string;
  geometryReference?: GeometryComponentReference;
};

type ChatContextInsertionContextValue = {
  addContextReferences: (references: ChatContextReference[]) => void;
  /**
   * Make a composer the one that takes inserted references, until the returned function is called. The latest mounted
   * composer takes them; when it unregisters, the one registered before it takes them again (a chat in the part
   * gallery's side panel, over the chat lane's).
   */
  registerContextReferenceInserter: (inserter: (references: ChatContextReference[]) => void) => () => void;
};

const ChatContextInsertionContext = createContext<ChatContextInsertionContextValue | undefined>(undefined);

export function geometryReferenceToToken(reference: GeometryComponentReference): string {
  return formatCadReferenceToken({ path: reference.filePath, componentId: reference.componentId });
}

export function ChatContextInsertionProvider({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const insertersRef = useRef<Array<(references: ChatContextReference[]) => void>>([]);

  const registerContextReferenceInserter = useCallback((inserter: (references: ChatContextReference[]) => void) => {
    insertersRef.current = [...insertersRef.current, inserter];
    return () => {
      insertersRef.current = insertersRef.current.filter((registered) => registered !== inserter);
    };
  }, []);

  const addContextReferences = useCallback((references: ChatContextReference[]) => {
    insertersRef.current.at(-1)?.(references);
  }, []);

  const value = useMemo(
    () => ({ addContextReferences, registerContextReferenceInserter }),
    [addContextReferences, registerContextReferenceInserter],
  );

  return <ChatContextInsertionContext.Provider value={value}>{children}</ChatContextInsertionContext.Provider>;
}

export function useChatContextInsertion(): ChatContextInsertionContextValue {
  const context = useContext(ChatContextInsertionContext);
  if (!context) {
    return {
      addContextReferences: () => undefined,
      registerContextReferenceInserter: () => () => undefined,
    };
  }
  return context;
}
