import { defineConfig } from 'tsdown';

/** Chrome refuses a content script that holds a Unicode noncharacter, and the Lezer parsers do (U+FFFF). */
const asciiOutput = {
  name: 'ascii-output',
  generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>): void {
    for (const file of Object.values(bundle)) {
      file.code &&= file.code.replaceAll(/[^\0-\u007F]/gu, (character) =>
        [...Array.from({ length: character.length }).keys()]
          // oxlint-disable-next-line unicorn/prefer-code-point -- A `\u` escape holds one UTF-16 unit, not a code point.
          .map((index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`)
          .join(''),
      );
    }
  },
};

/** `dist` is the unpacked extension. A content script is a classic script, so everything goes into one file. */
export default defineConfig({
  entry: ['src/content.ts'],
  format: 'iife',
  platform: 'browser',
  target: 'chrome134',
  outDir: 'dist',
  outExtensions: () => ({ js: '.js' }),
  outputOptions: { entryFileNames: '[name].js', codeSplitting: false },
  deps: { alwaysBundle: [/./u], onlyBundle: false },
  plugins: [asciiOutput],
  copy: [{ from: 'public/*', to: 'dist' }],
  clean: true,
  dts: false,
  minify: true,
  sourcemap: false,
  tsconfig: 'tsconfig.lib.json',
});
