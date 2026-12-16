import { describe, expect, it } from 'vitest';
import { kernelConfigurations } from '@taucad/types/constants';
import { getIconIdForFilename } from '#icons/file-extension-icon.js';

describe('getIconIdForFilename', () => {
  it('prefers a whole-filename match over the extension', () => {
    expect(getIconIdForFilename('tau.json')).toBe('tau');
    expect(getIconIdForFilename('package.json')).toBe('npm');
    expect(getIconIdForFilename('readme.md')).toBe('readme.md');
  });

  it('matches filenames inside a path by basename', () => {
    expect(getIconIdForFilename('nested/dir/tau.json')).toBe('tau');
    expect(getIconIdForFilename('packages/runtime/package.json')).toBe('npm');
  });

  it('matches filenames case-insensitively', () => {
    expect(getIconIdForFilename('README.md')).toBe('readme.md');
    expect(getIconIdForFilename('Tau.JSON')).toBe('tau');
  });

  it('does not match a filename rule on a partial or suffixed name', () => {
    expect(getIconIdForFilename('tau.jsonc')).toBeUndefined();
    expect(getIconIdForFilename('my-package.json')).toBeUndefined();
    expect(getIconIdForFilename('tsconfig.json')).toBeUndefined();
  });

  it('still resolves extensions through the existing chain', () => {
    expect(getIconIdForFilename('main.scad')).toBe('openscad');
    expect(getIconIdForFilename('main.kcl')).toBe('zoo');
    expect(getIconIdForFilename('main.ts')).toBe('typescript');
    expect(getIconIdForFilename('main.cs')).toBe('csharp');
    expect(getIconIdForFilename('main.py')).toBe('python');
    expect(getIconIdForFilename('kernel.wasm')).toBe('webassembly');
    expect(getIconIdForFilename('component.tsx')).toBe('react');
    expect(getIconIdForFilename('.gitignore')).toBe('git');
    expect(getIconIdForFilename('model.stp')).toBe('step');
    expect(getIconIdForFilename('model.step')).toBe('step');
  });

  it('resolves C sources to the C icon', () => {
    expect(getIconIdForFilename('firmware/main.c')).toBe('c');
    expect(getIconIdForFilename('MAIN.C')).toBe('c');
  });

  it('resolves shared .h headers to the C header icon', () => {
    expect(getIconIdForFilename('firmware/board.h')).toBe('c-header');
    expect(getIconIdForFilename('BOARD.H')).toBe('c-header');
  });

  it.each(['cpp', 'cc', 'cxx', 'c++', 'cppm', 'ixx', 'inl', 'ipp', 'tpp'])(
    'resolves .%s to the C++ icon',
    (extension) => {
      expect(getIconIdForFilename(`firmware/ring_buffer.${extension}`)).toBe('cpp');
    },
  );

  it.each(['hpp', 'hh', 'hxx', 'h++'])('resolves .%s to the C++ header icon', (extension) => {
    expect(getIconIdForFilename(`firmware/ring_buffer.${extension}`)).toBe('cpp-header');
  });

  it('resolves an Arduino sketch to the Arduino icon', () => {
    expect(getIconIdForFilename('firmware/sketch.ino')).toBe('arduino');
  });

  it('resolves WebGPU shader sources to the WGSL and WESL icons', () => {
    expect(getIconIdForFilename('fields/plate.wgsl')).toBe('wgsl');
    expect(getIconIdForFilename('PLATE.WGSL')).toBe('wgsl');
    expect(getIconIdForFilename('lib/noise.wesl')).toBe('wesl');
  });

  it('resolves a sliced print container as G-code, not as its last extension', () => {
    expect(getIconIdForFilename('exports/pyramid.gcode.3mf')).toBe('gcode');
    expect(getIconIdForFilename('PYRAMID.GCODE.3MF')).toBe('gcode');
    expect(getIconIdForFilename('pyramid.gcode')).toBe('gcode');
    expect(getIconIdForFilename('pyramid.3mf')).toBe('3mf');
  });

  it('returns undefined for unmapped files', () => {
    expect(getIconIdForFilename('notes.txt')).toBeUndefined();
    expect(getIconIdForFilename('no-extension')).toBeUndefined();
  });

  // Replaces the unreachable kernel-extension branch this module used to carry:
  // a new kernel whose mainFile extension is unmapped fails here instead of
  // silently rendering the generic file icon.
  it.each(kernelConfigurations.map((kernel) => [kernel.id, kernel.mainFile] as const))(
    'resolves an icon for the %s mainFile (%s)',
    (_id, mainFile) => {
      expect(getIconIdForFilename(mainFile)).toBeDefined();
    },
  );
});
