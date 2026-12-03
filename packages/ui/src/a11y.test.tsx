import { render } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import { Button } from '#components/button.js';
import { ButtonBase } from '#components/button-base.js';
import { InfoTooltip } from '#components/info-tooltip.js';
import { MenuItemButton } from '#components/menu-item-button.js';
import { TooltipProvider } from '#components/tooltip.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '#components/dialog.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu.js';
import { Input } from '#components/input.js';
import { Label } from '#components/label.js';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '#components/table.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/tabs.js';

describe('accessibility smoke test', () => {
  it('has no automated violations across representative primitives', async () => {
    const { baseElement: container } = render(
      <main>
        <Button>Save model</Button>
        <p>
          Backup is not available right now.{' '}
          <Button variant='link' size='inline'>
            Retry
          </Button>
        </p>
        <ButtonBase className='flex items-center gap-2'>
          <span>Bracket</span>
          <span>3 parts</span>
        </ButtonBase>
        <MenuItemButton data-selected>STEP</MenuItemButton>
        <TooltipProvider>
          <InfoTooltip label='About autosave'>Saves every change as you type.</InfoTooltip>
        </TooltipProvider>

        <Dialog open>
          <DialogTrigger>Open details</DialogTrigger>
          <DialogContent>
            <DialogTitle>Model details</DialogTitle>
            <DialogDescription>Inspect the selected model.</DialogDescription>
          </DialogContent>
        </Dialog>

        <DropdownMenu open>
          <DropdownMenuTrigger>Open actions</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Duplicate</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Tabs defaultValue='model'>
          <TabsList aria-label='Workspace panels'>
            <TabsTrigger value='model'>Model</TabsTrigger>
            <TabsTrigger value='code'>Code</TabsTrigger>
          </TabsList>
          <TabsContent value='model'>Model panel</TabsContent>
          <TabsContent value='code'>Code panel</TabsContent>
        </Tabs>

        <Label htmlFor='model-name'>Model name</Label>
        <Input id='model-name' />
        <Input variant='inline' aria-label='File name' defaultValue='bracket.ts' />

        <Table>
          <TableCaption>Model parameters</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Value</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Height</TableCell>
              <TableCell>20 mm</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <Table density='compact'>
          <TableCaption>Position</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope='col'>Axis</TableHead>
              <TableHead scope='col'>mm</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>X</TableCell>
              <TableCell>12.5</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </main>,
    );

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });
});
