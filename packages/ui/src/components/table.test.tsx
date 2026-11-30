import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '#components/table.js';

const renderTable = (density?: 'default' | 'compact'): void => {
  render(
    <Table density={density} className='table-fixed tabular-nums'>
      <TableCaption>Position</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope='col'>Axis</TableHead>
          <TableHead scope='col' className='px-0'>
            mm
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>X</TableCell>
          <TableCell className='py-1'>12.5</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
};

describe('Table density', () => {
  it('should set a data table by default', () => {
    renderTable();

    expect(screen.getByRole('table')).toHaveAttribute('data-density', 'default');
    expect(screen.getByRole('table')).toHaveClass('text-sm');
    expect(screen.getByRole('columnheader', { name: 'Axis' })).toHaveClass('h-10', 'px-2');
    expect(screen.getByRole('cell', { name: 'X' })).toHaveClass('p-2');
  });

  it('should set every part of a compact table from the table alone', () => {
    renderTable('compact');

    const table = screen.getByRole('table');

    expect(table).toHaveAttribute('data-density', 'compact');
    expect(table).toHaveClass('text-xs', 'table-fixed', 'tabular-nums');
    expect(table).not.toHaveClass('text-sm');
    expect(screen.getByRole('columnheader', { name: 'Axis' })).toHaveClass('h-6', 'px-1.5', 'py-0.5');
    expect(screen.getByRole('cell', { name: 'X' })).toHaveClass('px-1.5', 'py-0.5');
    expect(screen.getByRole('cell', { name: 'X' })).not.toHaveClass('p-2');
  });

  it('should let a cell override its density padding', () => {
    renderTable('compact');

    expect(screen.getByRole('columnheader', { name: 'mm' })).toHaveClass('px-0');
    expect(screen.getByRole('columnheader', { name: 'mm' })).not.toHaveClass('px-1.5');
    expect(screen.getByRole('cell', { name: '12.5' })).toHaveClass('py-1');
    expect(screen.getByRole('cell', { name: '12.5' })).not.toHaveClass('py-0.5');
  });
});
