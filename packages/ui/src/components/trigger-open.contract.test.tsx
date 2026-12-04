import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '#components/accordion.js';
import { Button, buttonVariants } from '#components/button.js';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '#components/collapsible.js';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import { Command, CommandInput, CommandList } from '#components/command.js';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '#components/context-menu.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '#components/dialog.js';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from '#components/drawer.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu.js';
import { nestedActionVariants } from '#components/nested-action.variants.js';
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuList,
  NavigationMenuTrigger,
} from '#components/navigation-menu.js';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select.js';
import { selectControlVariants } from '#components/select.variants.js';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from '#components/sidebar.js';
import { toggleVariants } from '#components/toggle.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '#components/tooltip.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

/*
 * Rule 8's contract: the `trigger-open` variant in `tokens.css` matches every trigger primitive while its surface is
 * open, and nothing that only expands. The selector is read from the variant itself, so the test and the CSS cannot
 * drift apart.
 */
const tokenStyles = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8');
const variant = /@custom-variant trigger-open \((&[^;]+)\);/.exec(tokenStyles)?.[1];
const triggerOpen = variant!.replace(/^&/, '*');

const isOpen = (element: Element): boolean => element.matches(triggerOpen);

beforeAll(() => {
  // Cmdk and Radix Select scroll the selected row into view; jsdom does not ship `scrollIntoView`.
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
});

const onPhone = (children: React.ReactNode): React.JSX.Element => (
  <ResponsiveSurfaceProvider isMobile container={undefined}>
    {children}
  </ResponsiveSurfaceProvider>
);

const items = [{ name: 'Models', items: ['Fast', 'Deep'] }];

function Picker({ isOpen: open }: { readonly isOpen: boolean }): React.JSX.Element {
  return (
    <ComboBoxResponsive
      groupedItems={items}
      renderLabel={(item: string) => item}
      getValue={(item: string) => item}
      title='Model'
      description='Pick a model'
      isOpen={open}
    >
      <Button variant='ghost' data-trigger>
        Model
      </Button>
    </ComboBoxResponsive>
  );
}

type Form = Readonly<{ name: string; render: (open: boolean) => React.JSX.Element }>;

const triggers: readonly Form[] = [
  {
    name: 'DropdownMenuTrigger, as a menu',
    render: (open) => (
      <DropdownMenu open={open}>
        <DropdownMenuTrigger asChild>
          <Button variant='ghost' data-trigger>
            Trigger
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Rename</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ),
  },
  {
    name: 'DropdownMenuTrigger, as a responsive drawer',
    render: (open) =>
      onPhone(
        <DropdownMenu isResponsive open={open}>
          <DropdownMenuTrigger asChild>
            <Button variant='ghost' data-trigger>
              Trigger
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Actions'>
            <DropdownMenuItem>Rename</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      ),
  },
  {
    name: 'PopoverTrigger',
    render: (open) => (
      <Popover open={open}>
        <PopoverTrigger asChild>
          <Button variant='ghost' data-trigger>
            Trigger
          </Button>
        </PopoverTrigger>
        <PopoverContent>Body</PopoverContent>
      </Popover>
    ),
  },
  {
    name: 'DrawerTrigger',
    render: (open) => (
      <Drawer open={open}>
        <DrawerTrigger asChild>
          <Button variant='ghost' data-trigger>
            Trigger
          </Button>
        </DrawerTrigger>
        <DrawerContent>
          <DrawerTitle>Sheet</DrawerTitle>
          <DrawerDescription>Body</DrawerDescription>
        </DrawerContent>
      </Drawer>
    ),
  },
  {
    name: 'DialogTrigger',
    render: (open) => (
      <Dialog open={open}>
        <DialogTrigger asChild>
          <Button data-trigger>Trigger</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Dialog</DialogTitle>
          <DialogDescription>Body</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
  },
  { name: 'ComboBoxResponsive, as a popover', render: (open) => <Picker isOpen={open} /> },
  { name: 'ComboBoxResponsive, as a drawer', render: (open) => onPhone(<Picker isOpen={open} />) },
  {
    name: 'SelectTrigger',
    render: (open) => (
      <Select open={open} value='a'>
        <SelectTrigger aria-label='Trigger' data-trigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='a'>A</SelectItem>
        </SelectContent>
      </Select>
    ),
  },
  {
    name: 'a trigger wrapped in TooltipTrigger',
    render: (open) => (
      <TooltipProvider>
        <DropdownMenu open={open}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant='ghost' data-trigger>
                  Trigger
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Actions</TooltipContent>
          </Tooltip>
          <DropdownMenuContent>
            <DropdownMenuItem>Rename</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    ),
  },
];

/** The trigger each form marks, whether or not a modal surface hides the rest of the page from the a11y tree. */
const trigger = (): Element => {
  const element = document.querySelector('[data-trigger]');
  expect(element, 'the marked trigger').not.toBeNull();
  return element!;
};

describe('the trigger-open variant', () => {
  it('should be read from tokens.css and never match an input', () => {
    expect(triggerOpen).toContain('[aria-expanded=');
    expect(triggerOpen.endsWith(':not(input)')).toBe(true);
  });

  it.each(triggers)('should match $name while its surface is open', ({ render: renderForm }) => {
    render(renderForm(true));

    expect(isOpen(trigger())).toBe(true);
  });

  it.each(triggers)('should not match $name while its surface is closed', ({ render: renderForm }) => {
    render(renderForm(false));

    expect(isOpen(trigger())).toBe(false);
  });

  it('should match a ContextMenuTrigger while its menu is open, and again not once it closes', () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div>Row</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Rename</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );
    const row = screen.getByText('Row');
    expect(isOpen(row)).toBe(false);

    fireEvent.contextMenu(row);
    expect(row).toHaveAttribute('data-context-menu-open');
    expect(isOpen(row)).toBe(true);

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(row).not.toHaveAttribute('data-context-menu-open');
    expect(isOpen(row)).toBe(false);
  });

  it('should still report a context menu opening to its owner', () => {
    const changes: boolean[] = [];
    render(
      <ContextMenu onOpenChange={(open) => changes.push(open)}>
        <ContextMenuTrigger>Row</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Rename</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );

    fireEvent.contextMenu(screen.getByText('Row'));

    expect(changes).toEqual([true]);
  });

  it.each([
    {
      name: 'an expanded CollapsibleTrigger',
      element: (
        <Collapsible open>
          <CollapsibleTrigger>Section</CollapsibleTrigger>
          <CollapsibleContent>Body</CollapsibleContent>
        </Collapsible>
      ),
    },
    {
      name: 'an expanded accordion trigger',
      element: (
        <Accordion type='single' value='a'>
          <AccordionItem value='a'>
            <AccordionTrigger>Section</AccordionTrigger>
            <AccordionContent>Body</AccordionContent>
          </AccordionItem>
        </Accordion>
      ),
    },
    {
      name: 'an open NavigationMenuTrigger',
      element: (
        <NavigationMenu value='a'>
          <NavigationMenuList>
            <NavigationMenuItem value='a'>
              <NavigationMenuTrigger>Section</NavigationMenuTrigger>
              <NavigationMenuContent>Body</NavigationMenuContent>
            </NavigationMenuItem>
          </NavigationMenuList>
        </NavigationMenu>
      ),
    },
  ])('should never match $name', ({ element }) => {
    render(element);
    const section = screen.getByRole('button', { name: 'Section' });

    expect(section).toHaveAttribute('aria-expanded', 'true');
    expect(isOpen(section)).toBe(false);
  });

  it('should never match a CommandInput, which is an always-expanded combobox', () => {
    render(
      <Command>
        <CommandInput aria-label='Search' />
        <CommandList />
      </Command>,
    );
    const input = document.querySelector('[cmdk-input]')!;

    expect(input).toHaveAttribute('role', 'combobox');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(isOpen(input)).toBe(false);
  });

  it('should never match an input combobox inside an open PopoverTrigger', () => {
    render(
      <Popover open>
        <PopoverTrigger asChild>
          <input role='combobox' aria-label='Tags' />
        </PopoverTrigger>
        <PopoverContent>Suggestions</PopoverContent>
      </Popover>,
    );
    const input = screen.getByRole('combobox', { name: 'Tags', hidden: true });

    expect(input).toHaveAttribute('aria-haspopup', 'dialog');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(isOpen(input)).toBe(false);
  });
});

/*
 * A class scan in the style of `focus-outline.test.ts`: in each variant owner Rule 8 names, every hover fill or text
 * colour has a `trigger-open:` twin with the same value and variant stack, and the owner draws the open ring.
 */
const openRing = ['trigger-open:inset-ring-[1.5px]', 'trigger-open:inset-ring-(--trigger-open-ring)'];
const hoverClass = /^((?:dark:)?)hover:((?:bg|text)-\S+|underline)$/;

/** The hover classes of a class string that have no `trigger-open:` twin. */
const missingTwins = (classes: string): string[] => {
  const names = new Set(classes.split(/\s+/));
  return [...names].flatMap((name) => {
    const match = hoverClass.exec(name);
    if (!match) {
      return [];
    }
    const twin = `${match[1]}trigger-open:${match[2]}`;
    return names.has(twin) ? [] : [`${name} has no ${twin}`];
  });
};

const buttonVariantNames = [
  'default',
  'destructive',
  'outline',
  'overlay',
  'secondary',
  'neutral',
  'ghost',
  'link',
  'nested',
  'muted',
  'inverse',
] as const;

describe('the open fill and ring in each variant owner', () => {
  it.each(buttonVariantNames)('should pair every hover fill of Button variant %s with its open twin', (name) => {
    const classes = buttonVariants({ variant: name });

    expect(missingTwins(classes)).toEqual([]);
    expect(classes.split(' ')).toEqual(expect.arrayContaining(openRing));
  });

  it.each(['chrome', 'floating', 'toolbar'] as const)(
    'should keep the open fill in the %s surface look at phone width',
    (surface) => {
      const classes = buttonVariants({ variant: 'ghost', surface });

      expect(classes).toContain('max-md:trigger-open:bg-accent');
      expect(classes).toContain('max-md:dark:trigger-open:bg-accent');
    },
  );

  it.each(['card', 'content'] as const)(
    'should take the pressed fill while open on the %s stand-in fill',
    (surface) => {
      const classes = buttonVariants({ variant: 'ghost', surface });

      expect(classes).toContain('pointer-coarse:trigger-open:bg-accent');
      expect(classes).toContain('pointer-coarse:dark:trigger-open:bg-accent');
    },
  );

  it.each([
    ['toggleVariants (default)', toggleVariants({ variant: 'default' })],
    ['toggleVariants (outline)', toggleVariants({ variant: 'outline' })],
    ['selectControlVariants (trigger)', selectControlVariants({ part: 'trigger' })],
    ['nestedActionVariants', nestedActionVariants()],
  ])('should pair every hover fill of %s with its open twin and draw the ring', (_name, classes) => {
    expect(missingTwins(classes)).toEqual([]);
    expect(classes.split(' ')).toEqual(expect.arrayContaining(openRing));
  });

  it('should key nested actions on the open trigger, not on data-state', () => {
    expect(nestedActionVariants()).not.toContain('data-[state=open]:');
  });

  it('should pair every hover fill of SidebarMenuButton with its open twin and draw the ring', () => {
    render(
      <SidebarProvider>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton>More</SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton variant='outline'>Search</SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarProvider>,
    );

    for (const name of ['More', 'Search']) {
      const { className } = screen.getByRole('button', { name });
      expect(missingTwins(className)).toEqual([]);
      expect(className.split(' ')).toEqual(expect.arrayContaining(openRing));
      /* The open fill no longer waits for hover (screen 17). */
      expect(className).not.toContain('data-[state=open]:hover:');
    }
  });
});
