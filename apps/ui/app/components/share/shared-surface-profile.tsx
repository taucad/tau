/**
 * The shared pages' phone surfaces (Mobile UI Policy, Rule 14): the owned preview and a shared project mount the
 * project page's phone shell with this profile. The bar holds Model, Parameters and All; All lists Model tree,
 * Kinematics, Files, Export and Details. A file opened from Files shows in the read-only Editor. The pages have no chat
 * and change nothing in the project, so every body here is its desktop shared Workbench pane's read-only form.
 */
import type { MobilePanelId } from '@taucad/ui-core/constants/editor.constants';
import { lazyCode } from '@taucad/ui-core/lib/lazy-code';
import { MobilePane } from '#routes/w.$workspace.$project/mobile-workbench-shell.js';
import type { MobileSurfaceProfile } from '#routes/w.$workspace.$project/mobile-workbench-shell.js';

/* Each body is its own chunk, loaded when its surface first opens, as on the project page. */
const ChatFileTree = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-file-tree.js');
  return { default: module.ChatFileTree };
});
const ChatParameters = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-parameters.js');
  return { default: module.ChatParameters };
});
const ChatEditorLayout = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-editor-layout.js');
  return { default: module.ChatEditorLayout };
});
const ChatDetails = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-details.js');
  return { default: module.ChatDetails };
});
const ChatConverter = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-converter.js');
  return { default: module.ChatConverter };
});
const ModelPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-explorer.js');
  return { default: module.ModelPanelBody };
});
const KinematicsPanelBody = lazyCode(async () => {
  const module = await import('#routes/w.$workspace.$project/chat-kinematics.js');
  return { default: module.KinematicsPanelBody };
});

/** A shared page's surface; one the page does not offer has no body. */
function SharedSurface({ id }: { readonly id: MobilePanelId }): React.ReactNode {
  switch (id) {
    case 'parameters': {
      return <ChatParameters />;
    }
    case 'files': {
      return <ChatFileTree isReadOnly />;
    }
    case 'editor': {
      return <ChatEditorLayout profile='shared' />;
    }
    case 'details': {
      return <ChatDetails isReadOnly />;
    }
    case 'converter': {
      return <ChatConverter downloadOnly />;
    }
    case 'model-tree': {
      return (
        <MobilePane id={id}>
          <ModelPanelBody />
        </MobilePane>
      );
    }
    case 'kinematics': {
      return (
        <MobilePane id={id}>
          <KinematicsPanelBody />
        </MobilePane>
      );
    }
    default: {
      return null;
    }
  }
}

/**
 * The surfaces `SharedSurface` renders, the editor included (Files opens it); with the Model view, the only ones a shared
 * page's drawer shows. A surface the project page opens on its own (the chat, for `?archivedChats=1`) reads as the model.
 */
export const sharedSurfaceIds: ReadonlySet<MobilePanelId> = new Set<MobilePanelId>([
  'parameters',
  'files',
  'editor',
  'details',
  'converter',
  'model-tree',
  'kinematics',
]);

/** The shared pages' phone shell: Model, Parameters and All on the bar, with no chat. */
export const sharedSurfaceProfile: MobileSurfaceProfile = {
  destinations: ['model', 'parameters', 'all'],
  surfaceGroups: [
    { label: 'Design', surfaces: ['model-tree', 'kinematics'] },
    { label: 'Project', surfaces: ['files', 'converter', 'details'] },
  ],
  Surface: SharedSurface,
  sheetTitle: 'Project workbench',
  sheetDescription: 'Inspect parameters, files, exports, and details.',
};
