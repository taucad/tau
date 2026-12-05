import * as React from 'react';
import * as DesignSystemSidebar from '@taucad/ui/components/sidebar';
import { Button } from '@taucad/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { PanelLeft } from 'lucide-react';
import { useLocation } from 'react-router';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { usePlatform } from '@taucad/ui/hooks/use-platform';
import { sidebarDefaultOpen } from '@taucad/ui-core/constants/sidebar.constants';
import { useClientFact, writeClientFacts } from '#lib/client-facts.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { formatKeyCombination } from '@taucad/ui/utils/keys';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';

const {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider: DesignSystemSidebarProvider,
  SidebarRail,
  SidebarSeparator,
  useSidebar: useDesignSystemSidebar,
} = DesignSystemSidebar;

const sidebarToggleKeyCombo = {
  key: 'b',
  modKey: true,
} as const satisfies KeyCombination;

const useSidebar = useDesignSystemSidebar;

const MobileSidebarRouteReset = () => {
  const { isMobile, setOpenMobile } = useSidebar();
  React.useEffect(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
  }, [isMobile, setOpenMobile]);

  return null;
};

const SidebarBehavior = () => {
  const { toggleSidebar } = useSidebar();
  const { key } = useLocation();

  useKeybinding(sidebarToggleKeyCombo, toggleSidebar, {
    preventDefault: true,
    stopPropagation: true,
    // The phone sidebar sheet is a dialog; its own toggle still closes it.
    allowedScopes: ['sidebar'],
  });

  return <MobileSidebarRouteReset key={key} />;
};

/**
 * The application shell's sidebar state. The open preference is a client fact (`#lib/client-facts`): the server and
 * the hydrating render draw the default, open, and the head script's `data-sidebar-closed` on `<html>` closes it in
 * CSS before first paint (the `sidebar-closed:` variant and `application-shell.css`), so a closed sidebar paints
 * closed and React's render right after hydration matches it.
 */
const SidebarProvider = ({
  onOpenChange: setOpenProperty,
  children,
  ...properties
}: React.ComponentProps<'div'> & {
  readonly onOpenChange?: (open: boolean) => void;
}): React.JSX.Element => {
  const open = useClientFact('sidebarOpen') ?? sidebarDefaultOpen;
  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (setOpenProperty) {
        setOpenProperty(nextOpen);
        return;
      }

      writeClientFacts({ sidebarOpen: nextOpen });
    },
    [setOpenProperty],
  );

  return (
    <DesignSystemSidebarProvider {...properties} open={open} onOpenChange={setOpen} keyboardShortcutKey=''>
      <SidebarBehavior />
      {children}
    </DesignSystemSidebarProvider>
  );
};

/**
 * The Open sidebar glyph, chosen by viewport (OP13): on a phone the two-stroke glyph with the shorter lower stroke, from
 * `md` up today's panel icon. Both are drawn and one is hidden by width, so the server's render is already right.
 *
 * @param props - The glyph's classes.
 * @returns The two glyphs.
 */
const SidebarTriggerIcon = ({ className }: { readonly className?: string }): React.JSX.Element => (
  <>
    <SvgIcon
      aria-hidden
      id='sidebar-open'
      data-slot='sidebar-phone-icon'
      className={cn('size-5 md:hidden', className)}
    />
    <PanelLeft aria-hidden data-slot='sidebar-panel-icon' className={cn('size-3.5 max-md:hidden', className)} />
  </>
);

const SidebarTrigger = ({
  className,
  onClick,
  onKeyDown,
  onSidebarResize,
  children,
  ...properties
}: React.ComponentProps<typeof Button> & {
  readonly onSidebarResize?: (direction: 'narrower' | 'wider') => void;
}): React.JSX.Element => {
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar();
  const isOpen = isMobile ? openMobile : open;
  const platform = usePlatform();
  /* On phones the sidebar is a sheet: the control opens it from a page, and inside the sheet it closes it. */
  const label = isMobile ? (isOpen ? 'Close sidebar' : 'Open sidebar') : 'Toggle Sidebar';

  const button = (
    <Button
      data-sidebar='trigger'
      data-slot='sidebar-trigger'
      data-open={isOpen}
      type='button'
      variant='ghost'
      size='icon-sm'
      className={cn(
        'shrink-0 rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground',
        className,
      )}
      aria-controls={isMobile ? undefined : 'app-sidebar'}
      aria-expanded={isOpen}
      aria-keyshortcuts={onSidebarResize ? 'ArrowLeft ArrowRight' : undefined}
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || !isOpen || !onSidebarResize) {
          return;
        }

        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          onSidebarResize('narrower');
          return;
        }

        if (event.key === 'ArrowRight') {
          event.preventDefault();
          onSidebarResize('wider');
        }
      }}
      {...properties}
    >
      {children ?? <SidebarTriggerIcon />}
      {/* The trigger owns its name. Hidden text rather than aria-label keeps a visible project name in it. */}
      <span className='sr-only'>{label}</span>
    </Button>
  );

  /* A phone has no hover, and focus comes back here when the sidebar closes: no tooltip to raise. */
  if (isMobile) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>
        Sidebar{' '}
        <KeyShortcut className='ml-1' variant='tooltip'>
          {formatKeyCombination(sidebarToggleKeyCombo, platform)}
        </KeyShortcut>
      </TooltipContent>
    </Tooltip>
  );
};

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  SidebarTriggerIcon,
  useSidebar,
};
