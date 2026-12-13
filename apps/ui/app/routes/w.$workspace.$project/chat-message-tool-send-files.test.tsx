// @vitest-environment jsdom
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { act, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { createActor, createMachine } from 'xstate';
import type { MyUIMessage, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { ProjectContext } from '@taucad/ui-core/contexts/project-context';
import type { ProjectContextValue } from '@taucad/ui-core/contexts/project-context';
import { ChatAttachmentDirectoriesContext } from '#components/chat/attachment-preview.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

const keyP1 = routeKeyFixture('p1');

type SendFilesInvocation = ToolInvocation<typeof toolName.sendFiles>;
type Sent = Extract<SendFilesInvocation, { state: 'output-available' }>;
type SentInput = Sent['input'];
type SentOutputFile = Sent['output']['files'][number];

const kilobyte = 1024;
const megabyte = 1024 * 1024;
const directory = '/projects/p1/.tau/chats/c1/attachments';

const mocks = vi.hoisted(() => ({
  messages: [] as unknown[],
  stat: vi.fn(),
  readRawBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
  readFile: vi.fn(async (_path: string) => new Uint8Array([137, 80, 78, 71])),
  exists: vi.fn(async (_path: string) => true),
  downloadExportArtifactSet: vi.fn(async () => undefined),
  toastError: vi.fn(),
  capture: vi.fn(),
  send: vi.fn(),
  editorSend: vi.fn(),
  capabilitiesActor: undefined as unknown,
}));

vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: { messages: unknown[] }) => unknown) => selector({ messages: mocks.messages }),
}));
vi.mock('#hooks/use-file-manager.js', () => {
  /* One manager for every render, as the provider holds one. */
  const manager = {
    stat: mocks.stat,
    readRawBytes: mocks.readRawBytes,
    recordFiles: { readFile: mocks.readFile, exists: mocks.exists },
  };
  return { useOptionalFileManager: () => manager };
});
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    geometryUnits: new Map([['main.ts', mocks.capabilitiesActor]]),
    mainEntryPath: 'main.ts',
    editorRef: { send: mocks.editorSend },
  }),
}));
vi.mock('#hooks/use-analytics.js', () => ({ useAnalytics: () => ({ capture: mocks.capture }) }));
vi.mock('@taucad/ui-core/utils/export-artifact-set.utils', () => ({
  downloadExportArtifactSet: mocks.downloadExportArtifactSet,
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));

const { ChatMessageToolSendFiles } = await import('#routes/w.$workspace.$project/chat-message-tool-send-files.js');
const { ChatImageCarouselProvider } = await import('#routes/w.$workspace.$project/chat-image-carousel.js');

/** The runtime's kernels, as the main entry's CAD actor holds them. */
const capabilities = {
  registrations: [
    { kind: 'kernel', extensions: ['step', 'stp', 'iges'] },
    { kind: 'kernel', extensions: ['stl', '3mf', 'obj', 'glb'] },
    { kind: 'kernel', extensions: ['ts'] },
  ],
};

const fileManager: FileManagerContextValue = {
  whenServicesReady: vi.fn(),
  writeFile: vi.fn(),
  readFile: vi.fn(),
  exists: vi.fn(),
  recordFiles: {
    readFile: async (path: string) => mocks.readFile(path),
    writeFile: vi.fn(),
    exists: vi.fn(),
    readdir: vi.fn(),
    unlink: vi.fn(),
    rmdir: vi.fn(),
  },
};

const projectContext: ProjectContextValue = {
  routeKey: keyP1,
  cloudProjectId: undefined,
  projectRef: {
    send(event) {
      mocks.send(event);
    },
  },
  editorRef: {
    send(event) {
      mocks.editorSend(event);
    },
  },
  modelInteractionRef: mock<ProjectContextValue['modelInteractionRef']>(),
};

const directories = { transcript: directory, composer: '/composer/c1' };

function Providers({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <FileManagerContext.Provider value={fileManager}>
      <ChatAttachmentDirectoriesContext.Provider value={directories}>
        <ProjectContext.Provider value={projectContext}>{children}</ProjectContext.Provider>
      </ChatAttachmentDirectoriesContext.Provider>
    </FileManagerContext.Provider>
  );
}

const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: Providers });

// ── Fixtures ────────────────────────────────────────────────────────────────

const call = (id: string, input: SentInput, files: readonly SentOutputFile[]): Sent => ({
  toolCallId: id,
  state: 'output-available',
  input,
  output: { files: [...files] },
});

type ProjectOutputFile = Extract<SentOutputFile, { byteLength: number }>;

const project = (path: string, mimeType: string, byteLength: number): ProjectOutputFile => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  mimeType,
  byteLength,
});

/** A model file with the render the runtime writes beside it. */
const rendered = (file: ProjectOutputFile): ProjectOutputFile => ({
  ...file,
  render: { path: `${file.path}.render.webp` },
});

/** Where an export writes a source's file in a format: `.tau/artifacts/<call>__<source>-<format>/<stem>.<format>`. */
const exported = (call: string, source: string, format: string): string => {
  const stem = source.slice(source.lastIndexOf('/') + 1, source.lastIndexOf('.'));
  return `.tau/artifacts/${call}__${source.replaceAll('/', '_')}-${format}/${stem}.${format}`;
};

const holderStl = exported('call_1', 'models/card-holder.ts', 'stl');
const holderStep = exported('call_2', 'models/card-holder.ts', 'step');

/** The mixed set of the canvas: three pictures, one part in two formats, a drawing. */
const mixedSet = call(
  'mixed',
  {
    caption: 'Card holder: print files, renders and the drawing',
    files: [
      { path: 'renders/card-holder-isometric.png' },
      { path: 'renders/card-holder-side.png' },
      { path: 'renders/card-holder-slot.png' },
      { path: holderStl, source: 'models/card-holder.ts' },
      { path: holderStep, source: 'models/card-holder.ts' },
      { path: 'docs/card-holder-drawing.pdf' },
    ],
  },
  [
    project('renders/card-holder-isometric.png', 'image/png', 40 * kilobyte),
    project('renders/card-holder-side.png', 'image/png', 38 * kilobyte),
    project('renders/card-holder-slot.png', 'image/png', 36 * kilobyte),
    rendered(project(holderStl, 'model/stl', Math.round(3.8 * megabyte))),
    rendered(project(holderStep, 'model/step', 912 * kilobyte)),
    project('docs/card-holder-drawing.pdf', 'application/pdf', 340 * kilobyte),
  ],
);

const single = (file: ProjectOutputFile): Sent =>
  call('single', { caption: 'The file you asked for', files: [{ path: file.path }] }, [file]);

const capture = (character: string, format = 'png'): string => `attachments/${character.repeat(64)}.${format}`;

const statAs = (sizes: Readonly<Record<string, number | 'missing' | 'pending'>>) => {
  mocks.stat.mockImplementation(async (path: string) => {
    const size = sizes[path];
    if (size === 'missing') {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }
    return size === 'pending'
      ? { type: 'file', size: 1, mtimeMs: 0, pending: true }
      : { type: 'file', size: size ?? 0, mtimeMs: 0 };
  });
};

/** Every stat answers with the receipt's size. */
const statAsSent = (part: Sent): void => {
  statAs(
    Object.fromEntries(
      part.output.files.flatMap((file) => ('byteLength' in file ? [[file.path, file.byteLength]] : [])),
    ),
  );
};

const show = async (part: SendFilesInvocation) => {
  const view = render(<ChatMessageToolSendFiles part={admittedForTest(part)} />);
  if (part.state === 'output-available') {
    await waitFor(() => {
      expect(mocks.stat.mock.calls.length + mocks.exists.mock.calls.length).toBeGreaterThan(0);
    });
    await act(async () => undefined);
  }
  return view;
};

const card = (): HTMLElement => screen.getByRole('group');

/** The names of the card's tab stops, in order. */
const tabOrder = async (count: number): Promise<string[]> => {
  const user = userEvent.setup();
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each tab moves from where the last one left focus
    await user.tab();
    names.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '');
  }
  return names;
};

const createObjectURL = vi.fn((_blob: Blob) => `blob:object-${String(createObjectURL.mock.calls.length)}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.messages = [];
  mocks.exists.mockResolvedValue(true);
  mocks.readFile.mockResolvedValue(new Uint8Array([137, 80, 78, 71]));
  mocks.capabilitiesActor = createActor(createMachine({ context: { capabilities } })).start();
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Tests ───────────────────────────────────────────────────────────────────

describe('ChatMessageToolSendFiles', () => {
  describe('in flight', () => {
    it('should say it is sending files while the input streams', async () => {
      await show({ toolCallId: 's', state: 'input-streaming', input: { caption: 'Pri', files: [{ path: 'ex' }] } });

      expect(screen.getByText('Sending')).toBeInTheDocument();
      expect(screen.getByText('files…')).toBeInTheDocument();
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
    });

    it('should name one file, and count several, once the input is known', async () => {
      const view = await show({
        toolCallId: 's',
        state: 'input-available',
        input: { caption: 'Netlist', files: [{ path: 'exports/netlist.txt' }] },
      });
      expect(screen.getByText('netlist.txt…')).toBeInTheDocument();
      view.unmount();

      await show({
        toolCallId: 's',
        state: 'input-available',
        input: { caption: 'Bin', files: [{ path: 'a.stl' }, { path: 'a.step' }, { path: capture('a') }] },
      });
      expect(screen.getByText('3 files…')).toBeInTheDocument();
    });

    it('should name a capture by the caption and its place, never by its stored name', async () => {
      await show({
        toolCallId: 's',
        state: 'input-available',
        input: { caption: 'Bracket from above', files: [{ path: capture('b', 'webp') }] },
      });

      expect(screen.getByText('bracket-from-above-1.webp…')).toBeInTheDocument();
      expect(document.body.textContent).not.toContain('bbbb');
    });
  });

  describe('failed', () => {
    const failed = (errorCode: string, message: string, files: SentInput['files']): SendFilesInvocation => ({
      toolCallId: 'f',
      state: 'output-error',
      input: { caption: 'Files', files },
      errorText: JSON.stringify({ success: false, errorCode, message }),
    });

    it('should say what could not be sent and why, from the shared table', async () => {
      await show(failed('FILE_NOT_FOUND', 'Not found: exports/netlist.txt', [{ path: 'exports/netlist.txt' }]));

      expect(screen.getByRole('button')).toHaveTextContent('Couldn’t send netlist.txt · not found');
      expect(document.body.textContent).not.toContain('exports/');
    });

    it.each([
      ['a/b.stl is larger than 256 MiB and cannot be downloaded.', 'too large', 'larger than 256 MB'],
      ['parts is a folder. Name its files or send an archive.', 'not a file', 'One of the paths is a folder'],
      ['a/b.stl is listed twice.', 'listed twice', 'One file is listed twice.'],
      [
        'a.pdf is not an image a view can show. A view is a capture or a project image.',
        'not an image',
        'isn’t an image',
      ],
      [
        'No file has the source of view "Top". Give that part\'s files the same source.',
        'view without a file',
        'none of the files',
      ],
    ])('should give a validation failure its own words: %s', async (message, reason, sentence) => {
      const user = userEvent.setup();
      await show(failed('VALIDATION_ERROR', message, [{ path: 'a/b.stl' }, { path: 'a/b.step' }]));
      const row = screen.getByRole('button');

      expect(row).toHaveTextContent(`Couldn’t send 2 files · ${reason}`);
      await user.click(row);
      expect(screen.getByText(new RegExp(sentence, 'u'))).toBeInTheDocument();
      expect(document.body.textContent).not.toContain('a/b.stl');
    });

    it('should read a stop as the person’s', async () => {
      await show({
        toolCallId: 'f',
        state: 'output-error',
        input: { caption: 'Files', files: [{ path: 'a.stl' }] },
        errorText: JSON.stringify({ success: false, errorCode: 'USER_INTERRUPTED', message: 'Stopped' }),
      });

      expect(screen.getByRole('button')).toHaveTextContent('Stopped');
    });
  });

  describe('display kinds, one file', () => {
    it('should make one text file one row, its format the only control', async () => {
      const part = single(project('exports/netlist.txt', 'text/plain', kilobyte));
      statAsSent(part);
      await show(part);

      expect(card()).toHaveAccessibleName('The file you asked for');
      expect(card()).toHaveAttribute('data-layout', 'row');
      expect(
        within(card())
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual(['Download netlist.txt, 1.0 KB']);
      expect(within(card()).getByText('netlist')).toBeInTheDocument();
      expect(within(card()).getByRole('button', { name: 'Download netlist.txt, 1.0 KB' })).toHaveTextContent(
        'TXT1.0 KB',
      );
    });

    it('should lead an STL with its render and open it from its name', async () => {
      const path = exported('call_1', 'models/bracket.ts', 'stl');
      const part = single(rendered(project(path, 'model/stl', 2 * megabyte)));
      statAsSent(part);
      await show(part);

      await waitFor(() => {
        expect(card().querySelector('[data-slot="model-render"] img')).not.toBeNull();
      });
      expect(card().querySelector('[data-slot="model-render"]')).toHaveAttribute('aria-hidden', 'true');
      expect(mocks.readFile).toHaveBeenCalledWith(`/projects/p1/${path}.render.webp`);
      expect(await tabOrder(2)).toEqual(['Open bracket.stl in the viewer', 'Download bracket.stl, 2.0 MB']);
      await userEvent.setup().keyboard('{Shift>}{Tab}{/Shift}{Enter}');
      expect(mocks.send).toHaveBeenCalledWith({ type: 'openInViewer', entryPath: path });
      expect(mocks.capture).toHaveBeenCalledWith('chat_file_opened', { kind: 'model', count: 1 });
    });

    it('should lead a STEP with no render with its format tile, and still open it', async () => {
      const part = single(project('parts/plate.step', 'model/step', 200 * kilobyte));
      statAsSent(part);
      await show(part);

      expect(card().querySelector('[data-slot="delivery-tile"]')).not.toBeNull();
      expect(card().querySelector('[data-slot="model-render"]')).toBeNull();
      expect(within(card()).getByRole('button', { name: 'Open plate.step in the viewer' })).toBeInTheDocument();
    });

    it.each([
      ['exports/bundle.zip', 'application/zip', 'ZIP'],
      ['docs/plate.pdf', 'application/pdf', 'PDF'],
      ['site/index.html', 'text/html', 'HTML'],
      ['drawings/plate.svg', 'image/svg+xml', 'SVG'],
    ])('should show %s as a file: a tile, a plain name and its format', async (path, mimeType, words) => {
      const part = single(project(path, mimeType, 3 * kilobyte));
      statAsSent(part);
      await show(part);

      expect(card().querySelector('[data-slot="delivery-tile"]')).not.toBeNull();
      expect(card().querySelector('[data-slot="delivery-row"]')).toHaveAttribute('data-kind', 'file');
      expect(within(card()).queryByRole('button', { name: /in the viewer$/u })).not.toBeInTheDocument();
      expect(within(card()).getByRole('button', { name: /^Download / })).toHaveTextContent(`${words}3.0 KB`);
    });

    it('should show one image at reading size with its line and a labelled Download', async () => {
      const part = single(project('renders/photo.png', 'image/png', 2 * kilobyte));
      statAsSent(part);
      await show(part);

      expect(within(card()).getByRole('button', { name: 'Open photo.png' })).toBeInTheDocument();
      expect(card()).toHaveTextContent('photo.png · Image · 2.0 KB');
      const download = within(card()).getByRole('button', { name: 'Download photo.png' });
      expect(download).toHaveTextContent('Download');
      await userEvent.setup().click(download);
      expect(mocks.downloadExportArtifactSet).toHaveBeenCalledWith(
        [{ name: 'photo.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
        { singleFileName: 'photo.png', archiveName: 'the-file-you-asked-for.zip' },
      );
    });

    it('should make an image past the image cap a file row', async () => {
      const part = single(project('renders/huge.png', 'image/png', 5 * megabyte));
      statAsSent(part);
      await show(part);

      expect(card()).toHaveAttribute('data-layout', 'row');
      expect(within(card()).getByRole('button', { name: 'Download huge.png, 5.0 MB' })).toBeInTheDocument();
    });
  });

  describe('sets', () => {
    it('should lay out the mixed set as the canvas does, in its tab order', async () => {
      statAsSent(mixedSet);
      await show(mixedSet);

      expect(card()).toHaveAccessibleName('Card holder: print files, renders and the drawing');
      expect(within(card()).getByRole('list', { name: 'Images' })).toBeInTheDocument();
      const files = within(card()).getByRole('list', { name: 'Files' });
      expect(within(files).getAllByRole('listitem')).toHaveLength(2);
      expect(await tabOrder(8)).toEqual([
        'Download all 6 files',
        'Open card-holder-isometric.png',
        'Open card-holder-side.png',
        'Open card-holder-slot.png',
        'Open card-holder.stl in the viewer',
        'Download card-holder.stl, 3.8 MB',
        'Download card-holder.step, 912.0 KB',
        'Download card-holder-drawing.pdf, 340.0 KB',
      ]);
    });

    it('should draw a part’s render once, however many formats it has', async () => {
      statAsSent(mixedSet);
      await show(mixedSet);

      await waitFor(() => {
        expect(card().querySelectorAll('[data-slot="model-render"]')).toHaveLength(1);
      });
    });

    it('should save every file under the names the card lists, in one archive named by the caption', async () => {
      statAsSent(mixedSet);
      await show(mixedSet);
      await userEvent.setup().click(within(card()).getByRole('button', { name: 'Download all 6 files' }));

      expect(mocks.downloadExportArtifactSet).toHaveBeenCalledWith(
        [
          'card-holder-isometric.png',
          'card-holder-side.png',
          'card-holder-slot.png',
          'card-holder.stl',
          'card-holder.step',
          'card-holder-drawing.pdf',
        ].map((name): unknown => expect.objectContaining({ name })),
        {
          singleFileName: 'card-holder-isometric.png',
          archiveName: 'card-holder-print-files-renders-and-the-drawing.zip',
        },
      );
      expect(mocks.readRawBytes).toHaveBeenCalledWith(holderStl, { sizeLimit: 256 * megabyte });
      expect(mocks.capture).toHaveBeenCalledWith('chat_files_downloaded', { kind: 'all', count: 6 });
    });

    it('should save one format under its own name', async () => {
      statAsSent(mixedSet);
      await show(mixedSet);
      await userEvent
        .setup()
        .click(within(card()).getByRole('button', { name: 'Download card-holder.step, 912.0 KB' }));

      expect(mocks.downloadExportArtifactSet).toHaveBeenCalledWith(
        [expect.objectContaining({ name: 'card-holder.step' })],
        {
          singleFileName: 'card-holder.step',
          archiveName: 'card-holder-print-files-renders-and-the-drawing.zip',
        },
      );
    });

    it('should toast, in the person’s words, when a file cannot be read', async () => {
      statAsSent(mixedSet);
      mocks.readRawBytes.mockRejectedValueOnce(new Error('ENOENT'));
      await show(mixedSet);
      await userEvent
        .setup()
        .click(within(card()).getByRole('button', { name: 'Download card-holder-drawing.pdf, 340.0 KB' }));

      expect(mocks.toastError).toHaveBeenCalledWith(
        'Couldn’t read card-holder-drawing.pdf. It may have been moved or deleted.',
      );
    });

    it('should hold twelve files of four parts as four rows and twelve controls, with no scroll region', async () => {
      const names = ['bin', 'tray', 'lid', 'divider'];
      const files = names.flatMap((name) => ['stl', 'step', '3mf'].map((format) => `exports/${name}.${format}`));
      const part = call(
        'twelve',
        { caption: 'Organizer, every part', files: files.map((path) => ({ path })) },
        files.map((path) => project(path, 'application/octet-stream', 10 * kilobyte)),
      );
      statAsSent(part);
      await show(part);

      const list = within(card()).getByRole('list', { name: 'Files' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(4);
      expect(within(list).getAllByRole('button', { name: /^Download / })).toHaveLength(12);
      expect(within(list).getAllByRole('button', { name: /in the viewer$/u })).toHaveLength(4);
      expect(card().querySelector('[data-slot="capped-list"]')).toBeNull();
    });

    it('should keep any path, call id and tool name off the card', async () => {
      statAsSent(mixedSet);
      await show(mixedSet);

      expect(card().textContent).not.toMatch(/\.tau|call_|send_files|artifacts|renders\//u);
      for (const element of card().querySelectorAll('[title]')) {
        expect(element.getAttribute('title')).not.toMatch(/\.tau|call_/u);
      }
    });
  });

  describe('views', () => {
    const holderViews = call(
      'views',
      {
        caption: 'Card holder: print files and two details',
        files: [
          { path: holderStl, source: 'models/card-holder.ts' },
          { path: holderStep, source: 'models/card-holder.ts' },
        ],
        views: [
          { path: capture('a', 'webp'), label: 'Cable notch', source: 'models/card-holder.ts' },
          { path: 'drawings/slot.png', label: 'Card slot, from above', source: 'models/card-holder.ts' },
        ],
      },
      [
        rendered(project(holderStl, 'model/stl', Math.round(3.8 * megabyte))),
        project(holderStep, 'model/step', 912 * kilobyte),
      ],
    );

    it('should stand labelled views over the part, as tiles named by their labels, outside "Download all"', async () => {
      statAsSent(holderViews);
      await show(holderViews);

      const views = within(card()).getByRole('list', { name: 'Views' });
      expect(
        within(views)
          .getAllByRole('button')
          .map((button) => button.getAttribute('aria-label')),
      ).toEqual(['Open Cable notch', 'Open Card slot, from above']);
      expect(views).toHaveTextContent('Cable notch');
      expect(await tabOrder(6)).toEqual([
        'Download all 2 files',
        'Open Cable notch',
        'Open Card slot, from above',
        'Open card-holder.stl in the viewer',
        'Download card-holder.stl, 3.8 MB',
        'Download card-holder.step, 912.0 KB',
      ]);
    });

    it('should divide the card by source when views show several parts', async () => {
      const cube = exported('call_3', 'models/pen-cube.ts', 'stl');
      const divided = call(
        'divided',
        {
          caption: 'Both parts, with a view of each, and the drawing',
          files: [
            { path: holderStl, source: 'models/card-holder.ts' },
            { path: cube, source: 'models/pen-cube.ts' },
            { path: 'docs/drawing.pdf' },
          ],
          views: [
            { path: capture('a'), label: 'Cable notch', source: 'models/card-holder.ts' },
            { path: capture('b'), label: 'Pen slot', source: 'models/pen-cube.ts' },
          ],
        },
        [
          project(holderStl, 'model/stl', 3 * megabyte),
          project(cube, 'model/stl', 2 * megabyte),
          project('docs/drawing.pdf', 'application/pdf', 300 * kilobyte),
        ],
      );
      statAsSent(divided);
      await show(divided);

      expect(
        within(card())
          .getAllByRole('list')
          .map((list) => list.getAttribute('aria-label')),
      ).toEqual([
        'Views of card-holder',
        'Files of card-holder',
        'Views of pen-cube',
        'Files of pen-cube',
        'Other files',
      ]);
    });

    it('should grey a view whose bytes are not here and keep its label', async () => {
      mocks.readFile.mockImplementation(async (path: string) => {
        if (path.includes('a'.repeat(64))) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
        return new Uint8Array([1]);
      });
      statAsSent(holderViews);
      await show(holderViews);

      expect(
        await within(card()).findByRole('img', { name: 'Cable notch: Not available on this device yet' }),
      ).toBeInTheDocument();
      expect(within(card()).queryByRole('button', { name: 'Open Cable notch' })).not.toBeInTheDocument();
    });
  });

  describe('states', () => {
    it('should show a changed file at its current size and say so', async () => {
      const part = single(project('exports/plate.stl', 'model/stl', 2 * megabyte));
      statAs({ 'exports/plate.stl': 3 * megabyte });
      await show(part);

      expect(await within(card()).findByRole('button', { name: 'Download plate.stl, 3.0 MB' })).toBeInTheDocument();
      expect(card()).toHaveTextContent('STL · Changed since it was sent');
    });

    it('should take the control from a file that is gone and say why, muting a part with nothing left', async () => {
      const part = single(project('exports/plate.step', 'model/step', 2 * megabyte));
      statAs({ 'exports/plate.step': 'missing' });
      await show(part);

      await waitFor(() => {
        expect(card()).toHaveTextContent('STEP · No longer in the project');
      });
      expect(within(card()).queryAllByRole('button')).toEqual([]);
      expect(within(card()).getByText('plate')).toHaveClass('text-muted-foreground');
      expect(card().querySelector('[data-slot="delivery-row"]')).toHaveAttribute('data-state', 'gone');
    });

    it('should say a file not yet on this device is not here yet', async () => {
      const part = single(project('exports/plate.stl', 'model/stl', 2 * megabyte));
      statAs({ 'exports/plate.stl': 'pending' });
      await show(part);

      await waitFor(() => {
        expect(card()).toHaveTextContent('STL · Not available on this device yet');
      });
    });

    it('should hold a format that downloads beside one that has gone, and count only what is left', async () => {
      statAs({ [holderStl]: Math.round(3.8 * megabyte), [holderStep]: 'missing' });
      await show(mixedSet);

      await waitFor(() => {
        expect(card()).toHaveTextContent('STEP · No longer in the project');
      });
      expect(within(card()).getByRole('button', { name: 'Download all 5 files' })).toBeInTheDocument();
      expect(within(card()).queryByRole('button', { name: /card-holder\.step/u })).not.toBeInTheDocument();
      expect(within(card()).getByRole('button', { name: 'Download card-holder.stl, 3.8 MB' })).toBeInTheDocument();
    });

    it('should announce nothing: the card has no live region', async () => {
      statAs({ [holderStl]: 'missing' });
      await show(mixedSet);

      expect(document.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    });
  });

  describe('captures', () => {
    it('should show a presented capture by its card picture and save it under the name from the caption', async () => {
      const reference = capture('c');
      mocks.messages = [
        {
          id: 'm1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-screenshot',
              toolCallId: 'shot',
              state: 'output-available',
              input: { targetFile: 'main.ts' },
              output: {
                images: [
                  {
                    view: '3d',
                    angle: 'isometric',
                    path: reference,
                    mimeType: 'image/png',
                    byteLength: 10,
                    sha256: 'c'.repeat(64),
                    cardPicture: { path: capture('d', 'webp') },
                  },
                ],
              },
            },
          ],
        },
      ];
      const part = call('caps', { caption: 'Bracket from above', files: [{ path: reference }] }, [
        { path: reference, name: 'bracket-from-above-1.png', mimeType: 'image/png' },
      ]);
      await show(part);

      expect(within(card()).getByRole('button', { name: 'Open bracket-from-above-1.png' })).toBeInTheDocument();
      await waitFor(() => {
        expect(mocks.readFile).toHaveBeenCalledWith(`${directory}/${'d'.repeat(64)}.webp`);
      });
      await userEvent.setup().click(within(card()).getByRole('button', { name: 'Download bracket-from-above-1.png' }));
      expect(mocks.downloadExportArtifactSet).toHaveBeenCalledWith(
        [expect.objectContaining({ name: 'bracket-from-above-1.webp', mimeType: 'image/webp' })],
        expect.anything(),
      );
    });
  });

  describe('the carousel', () => {
    it('should open a delivered picture at its place among the chat’s images and save the slide under its name', async () => {
      const shot = {
        type: 'tool-screenshot',
        toolCallId: 'shot',
        state: 'output-available',
        input: { targetFile: 'main.ts' },
        output: { images: [{ view: '3d', angle: 'isometric', dataUrl: 'data:image/png;base64,AA==' }] },
      };
      const delivered = { type: 'tool-send_files', ...mixedSet };
      mocks.messages = [{ id: 'm1', role: 'assistant', parts: [shot, delivered] }] satisfies readonly unknown[];
      statAsSent(mixedSet);
      const saved: string[] = [];
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(function (this: HTMLAnchorElement) {
          saved.push(this.download);
        });
      try {
        render(
          <ChatImageCarouselProvider>
            <ChatMessageToolSendFiles part={admittedForTest(mixedSet)} />
          </ChatImageCarouselProvider>,
        );
        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'Open card-holder-side.png' }));

        expect(await screen.findByText('3 / 4')).toBeInTheDocument();
        const download = await screen.findByRole('button', { name: 'Download card-holder-side.png' });
        await waitFor(() => {
          expect(download).toBeEnabled();
        });
        await user.click(download);
        expect(saved).toEqual(['card-holder-side.png']);
        expect(mocks.capture).toHaveBeenCalledWith('chat_files_downloaded', { kind: 'image', count: 1 });
      } finally {
        click.mockRestore();
      }
    });
  });

  describe('the transcript', () => {
    it('should serialize the call with its sources and labels and the receipt with sizes and renders', async () => {
      const { serializeMessage } = await import('#utils/chat.utils.js');
      const text = serializeMessage({
        id: 'm',
        role: 'assistant',
        parts: [{ type: 'tool-send_files', ...mixedSet }],
      } as unknown as MyUIMessage);

      expect(text).toContain('caption: Card holder: print files, renders and the drawing');
      expect(text).toContain(`file: ${holderStl} (source: models/card-holder.ts)`);
      expect(text).toContain(
        `card-holder.stl: ${holderStl} (model/stl, ${String(Math.round(3.8 * megabyte))} bytes), render ${holderStl}.render.webp`,
      );
    });
  });
});
