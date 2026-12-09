// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatMessageToolGetPrintProfiles } from '#routes/w.$workspace.$project/chat-message-tool-print-profiles.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError: ({ errorText, action }: { readonly errorText: string; readonly action: string }) => (
    <div role='alert'>
      {action}: {errorText}
    </div>
  ),
}));

/** The value beside a row's label. */
const rowOf = (label: string): string | undefined => screen.getByText(label).parentElement?.textContent ?? undefined;

afterEach(cleanup);

describe('ChatMessageToolGetPrintProfiles', () => {
  it('should name the printer preset and list the presets and how many it may choose from', () => {
    render(
      <ChatMessageToolGetPrintProfiles
        part={admittedForTest({
          toolCallId: 'profiles-1',
          state: 'output-available',
          input: {},
          output: {
            engine: 'bambu-studio',
            version: '2.2.0',
            defaults: {
              printer: 'Bambu Lab X1 Carbon 0.4 nozzle',
              process: '0.20mm Standard @BBL X1C',
              filaments: ['Bambu PLA Basic @BBL X1C', 'Bambu PETG HF @BBL X1C'],
            },
            printers: [{ name: 'Bambu Lab X1 Carbon 0.4 nozzle' }],
            processes: [{ name: '0.20mm Standard @BBL X1C' }, { name: '0.12mm Fine @BBL X1C' }],
            filaments: [{ name: 'Bambu PLA Basic @BBL X1C' }, { name: 'Bambu PETG HF @BBL X1C' }],
          },
        })}
      />,
    );

    const header = screen.getByRole('button', { name: 'Read print profiles for Bambu Lab X1 Carbon 0.4 nozzle' });
    fireEvent.click(header);

    expect(rowOf('Process')).toBe('Process 0.20mm Standard @BBL X1C');
    expect(rowOf('Filament 1')).toBe('Filament 1 Bambu PLA Basic @BBL X1C');
    expect(rowOf('Filament 2')).toBe('Filament 2 Bambu PETG HF @BBL X1C');
    expect(rowOf('Available')).toBe('Available 1 printer, 2 processes, 2 filaments');
    expect(rowOf('Slicer')).toBe('Slicer Bambu Studio 2.2.0');
  });

  it('should say when Tau slices with its reference engine because Bambu Studio is missing', () => {
    render(
      <ChatMessageToolGetPrintProfiles
        part={admittedForTest({
          toolCallId: 'profiles-1',
          state: 'output-available',
          input: {},
          output: {
            engine: 'reference',
            reason: "Bambu Studio is not available on this host, so request_job slices with Tau's reference engine.",
          },
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Read print profiles · reference slicer' }));

    expect(rowOf('Why')).toBe("Why Bambu Studio isn't available here; a real Bambu printer refuses these prints");
    expect(screen.queryByText(/request_job/u)).not.toBeInTheDocument();
  });

  it('should say it is reading while the call runs', () => {
    render(
      <ChatMessageToolGetPrintProfiles
        part={admittedForTest({ toolCallId: 'profiles-1', state: 'input-streaming', input: undefined })}
      />,
    );

    expect(screen.getByText('Reading').parentElement).toHaveTextContent('Reading print profiles');
  });

  it('should hand a failure to the shared tool error', () => {
    render(
      <ChatMessageToolGetPrintProfiles
        part={admittedForTest({
          toolCallId: 'profiles-1',
          state: 'output-error',
          input: {},
          errorText: 'Garage LongMill has no fff process.',
        })}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('read print profiles: Garage LongMill has no fff process.');
  });
});
