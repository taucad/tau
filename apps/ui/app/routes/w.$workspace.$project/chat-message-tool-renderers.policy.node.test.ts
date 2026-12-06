// @vitest-environment node
/*
 * T-SEAM and T-REGISTRY (chat tool part isolation blueprint R4, R5, TPI-1, TPI-6). A tool card mounts only through the
 * renderer map, inside `ChatPart`: no file other than `chat-message-tool-renderers.tsx` imports a `chat-message-tool-*`
 * card, and no file other than the message (which mounts each card in its `ChatPart`) and the packages panel imports
 * the renderer map, which would mount a card outside `ChatPart` as surely. Cards may compose each other (the question card falls back to the external card), a type-only import mounts
 * nothing, a lower-case export (`sanitizeAgentPath`) is a helper, not a card, and tests mount cards directly. A
 * conformance test, not an oxlint `no-restricted-imports` override: an override's options replace the base rule's for
 * the files it matches, which would drop apps/ui's own import patterns (blueprint, "Adding a tool").
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { uiMessageTools } from '@taucad/chat';
import { toolPartRenderers } from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';

const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const seam = 'routes/w.$workspace.$project/chat-message-tool-renderers.tsx';

/** Files that are not shipped code: tests, type tests, test helpers and fixtures. */
const isTestFile = (path: string): boolean => /\.(?:test|test-d|test-utils|fixture)\.[cm]?[jt]sx?$/u.test(path);

/** A card module: `chat-message-tool-<name>`, other than the seam itself. */
const cardModulePattern = /(?:^|\/)chat-message-tool-(?!renderers(?:\.|$))[\w-]+(?:\.[jt]sx?)?$/u;

/** The renderer map's module: the seam itself. */
const seamModulePattern = /(?:^|\/)chat-message-tool-renderers(?:\.[jt]sx?)?$/u;

/** The files that may import the renderer map's values: the message, which mounts each card in its `ChatPart`. */
const seamImporters: ReadonlySet<string> = new Set([
  'routes/w.$workspace.$project/chat-message.tsx',
  'routes/w.$workspace.$project/packages-panel.tsx',
]);

/** Static `import … from` and `export … from` clauses, and dynamic `import(…)`. */
const staticImportPattern = /\b(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gsu;
const dynamicImportPattern = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/gu;

/** Whether a file may import cards: the seam, or a card composing another card. */
const mayImportCards = (path: string): boolean => path === seam || cardModulePattern.test(path.replace(/\.tsx?$/u, ''));

/** The value names a clause brings in: a card is a PascalCase component, and a namespace or default can be any. */
const importedValues = (clause: string): string[] => {
  const names: string[] = [];
  const braces = /\{([^}]*)\}/su.exec(clause);
  for (const item of braces?.[1]?.split(',') ?? []) {
    const entry = item.trim();
    if (entry !== '' && !entry.startsWith('type ')) {
      names.push(entry.split(/\s+as\s+/u)[0]!.trim());
    }
  }
  const outside = clause
    .replace(/\{[^}]*\}/su, '')
    .replaceAll(',', ' ')
    .trim();
  if (outside.startsWith('*')) {
    names.push('*');
  } else if (outside !== '') {
    names.push(`default:${outside}`);
  }
  return names;
};

const isCardName = (name: string): boolean => name === '*' || name.startsWith('default:') || /^[A-Z]/u.test(name);

/** Whether a file may import values from this module: a card's only from the seam or a card, the seam's only from its importers. */
const mayImport = (path: string, specifier: string): boolean => {
  if (seamModulePattern.test(specifier)) {
    return seamImporters.has(path);
  }
  return !cardModulePattern.test(specifier) || mayImportCards(path);
};

/**
 * Every import of a card outside the seam, and of the renderer map outside its importers.
 *
 * @param sources - Source text by path relative to `apps/ui/app`.
 * @returns One line per violation.
 */
const seamViolations = (sources: ReadonlyMap<string, string>): string[] => {
  const violations: string[] = [];
  for (const [path, source] of sources) {
    if (isTestFile(path)) {
      continue;
    }
    for (const match of source.matchAll(staticImportPattern)) {
      const typeOnly = match[2];
      const clause = match[3] ?? '';
      const specifier = match[4] ?? '';
      if (mayImport(path, specifier) || typeOnly !== undefined) {
        continue;
      }
      // Any value of the renderer map mounts a card; of a card module, only a component does.
      const values = importedValues(clause);
      const cards = seamModulePattern.test(specifier) ? values : values.filter((name) => isCardName(name));
      if (cards.length > 0) {
        violations.push(`${path} imports ${cards.join(', ')} from ${specifier}`);
      }
    }
    for (const match of source.matchAll(dynamicImportPattern)) {
      const specifier = match[1] ?? '';
      if (!mayImport(path, specifier)) {
        violations.push(`${path} loads ${specifier}`);
      }
    }
  }
  return violations;
};

const appSources = (): Map<string, string> => {
  const sources = new Map<string, string>();
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (/\.[cm]?[jt]sx?$/u.test(entry.name)) {
        sources.set(relative(appRoot, path).split(sep).join('/'), readFileSync(path, 'utf8'));
      }
    }
  };
  walk(appRoot);
  return sources;
};

describe('the tool part seam (T-SEAM)', () => {
  it('should mount every chat-message-tool card only through the renderer map, and the map only from the message', () => {
    const sources = appSources();
    expect(sources.has(seam)).toBe(true);
    expect(seamViolations(sources)).toEqual([]);
  });

  it('should fail on a stray card import from another file', () => {
    const stray = new Map([
      [
        'components/chat/stray-card.tsx',
        "import { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';",
      ],
      [
        'routes/w.$workspace.$project/stray-relative.tsx',
        "import { ChatMessageToolGrep as Grep } from './chat-message-tool-grep';",
      ],
      [
        'routes/w.$workspace.$project/stray-namespace.tsx',
        "import * as cards from '#routes/w.$workspace.$project/chat-message-tool-grep.js';",
      ],
      [
        'routes/w.$workspace.$project/stray-lazy.tsx',
        "const Grep = lazy(() => import('#routes/w.$workspace.$project/chat-message-tool-grep.js'));",
      ],
      [
        'routes/stray-export.ts',
        "export { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';",
      ],
      [
        'routes/w.$workspace.$project/seam-user.tsx',
        "import { toolPartRenderers } from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';",
      ],
      [
        'components/chat/seam-relative.tsx',
        "import { dynamicToolPartRenderer as card } from './chat-message-tool-renderers';",
      ],
      [
        'components/chat/seam-lazy.tsx',
        "const map = await import('#routes/w.$workspace.$project/chat-message-tool-renderers.js');",
      ],
    ]);
    expect(seamViolations(stray)).toEqual([
      'components/chat/stray-card.tsx imports ChatMessageToolGrep from #routes/w.$workspace.$project/chat-message-tool-grep.js',
      'routes/w.$workspace.$project/stray-relative.tsx imports ChatMessageToolGrep from ./chat-message-tool-grep',
      'routes/w.$workspace.$project/stray-namespace.tsx imports * from #routes/w.$workspace.$project/chat-message-tool-grep.js',
      'routes/w.$workspace.$project/stray-lazy.tsx loads #routes/w.$workspace.$project/chat-message-tool-grep.js',
      'routes/stray-export.ts imports ChatMessageToolGrep from #routes/w.$workspace.$project/chat-message-tool-grep.js',
      'routes/w.$workspace.$project/seam-user.tsx imports toolPartRenderers from #routes/w.$workspace.$project/chat-message-tool-renderers.js',
      'components/chat/seam-relative.tsx imports dynamicToolPartRenderer from ./chat-message-tool-renderers',
      'components/chat/seam-lazy.tsx loads #routes/w.$workspace.$project/chat-message-tool-renderers.js',
    ]);
  });

  it('should allow the seam, its importers, a card composing a card, a type-only import, a helper and a test', () => {
    const allowed = new Map([
      [seam, "import { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';"],
      [
        'routes/w.$workspace.$project/chat-message-tool-ask-questions.tsx',
        "import { ChatMessageToolExternal } from '#routes/w.$workspace.$project/chat-message-tool-external.js';",
      ],
      [
        'components/chat/typed.tsx',
        "import type { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';",
      ],
      [
        'components/chat/helper.tsx',
        "import { sanitizeAgentPath, type AcpFacts } from '#routes/w.$workspace.$project/chat-message-tool-external.js';",
      ],
      [
        'routes/w.$workspace.$project/chat-message.tsx',
        "import { toolPartRenderers } from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';",
      ],
      [
        'components/chat/typed-seam.tsx',
        "import type { ToolPartRenderers } from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';",
      ],
      [
        'routes/w.$workspace.$project/chat-message-tool-renderers.test-d.ts',
        "import { toolPartRenderers } from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';",
      ],
      [
        'routes/w.$workspace.$project/chat-message-tool-grep.test.tsx',
        "import { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';",
      ],
    ]);
    expect(seamViolations(allowed)).toEqual([]);
  });
});

describe('the renderer map (T-REGISTRY)', () => {
  it("should hold exactly the registry's tools", () => {
    expect(Object.keys(toolPartRenderers).toSorted()).toEqual(Object.keys(uiMessageTools).toSorted());
  });
});
