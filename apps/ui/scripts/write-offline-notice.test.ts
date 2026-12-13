// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tauInlineScriptHashes } from '#lib/inline-script-hashes.js';
import { clientFactsScript } from '#lib/client-facts.js';
import { appStartUrl, offlineNoticeFile } from '#lib/route-classes.js';
import { renderOfflineNotice } from '#offline/offline-notice.js';
import { writeOfflineNotice } from '#scripts/write-offline-notice.ts';

let client: string;

const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(client, file)), { recursive: true });
  writeFileSync(join(client, file), text);
};

const homeShell = (head: string): string =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/>${head}<script>window.ENV = {}</script></head><body><main></main><script type="module">import "/assets/entry.client-A.js";</script></body></html>`;

beforeEach(() => {
  client = mkdtempSync(join(tmpdir(), 'write-offline-notice-'));
});

afterEach(() => {
  rmSync(client, { recursive: true, force: true });
});

describe('writeOfflineNotice (offline-first course review Q4 A)', () => {
  it("should write the notice from the Home shell's stylesheets and theme script, and nothing else of it", () => {
    write(
      '__shell/home/index.html',
      homeShell(
        `<link rel="modulepreload" href="/assets/root-B.js"/><link rel="stylesheet" href="/assets/root-Ab12.css"/><script>${clientFactsScript}</script>`,
      ),
    );

    expect(writeOfflineNotice(client)).toBe(offlineNoticeFile);

    expect(readFileSync(join(client, offlineNoticeFile), 'utf8')).toBe(
      renderOfflineNotice({ stylesheets: ['/assets/root-Ab12.css'], clientFactsScript, homeHref: appStartUrl }),
    );
    // Home is the installed app's start URL, which the worker answers from the Home shell offline.
    expect(readFileSync(join(client, offlineNoticeFile), 'utf8')).toContain(`<a href="${appStartUrl}"`);
    // The script it copies is the one whose hash is listed, so the notice adds no unlisted inline script.
    expect(`'sha256-${createHash('sha256').update(clientFactsScript).digest('base64')}'`).toBe(
      tauInlineScriptHashes.clientFacts,
    );
  });

  it('should fail the build when the Home shell has no stylesheet or no theme script', () => {
    write('__shell/home/index.html', homeShell(`<script>${clientFactsScript}</script>`));
    expect(() => writeOfflineNotice(client)).toThrow(/no stylesheet/u);
    write('__shell/home/index.html', homeShell('<link rel="stylesheet" href="/assets/root-Ab12.css"/>'));
    expect(() => writeOfflineNotice(client)).toThrow(/theme script/u);
    expect(existsSync(join(client, offlineNoticeFile))).toBe(false);
  });
});
