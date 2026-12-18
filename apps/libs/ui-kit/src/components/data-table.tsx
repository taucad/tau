import type { ComponentProps, ComponentType, ReactNode } from 'react';
import { Suspense, useRef, useState } from 'react';
import type { Column, ColumnDef, Table as TanstackTable } from '@tanstack/react-table';
import { flexRender } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  EyeOff,
  Funnel,
  List,
} from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@taucad/ui/components/table';
import { Button } from '@taucad/ui/components/button';
import type { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import type { ControlSize } from '@taucad/ui/components/control-surface';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@taucad/ui/components/select';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { toTitleCase } from '@taucad/ui/utils/label';
import { SearchInput } from '@taucad/ui/components/search-input';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { cn } from '@taucad/ui/utils/cn';

// =============================================================================
// DataTable
// =============================================================================

type DataTableProps<Data> = {
  readonly isLoading?: boolean;
  readonly table: TanstackTable<Data>;
  readonly columns: Array<ColumnDef<Data>>;
  readonly emptyMessage?: string;
  readonly onRowClick?: (row: Data) => void;
};

export function DataTable<Data>({
  isLoading = false,
  table,
  columns,
  emptyMessage = 'No results.',
  onRowClick,
}: DataTableProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  return (
    <Table aria-busy={isLoading || undefined}>
      <TableHeader>
        {table.getHeaderGroups().map((headerGroup) => (
          <TableRow key={headerGroup.id}>
            {headerGroup.headers.map((header) => (
              <TableHead key={header.id}>
                {header.isPlaceholder ? undefined : flexRender(header.column.columnDef.header, header.getContext())}
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {isLoading ? (
          Array.from({ length: 8 }, (_, index) => (
            <TableRow key={index}>
              {table.getVisibleLeafColumns().map((column) => (
                <TableCell key={column.id}>
                  <Skeleton className='h-8 w-full' />
                </TableCell>
              ))}
            </TableRow>
          ))
        ) : table.getRowModel().rows.length > 0 ? (
          table.getRowModel().rows.map((row) => (
            <TableRow
              key={row.id}
              className={cn(row.getIsSelected() ? 'bg-muted/50' : undefined, onRowClick && 'cursor-action')}
              tabIndex={onRowClick ? 0 : undefined}
              onClick={
                onRowClick
                  ? () => {
                      onRowClick(row.original);
                    }
                  : undefined
              }
              onKeyDown={
                onRowClick
                  ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onRowClick(row.original);
                      }
                    }
                  : undefined
              }
            >
              {row.getVisibleCells().map((cell) => (
                <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
              ))}
            </TableRow>
          ))
        ) : (
          <TableRow>
            <TableCell colSpan={columns.length} className='h-24 text-center'>
              {emptyMessage}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

// =============================================================================
// DataTableVirtualized
// =============================================================================

type DataTableVirtualizedProps<Data> = {
  readonly table: TanstackTable<Data>;
  readonly columns: Array<ColumnDef<Data>>;
  readonly emptyMessage?: string;
  readonly height?: number;
  readonly estimatedRowHeight?: number;
  readonly overscan?: number;
  readonly onRowClick?: (row: Data) => void;
};

/**
 * Virtualized data table for large datasets.
 * Only renders visible rows for better performance.
 */
export function DataTableVirtualized<Data>({
  table,
  columns,
  emptyMessage = 'No results.',
  height = 400,
  estimatedRowHeight = 48,
  overscan = 10,
  onRowClick,
}: DataTableVirtualizedProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  'use no memo';

  const tableContainerRef = useRef<HTMLDivElement>(null);
  const { rows } = table.getRowModel();

  // oxlint-disable-next-line react/incompatible-library -- This component is explicitly opted out because TanStack Virtual returns mutable functions that cannot be compiler-memoized safely.
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();

  // Calculate padding for virtual scrolling
  const firstVirtualRow = virtualRows[0];
  const lastVirtualRow = virtualRows.at(-1);
  const paddingTop = firstVirtualRow ? firstVirtualRow.start : 0;
  const paddingBottom = lastVirtualRow ? totalSize - lastVirtualRow.end : 0;

  return (
    <div ref={tableContainerRef} className='overflow-auto' style={{ height }}>
      <Table>
        <TableHeader className='sticky top-0 z-10 bg-background'>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead key={header.id}>
                  {header.isPlaceholder ? undefined : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {rows.length > 0 ? (
            <>
              {paddingTop > 0 && (
                <tr>
                  <td style={{ height: paddingTop }} />
                </tr>
              )}
              {virtualRows.map((virtualRow) => {
                const row = rows[virtualRow.index];
                if (!row) {
                  return undefined;
                }

                return (
                  <TableRow
                    key={row.id}
                    data-index={virtualRow.index}
                    className={cn(row.getIsSelected() ? 'bg-muted/50' : undefined, onRowClick && 'cursor-action')}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={
                      onRowClick
                        ? () => {
                            onRowClick(row.original);
                          }
                        : undefined
                    }
                    onKeyDown={
                      onRowClick
                        ? (event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              onRowClick(row.original);
                            }
                          }
                        : undefined
                    }
                  >
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
                    ))}
                  </TableRow>
                );
              })}
              {paddingBottom > 0 && (
                <tr>
                  <td style={{ height: paddingBottom }} />
                </tr>
              )}
            </>
          ) : (
            <TableRow>
              <TableCell colSpan={columns.length} className='h-24 text-center'>
                {emptyMessage}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

// =============================================================================
// DataTableSearch
// =============================================================================

type DataTableSearchProps<Data> = {
  readonly table: TanstackTable<Data>;
  readonly placeholder?: string;
  readonly className?: string;
  readonly containerClassName?: string;
  /** Keep the field in place but inert, as when there is nothing to search yet. */
  readonly isDisabled?: boolean;
  /** Its type at phone width (Mobile UI Policy, Rule 2): `chrome` for a page's search field; both are 36px high. */
  readonly controlSize?: ControlSize;
  /** Whether Cmd+F (Ctrl+F off macOS) focuses the field, as a page's own find (see `SearchInput`'s `hasFindShortcut`). */
  readonly hasFindShortcut?: boolean;
};

export function DataTableSearch<Data>({
  table,
  placeholder = 'Search…',
  className,
  containerClassName,
  isDisabled = false,
  controlSize,
  hasFindShortcut,
}: DataTableSearchProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  const globalFilter = table.getState().globalFilter as string;

  return (
    <SearchInput
      aria-label={placeholder.replace('…', '')}
      autoComplete='off'
      className={className}
      placeholder={placeholder}
      value={globalFilter}
      containerClassName={containerClassName}
      controlSize={controlSize}
      disabled={isDisabled}
      hasFindShortcut={hasFindShortcut}
      onChange={(event) => {
        table.setGlobalFilter(event.target.value);
      }}
      onClear={() => {
        table.setGlobalFilter('');
      }}
    />
  );
}

// =============================================================================
// DataTablePagination
// =============================================================================

type DataTablePaginationProps<Data> = {
  readonly table: TanstackTable<Data>;
  readonly pageSizeOptions?: number[];
  readonly withSelectedCount?: boolean;
  readonly itemName?: string;
};

const defaultPageSizeOptions = [10, 20, 30, 40, 50];

export function DataTablePagination<Data>({
  table,
  pageSizeOptions = defaultPageSizeOptions,
  withSelectedCount = true,
  itemName = 'row',
}: DataTablePaginationProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  const selectedCount = table.getFilteredSelectedRowModel().rows.length;
  const totalCount = table.getFilteredRowModel().rows.length;
  const { pageIndex, pageSize } = table.getState().pagination;
  const firstVisible = Math.min(pageIndex * pageSize + 1, totalCount);
  const lastVisible = Math.min((pageIndex + 1) * pageSize, totalCount);

  return (
    /* The pagination sits on the page's table or grid: its controls take the card surface (filled under touch). */
    <ControlSurface surface='card'>
      <div className='flex flex-wrap items-center justify-between gap-x-6 gap-y-2'>
        <div className='text-sm text-muted-foreground'>
          {withSelectedCount
            ? `${selectedCount} of ${totalCount} ${itemName}(s) selected.`
            : `${firstVisible}–${lastVisible} of ${totalCount} ${itemName}${totalCount === 1 ? '' : 's'}`}
        </div>
        <div className='flex flex-wrap items-center gap-x-6 gap-y-2 lg:gap-x-8'>
          <div className='flex items-center gap-2'>
            <p className='hidden text-sm font-medium whitespace-nowrap sm:block'>Items per page</p>
            <Select
              size='sm'
              value={`${pageSize}`}
              onValueChange={(value) => {
                table.setPageSize(Number(value));
              }}
            >
              <SelectTrigger aria-label='Items per page'>
                <SelectValue placeholder={pageSize} />
              </SelectTrigger>
              <SelectContent position='popper' side='top'>
                {pageSizeOptions.map((option) => (
                  <SelectItem key={option} value={`${option}`}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='text-sm font-medium whitespace-nowrap'>
            Page {pageIndex + 1} of {table.getPageCount()}
          </div>
          <div className='flex items-center touch-gap-2'>
            <Button
              variant='outline'
              size='icon-dense'
              className='hidden lg:flex'
              disabled={!table.getCanPreviousPage()}
              onClick={() => {
                table.setPageIndex(0);
              }}
            >
              <span className='sr-only'>Go to first page</span>
              <ChevronsLeft />
            </Button>
            <Button
              variant='outline'
              size='icon-dense'
              disabled={!table.getCanPreviousPage()}
              onClick={() => {
                table.previousPage();
              }}
            >
              <span className='sr-only'>Go to previous page</span>
              <ChevronLeft />
            </Button>
            <Button
              variant='outline'
              size='icon-dense'
              disabled={!table.getCanNextPage()}
              onClick={() => {
                table.nextPage();
              }}
            >
              <span className='sr-only'>Go to next page</span>
              <ChevronRight />
            </Button>
            <Button
              variant='outline'
              size='icon-dense'
              className='hidden lg:flex'
              disabled={!table.getCanNextPage()}
              onClick={() => {
                table.setPageIndex(table.getPageCount() - 1);
              }}
            >
              <span className='sr-only'>Go to last page</span>
              <ChevronsRight />
            </Button>
          </div>
        </div>
      </div>
    </ControlSurface>
  );
}

// =============================================================================
// DataTableColumnHeader
// =============================================================================

type DataTableColumnHeaderProps<Data, Value> = {
  readonly column: Column<Data, Value>;
  readonly title: string;
  readonly className?: string;
};

export function DataTableColumnHeader<Data, Value>({
  column,
  title,
  className,
}: DataTableColumnHeaderProps<Data, Value>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  if (!column.getCanSort()) {
    return <div className={cn('text-sm font-medium', className)}>{title}</div>;
  }

  return (
    <div className={cn('flex items-center space-x-2', className)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant='ghost' size='sm' className='-ml-3 h-7 text-sm font-medium'>
            <span>{title}</span>
            {column.getIsSorted() === 'desc' ? (
              <ArrowDown className='ml-2' />
            ) : column.getIsSorted() === 'asc' ? (
              <ArrowUp className='ml-2' />
            ) : (
              <ChevronsUpDown className='ml-2' />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='start'>
          <DropdownMenuItem
            onClick={() => {
              column.toggleSorting(false);
            }}
          >
            <ArrowUp className='text-muted-foreground/70' />
            Asc
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              column.toggleSorting(true);
            }}
          >
            <ArrowDown className='text-muted-foreground/70' />
            Desc
          </DropdownMenuItem>
          {column.getCanHide() && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => {
                  column.toggleVisibility(false);
                }}
              >
                <EyeOff className='text-muted-foreground/70' />
                Hide
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// =============================================================================
// DataTableSortingDropdown
// =============================================================================

type DataTableSortingDropdownProps<Data> = {
  readonly table: TanstackTable<Data>;
  /** Filters that belong with the sort, listed after the sort fields. */
  readonly children?: ReactNode;
};

/** A sortable column, as the sort controls list it. */
type SortField = { readonly id: string; readonly label: string };

/** The table's sortable columns, in column order, named in title case. */
function sortFieldsOf<Data>(table: TanstackTable<Data>): SortField[] {
  return table
    .getAllColumns()
    .filter((column) => column.getCanSort())
    .map((column) => ({ id: column.id, label: toTitleCase(column.id) }));
}

/** Sorts by a column: descending first, and a second pick of the sorted column reverses it. */
function toggleSortField<Data>(table: TanstackTable<Data>, id: string): void {
  const current = table.getState().sorting[0];
  table.setSorting([{ id, desc: current?.id === id ? !current.desc : true }]);
}

export function DataTableSortingDropdown<Data>({ table, children }: DataTableSortingDropdownProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  const sortingState = table.getState().sorting[0];
  const sortFields = sortFieldsOf(table);

  const renderSortIndicator = (fieldId: string): ReactNode => {
    if (sortingState?.id !== fieldId) {
      return undefined;
    }

    return sortingState.desc ? <ArrowDown className='ml-auto' /> : <ArrowUp className='ml-auto' />;
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='outline' size='icon' aria-label='Sort'>
          {/* OP67: a control that sorts a listed collection draws the funnel. */}
          <Funnel />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {sortFields.map((field) => (
          <DropdownMenuItem
            key={field.id}
            className='flex w-full items-center'
            onClick={() => {
              toggleSortField(table, field.id);
            }}
            onSelect={(event) => {
              event.preventDefault();
            }}
          >
            {field.label}
            {renderSortIndicator(field.id)}
          </DropdownMenuItem>
        ))}
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// =============================================================================
// DataTableColumnVisibilityDropdown
// =============================================================================

type DataTableColumnVisibilityDropdownProps<Data> = {
  readonly table: TanstackTable<Data>;
};

export function DataTableColumnVisibilityDropdown<Data>({
  table,
}: DataTableColumnVisibilityDropdownProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant='outline' size='icon' aria-label='Toggle columns'>
          <List />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        <DropdownMenuLabel>Toggle columns</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {table
          .getAllColumns()
          .filter((column) => column.getCanHide())
          .map((column) => {
            return (
              <DropdownMenuCheckboxItem
                key={column.id}
                checked={column.getIsVisible()}
                onCheckedChange={(value) => {
                  column.toggleVisibility(Boolean(value));
                }}
                onSelect={(event) => {
                  event.preventDefault();
                }}
              >
                {toTitleCase(column.id)}
              </DropdownMenuCheckboxItem>
            );
          })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// =============================================================================
// DataTableFilter
// =============================================================================

/**
 * One row of a {@link DataTableFilter} group: a choice or a toggle the filter applies to the listed collection.
 */
export type DataTableFilterOption = {
  /** Unique across the filter's groups. */
  readonly value: string;
  readonly label: string;
  /** A leading glyph. */
  readonly icon?: ReactNode;
  /** The current choice of a one-choice group, or a toggle that is on: the row draws its check. */
  readonly isChecked: boolean;
  /** Drawn in place of the check on a checked row, such as a sort direction. */
  readonly indicator?: ReactNode;
  /** How many items the choice keeps, drawn muted before the check, such as a kernel's examples. */
  readonly count?: number;
  /** Keep the filter open after the pick, for a row a person picks again: a sort field, a column. */
  readonly keepsOpen?: boolean;
  readonly onSelect: () => void;
};

/** A group of a {@link DataTableFilter}, under its heading; an empty name draws no heading. */
export type DataTableFilterGroup = {
  readonly name: string;
  readonly options: readonly DataTableFilterOption[];
};

/** The properties of a {@link DataTableFilter}'s picker, as `ComboBoxResponsive` takes them for filter rows. */
export type DataTableFilterPickerProperties = ComponentProps<typeof ComboBoxResponsive<DataTableFilterOption>>;

type DataTableFilterProps<Data> = {
  /**
   * The picker, `ComboBoxResponsive` for filter rows. The app passes it lazily loaded through its code-loading owner, so
   * a list page paints the trigger alone and the popover and drawer load on the first press (critical budget, G3).
   */
  readonly Picker: ComponentType<DataTableFilterPickerProperties>;
  readonly table: TanstackTable<Data>;
  /** The groups after Sort, such as View (OP7) and a filter toggle. */
  readonly groups?: readonly DataTableFilterGroup[];
  /** Add a Columns group of the columns a person can hide: a table view's one filter control holds them. */
  readonly hasColumns?: boolean;
  /** The trigger's drawn height at phone width; `control` (36px), the height of the search field beside it. */
  readonly controlSize?: ControlSize;
  /** What the filter does, as its popover or drawer describes it; by default, sorting and showing the list. */
  readonly description?: string;
};

const sortValue = (id: string): string => `sort:${id}`;
const columnValue = (id: string): string => `column:${id}`;

/** The row of a filter option: its glyph, its label and, when checked, its check or indicator at the end. */
function FilterOptionLabel({ option }: { readonly option: DataTableFilterOption }): ReactNode {
  return (
    <>
      {option.icon}
      <span className='min-w-0 flex-1 truncate'>{option.label}</span>
      {option.count === undefined ? null : (
        <span className='shrink-0 text-muted-foreground tabular-nums'>{option.count}</span>
      )}
      {option.isChecked ? (option.indicator ?? <Check aria-label='Selected' className='ml-auto' />) : null}
    </>
  );
}

/**
 * The one control that sorts a listed collection and changes how it is shown (Mobile UI Policy, Rule 12; OP7,
 * OP41): a button named "Filter" with the funnel glyph (OP67) that opens one `ComboBoxResponsive`, a popover from
 * `md` up and a drawer below it, holding a Sort group of the table's sortable columns, the caller's groups (View)
 * and, for a table view, a Columns group. It is a chrome control at the search field's height on a phone (36px, one field
 * height) and 32px from `md` up.
 *
 * @param props - The picker, the table, the groups after Sort, whether to list the columns, the phone control size and
 *   the description.
 * @returns The filter control.
 */
export function DataTableFilter<Data>({
  Picker,
  table,
  groups = [],
  hasColumns = false,
  controlSize = 'control',
  description = 'Sort the list and choose how it is shown.',
}: DataTableFilterProps<Data>): ReactNode {
  // TanStack keeps its state on a stable `table` object, so the React Compiler would cache these reads forever.
  'use no memo';
  const [isOpen, setIsOpen] = useState(false);
  /* The picker loads on the first press and stays mounted after, so its open state and focus return are its own. */
  const [isPickerLoaded, setIsPickerLoaded] = useState(false);
  const sortingState = table.getState().sorting[0];
  const sortGroup: DataTableFilterGroup = {
    name: 'Sort',
    options: sortFieldsOf(table).map((field) => ({
      value: sortValue(field.id),
      label: field.label,
      isChecked: sortingState?.id === field.id,
      indicator: sortingState?.desc ? (
        <ArrowDown aria-label='Descending' className='ml-auto' />
      ) : (
        <ArrowUp aria-label='Ascending' className='ml-auto' />
      ),
      keepsOpen: true,
      onSelect: () => {
        toggleSortField(table, field.id);
      },
    })),
  };
  const columnsGroup: DataTableFilterGroup = {
    name: 'Columns',
    options: table
      .getAllColumns()
      .filter((column) => column.getCanHide())
      .map((column) => ({
        value: columnValue(column.id),
        label: toTitleCase(column.id),
        isChecked: column.getIsVisible(),
        keepsOpen: true,
        onSelect: () => {
          column.toggleVisibility(!column.getIsVisible());
        },
      })),
  };
  const allGroups = [sortGroup, ...groups, ...(hasColumns ? [columnsGroup] : [])];
  const options = new Map(allGroups.flatMap((group) => group.options.map((option) => [option.value, option])));

  const pickerProperties: Omit<DataTableFilterPickerProperties, 'children'> = {
    title: 'Filter',
    description,
    className: 'w-56',
    popoverProperties: { align: 'end' },
    groupedItems: allGroups.map((group) => ({ name: group.name, items: [...group.options] })),
    getValue: (option) => option.value,
    renderLabel: (option) => <FilterOptionLabel option={option} />,
    /* The page's own search field searches the list; the filter's few rows need none (OP91). */
    isSearchEnabled: false,
    isOpen,
    onOpenChange: setIsOpen,
    shouldCloseOnSelect: (value) => options.get(value)?.keepsOpen !== true,
    onSelect: (value) => {
      options.get(value)?.onSelect();
    },
  };
  /* Until the picker loads, the trigger opens it itself and announces the dialog it will open. */
  const standIn: Pick<ComponentProps<typeof Button>, 'aria-haspopup' | 'aria-expanded' | 'onClick'> = isPickerLoaded
    ? {}
    : {
        'aria-haspopup': 'dialog',
        'aria-expanded': false,
        onClick: () => {
          setIsPickerLoaded(true);
          setIsOpen(true);
        },
      };
  const trigger = (
    <Button variant='outline' size='icon' surface='chrome' controlSize={controlSize} aria-label='Filter' {...standIn}>
      {/* OP67: the filter glyph is the funnel; 20px beside a page's search field on a phone, as its glyph. */}
      <Funnel aria-hidden className='size-4 max-md:size-5' />
    </Button>
  );

  return isPickerLoaded ? (
    <Suspense fallback={trigger}>
      {/* `data-picker` names the surface it opens, popover or drawer, for the harness's D10 region. Not `data-slot`:
          the picker passes it to that surface, where it would replace the drawer's own `drawer-content` slot. */}
      <Picker data-picker='data-table-filter' {...pickerProperties}>
        {trigger}
      </Picker>
    </Suspense>
  ) : (
    trigger
  );
}
