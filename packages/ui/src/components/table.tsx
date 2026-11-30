import * as React from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '#utils/cn.js';

/**
 * How tightly a table sets its rows: `default` for a data table, `compact` for a dense readout in a pane or panel
 * (12 px text, tight header and cell padding). The parts read it from their `Table`, so it is set once.
 *
 * @public
 *
 * @example <caption>Type a wrapper's density</caption>
 * ```typescript
 * import type { TableDensity } from '@taucad/ui/components/table';
 *
 * export const density: TableDensity = 'compact';
 * ```
 */
export type TableDensity = 'default' | 'compact';

const TableDensityContext = React.createContext<TableDensity>('default');

/**
 * Build class names for a table header cell at each density.
 *
 * @public
 *
 * @example <caption>Style a compact header cell</caption>
 * ```typescript
 * import { tableHeadVariants } from '@taucad/ui/components/table';
 *
 * export const className = tableHeadVariants({ density: 'compact' });
 * ```
 */
export const tableHeadVariants = cva(
  'text-left align-middle font-medium whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
  {
    variants: {
      density: {
        default: 'h-10 px-2',
        compact: 'h-6 px-1.5 py-0.5',
      },
    },
    defaultVariants: {
      density: 'default',
    },
  },
);

/**
 * Build class names for a table data cell at each density.
 *
 * @public
 *
 * @example <caption>Style a compact data cell</caption>
 * ```typescript
 * import { tableCellVariants } from '@taucad/ui/components/table';
 *
 * export const className = tableCellVariants({ density: 'compact' });
 * ```
 */
export const tableCellVariants = cva(
  'align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
  {
    variants: {
      density: {
        default: 'p-2',
        compact: 'px-1.5 py-0.5',
      },
    },
    defaultVariants: {
      density: 'default',
    },
  },
);

/**
 * Render a horizontally scrollable native data table. Native table semantics
 * provide its accessibility contract; include a caption and scoped headers.
 * `density='compact'` sets a dense readout: 12 px text and tight header and
 * cell padding, applied to the parts below without passing it to each.
 *
 * @public
 * @param properties - Standard table properties.
 * @returns The scroll container and table.
 *
 * @example <caption>Create a data table</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Table, TableCaption } from '@taucad/ui/components/table';
 *
 * export const example = createElement(Table, null, createElement(TableCaption, null, 'Parameters'));
 * ```
 *
 * @example <caption>Set a dense readout</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { Table, TableCaption } from '@taucad/ui/components/table';
 *
 * export const example = createElement(
 *   Table,
 *   { density: 'compact', className: 'table-fixed tabular-nums' },
 *   createElement(TableCaption, { className: 'sr-only' }, 'Position'),
 * );
 * ```
 */
function Table({
  className,
  density = 'default',
  ...properties
}: React.ComponentProps<'table'> & {
  /** How tightly the rows are set; the header and data cells below follow it. */
  readonly density?: TableDensity;
}): React.JSX.Element {
  return (
    <TableDensityContext value={density}>
      <div data-slot='table-container' className='relative w-full overflow-x-auto'>
        <table
          data-slot='table'
          data-density={density}
          className={cn('w-full caption-bottom', density === 'compact' ? 'text-xs' : 'text-sm', className)}
          {...properties}
        />
      </div>
    </TableDensityContext>
  );
}

/**
 * Group a table's column-header rows.
 *
 * @public
 * @param properties - Standard table-head properties.
 * @returns The table header group.
 *
 * @example <caption>Add a table header group</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableHeader } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableHeader);
 * ```
 */
function TableHeader({ className, ...properties }: React.ComponentProps<'thead'>): React.JSX.Element {
  return <thead data-slot='table-header' className={cn('[&_tr]:border-b', className)} {...properties} />;
}

/**
 * Group a table's data rows.
 *
 * @public
 * @param properties - Standard table-body properties.
 * @returns The table body group.
 *
 * @example <caption>Add a table body</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableBody } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableBody);
 * ```
 */
function TableBody({ className, ...properties }: React.ComponentProps<'tbody'>): React.JSX.Element {
  return <tbody data-slot='table-body' className={cn('[&_tr:last-child]:border-0', className)} {...properties} />;
}

/**
 * Group summary rows at the end of a table.
 *
 * @public
 * @param properties - Standard table-footer properties.
 * @returns The table footer group.
 *
 * @example <caption>Add a table footer</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableFooter } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableFooter);
 * ```
 */
function TableFooter({ className, ...properties }: React.ComponentProps<'tfoot'>): React.JSX.Element {
  return (
    <tfoot
      data-slot='table-footer'
      className={cn('border-t bg-muted/50 font-medium [&>tr]:last:border-b-0', className)}
      {...properties}
    />
  );
}

/**
 * Render one native table row.
 *
 * @public
 * @param properties - Standard row properties.
 * @returns The table row.
 *
 * @example <caption>Add a table row</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableRow } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableRow);
 * ```
 */
function TableRow({ className, ...properties }: React.ComponentProps<'tr'>): React.JSX.Element {
  return (
    <tr
      data-slot='table-row'
      className={cn('border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted', className)}
      {...properties}
    />
  );
}

/**
 * Render a column or row header cell.
 *
 * @public
 * @param properties - Standard table-header-cell properties.
 * @returns The header cell.
 *
 * @example <caption>Add a column header</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableHead } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableHead, { scope: 'col' }, 'Name');
 * ```
 */
function TableHead({ className, ...properties }: React.ComponentProps<'th'>): React.JSX.Element {
  const density = React.useContext(TableDensityContext);
  return <th data-slot='table-head' className={cn(tableHeadVariants({ density }), className)} {...properties} />;
}

/**
 * Render one native table data cell.
 *
 * @public
 * @param properties - Standard table-cell properties.
 * @returns The data cell.
 *
 * @example <caption>Add a data cell</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableCell } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableCell, null, '20 mm');
 * ```
 */
function TableCell({ className, ...properties }: React.ComponentProps<'td'>): React.JSX.Element {
  const density = React.useContext(TableDensityContext);
  return <td data-slot='table-cell' className={cn(tableCellVariants({ density }), className)} {...properties} />;
}

/**
 * Give a table an accessible name and visible description.
 *
 * @public
 * @param properties - Standard caption properties.
 * @returns The table caption.
 *
 * @example <caption>Caption a parameter table</caption>
 * ```typescript
 * import { createElement } from 'react';
 * import { TableCaption } from '@taucad/ui/components/table';
 *
 * export const example = createElement(TableCaption, null, 'Model parameters');
 * ```
 */
function TableCaption({ className, ...properties }: React.ComponentProps<'caption'>): React.JSX.Element {
  const density = React.useContext(TableDensityContext);
  return (
    <caption
      data-slot='table-caption'
      className={cn(density === 'compact' ? 'mt-2' : 'mt-4', 'text-xs text-muted-foreground', className)}
      {...properties}
    />
  );
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
