import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ControlSurface } from '#components/control-surface.js';
import { FieldTrigger } from '#components/field-trigger.js';

describe('FieldTrigger', () => {
  it('should draw the field look on the field scale with a trailing chevron', () => {
    render(<FieldTrigger aria-label='Export format'>STL</FieldTrigger>);

    const trigger = screen.getByRole('button', { name: 'Export format' });
    expect(trigger).toHaveAttribute('data-slot', 'field-trigger');
    expect(trigger).toHaveAttribute('type', 'button');
    expect(trigger).toHaveClass(
      'h-(--field-height)',
      '[--field-height:--spacing(8)]',
      'max-md:[--field-height:var(--control-size)]',
      'rounded-field',
      'border',
      'border-input',
      'bg-(--field-fill)',
      'shadow-xs',
      'touch-target',
    );
    expect(trigger.querySelector('svg.lucide-chevron-down')).not.toBeNull();
  });

  it('should keep the field look on a card surface: no stand-in fill (Rule 4)', () => {
    render(
      <ControlSurface surface='card'>
        <FieldTrigger aria-label='Main file'>main.ts</FieldTrigger>
      </ControlSurface>,
    );

    const { className } = screen.getByRole('button', { name: 'Main file' });
    expect(className).not.toMatch(/bg-muted|shape-round/);
    expect(className).toContain('bg-(--field-fill)');
  });

  it('should mark a placeholder value and take its container phone size', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <FieldTrigger isPlaceholder aria-label='Location'>
          Choose a folder
        </FieldTrigger>
      </ControlSurface>,
    );

    const trigger = screen.getByRole('button', { name: 'Location' });
    expect(trigger).toHaveAttribute('data-placeholder');
    // One field height on a phone (2026-12-14): a chrome slot draws the field at the control size.
    expect(trigger).toHaveClass('max-md:[--field-height:var(--control-size)]');
  });

  it('should show a fixed value as a named group with no chevron and no press', () => {
    render(
      <FieldTrigger isReadOnly aria-label='File to export'>
        main.ts
      </FieldTrigger>,
    );

    const field = screen.getByRole('group', { name: 'File to export' });
    expect(field).toHaveAttribute('data-slot', 'field-trigger');
    expect(field).toHaveClass('rounded-field', 'h-(--field-height)');
    expect(field.querySelector('svg.lucide-chevron-down')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('should name and describe a fixed value through the elements it points to', () => {
    render(
      <>
        <span id='file-label'>File to export</span>
        <span id='file-help'>The main file</span>
        <FieldTrigger isReadOnly aria-labelledby='file-label' aria-describedby='file-help'>
          main.ts
        </FieldTrigger>
      </>,
    );

    expect(screen.getByRole('group', { name: 'File to export' })).toHaveAccessibleDescription('The main file');
  });

  it('should show a fixed value as a named group with no chevron and no press', () => {
    render(
      <FieldTrigger isReadOnly aria-label='File to export'>
        main.ts
      </FieldTrigger>,
    );

    const field = screen.getByRole('group', { name: 'File to export' });
    expect(field).toHaveAttribute('data-slot', 'field-trigger');
    expect(field).toHaveClass('rounded-field', 'h-(--field-height)');
    expect(field.querySelector('svg.lucide-chevron-down')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
