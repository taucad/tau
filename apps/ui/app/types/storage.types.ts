import type { EditorState, EditorStateInput } from '@taucad/ui-core/types/editor.types';
import type {
  ProjectLibraryState,
  ProjectLibraryLocatorUpdate,
} from '@taucad/project-library/types/project-library.types';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { AppUiPreferences } from '@taucad/project-library/types/project-library-io.types';

/**
 * Persistent storage contract for project-local library state and editor state.
 *
 * Chats are *not* here: a chat is files in its project (`ChatStorage` in `@taucad/project-library/types/chat-storage.types`).
 *
 * Implementors MUST honour the atomic read-modify-write rules captured in
 * `docs/policy/storage-policy.md`: a mutation performs `get → merge → put`
 * inside a single transaction (or equivalent isolation primitive), and
 * concurrent callers for the same id must not lose writes.
 */
export type StorageProvider = {
  // ---------------------------------------------------------------------------
  // Application UI preference operations
  // ---------------------------------------------------------------------------
  getAppUiPreferences(): Promise<AppUiPreferences>;
  setProjectDisclosure(
    workingCopyId: WorkingCopyId,
    expanded: boolean | undefined,
  ): Promise<AppUiPreferences | undefined>;

  // ---------------------------------------------------------------------------
  // Project-library operations: one row per working copy (project identity blueprint, audit row 14)
  // ---------------------------------------------------------------------------
  createProjectLibraryState(state: ProjectLibraryState): Promise<ProjectLibraryState>;
  createProjectLibraryStates(states: readonly ProjectLibraryState[]): Promise<ProjectLibraryState[]>;
  getProjectLibraryState(workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined>;
  getProjectLibraryStates(workingCopyIds?: readonly WorkingCopyId[]): Promise<ProjectLibraryState[]>;
  setProjectLibraryLocators(updates: readonly ProjectLibraryLocatorUpdate[]): Promise<number>;
  setProjectLibraryProjectId(
    workingCopyId: WorkingCopyId,
    projectId: ProjectId,
  ): Promise<ProjectLibraryState | undefined>;
  touchProjectActivity(workingCopyId: WorkingCopyId, activityAt?: number): Promise<ProjectLibraryState | undefined>;
  setGeoSpecCandidateConsent(workingCopyId: WorkingCopyId, enabled: boolean): Promise<ProjectLibraryState | undefined>;
  trashProject(workingCopyId: WorkingCopyId, deletedAt?: number): Promise<ProjectLibraryState | undefined>;
  restoreProject(workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined>;
  deleteProjectLibraryState(workingCopyId: WorkingCopyId): Promise<void>;

  // ---------------------------------------------------------------------------
  // Editor state operations: one layout per working copy (audit row 13)
  // ---------------------------------------------------------------------------
  getEditorState(workingCopyId: WorkingCopyId): Promise<EditorState | undefined>;
  updateEditorState(editorState: EditorStateInput): Promise<EditorState>;
  deleteEditorState(workingCopyId: WorkingCopyId): Promise<void>;
};
