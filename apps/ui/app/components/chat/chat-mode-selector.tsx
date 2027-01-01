import { FileText, Hand, ShieldAlert, ShieldCheck, ShieldX, SlidersHorizontal } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { useTauPermissionMode } from '#components/chat/chat-permission-mode-control.js';
import type {
  ComposerPermissionOption,
  ComposerPermissionState,
} from '#components/chat/chat-permission-mode-control.js';
import { configOptionOf, configValues } from '#components/chat/use-agent-config.js';
import type { AgentConfig } from '#components/chat/use-agent-config.js';

export const toggleModeKeyCombination = {
  key: '.',
  modKey: true,
} satisfies KeyCombination;

/**
 * Glyphs for the permission modes the pinned adapters report, keyed by the
 * protocol's mode ids (Q8); anything else gets the generic glyph. Colour
 * belongs to the glyph: plan reads as a feature, full access as a warning.
 */
const modeGlyphs: Readonly<Record<string, { readonly icon: LucideIcon; readonly tone?: string }>> = {
  default: { icon: Hand },
  acceptEdits: { icon: ShieldCheck },
  plan: { icon: FileText, tone: 'text-feature' },
  dontAsk: { icon: ShieldX },
  bypassPermissions: { icon: ShieldAlert, tone: 'text-warning' },
  'read-only': { icon: Hand },
  'workspace-write': { icon: ShieldCheck },
  agent: { icon: ShieldCheck },
  'agent-full-access': { icon: ShieldAlert, tone: 'text-warning' },
};

const glyphOf = (id: string): { readonly icon: LucideIcon; readonly tone?: string } =>
  modeGlyphs[id] ?? { icon: SlidersHorizontal };

/**
 * The chat's permission mode, which the + menu's Permission row shows and sets (OP5): it left the composer bar at
 * every width. An external agent's own modes, where it reports them, and ⌘. steps to the next one; otherwise the Tau
 * agent's desktop mode (Ask or Bypass, W9), which ⌘. never steps, because Bypass needs its confirmation. An agent
 * that reports none has no Permission row.
 *
 * @param input - The agent's config, where focus returns after a confirmation, and whether ⌘. is this composer's.
 * @returns The mode, if any, and the confirmation dialog to render beside the bar.
 *
 * @public
 */
export function useComposerPermission({
  agentConfig,
  focusEditor,
  enableShortcut = true,
}: {
  readonly agentConfig: AgentConfig;
  readonly focusEditor: () => void;
  readonly enableShortcut?: boolean | (() => boolean);
}): ComposerPermissionState {
  const tau = useTauPermissionMode(focusEditor);
  const option = configOptionOf(agentConfig, 'mode');
  const values = option ? configValues(option) : [];
  const currentId = option ? String(agentConfig.valueOf(option)) : undefined;
  const currentIndex = values.findIndex((value) => value.value === currentId);
  const options: ComposerPermissionOption[] = values.map((value) => ({
    value: value.value,
    name: value.name,
    ...(value.description ? { description: value.description } : {}),
    ...glyphOf(value.value),
  }));
  const current = options[currentIndex];

  const step = (): void => {
    const next = values[(currentIndex + 1) % values.length];
    if (option && next) {
      agentConfig.select(option.id, next.value);
    }
  };
  useKeybinding(toggleModeKeyCombination, step, {
    enabled: () => values.length > 1 && (typeof enableShortcut === 'function' ? enableShortcut() : enableShortcut),
  });

  if (!option || !current) {
    return tau;
  }
  return {
    permission: {
      current,
      options,
      select: (value) => {
        agentConfig.select(option.id, value);
        return 'applied';
      },
    },
    confirmation: tau.confirmation,
  };
}
