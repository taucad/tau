import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  assertRootedPath,
  canonicalizePath,
  foldedPathKey,
  isSafeRelativePath,
  joinPath,
  joinRelativePath,
  normalizePath,
  parentDirectory,
  resolveRootedPath,
  resolveAuthorityPath,
} from '#path.utils.js';
import type { VirtualPathError } from '#path.utils.js';

describe('foldedPathKey', () => {
  it('gives two spellings of one file on a case-insensitive checkout one key', () => {
    expect(foldedPathKey('src/Main.ts')).toBe('src/main.ts');
    expect(foldedPathKey('./src//MAIN.ts')).toBe(foldedPathKey('src/main.ts'));
    /* Composed and decomposed forms of one name. */
    expect(foldedPathKey('caf\u00E9.ts')).toBe(foldedPathKey('cafe\u0301.ts'));
  });

  it('refuses what the rooted resolver refuses', () => {
    expect(() => foldedPathKey('../outside.ts')).toThrow();
    expect(() => foldedPathKey('/absolute.ts')).toThrow();
  });
});

describe('resolveRootedPath', () => {
  it('should normalize idempotently without escaping the selected root', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('.', '..', 'src', 'nested', 'file.ts', 'προσχέδιο'), { maxLength: 30 }),
        (segments) => {
          const input = segments.join('/');
          try {
            const normalized = resolveRootedPath(input);
            expect(resolveRootedPath(normalized)).toBe(normalized);
            expect(normalized.startsWith('/')).toBe(false);
            expect(normalized.split('/')).not.toContain('..');
          } catch (error) {
            expect(error).toMatchObject<Partial<VirtualPathError>>({ code: 'PATH_OUTSIDE_ROOT' });
          }
        },
      ),
    );
  });

  it.each([
    ['', ''],
    ['.', ''],
    ['./', ''],
    ['main.ts', 'main.ts'],
    ['./src/main.ts', 'src/main.ts'],
    ['src/../main.ts', 'main.ts'],
    ['src//nested/./part.ts', 'src/nested/part.ts'],
    ['προσχέδιο/部品.ts', 'προσχέδιο/部品.ts'],
  ])('should resolve %j to %j', (input, expected) => {
    expect(resolveRootedPath(input)).toBe(expected);
  });

  it.each([
    '/main.ts',
    '//server/share',
    'C:/model.ts',
    String.raw`C:\model.ts`,
    String.raw`\\server\share`,
    'file:///model.ts',
    'https://example.com/model.ts',
    'bad\0path',
  ])('should reject invalid host or absolute path %j', (input) => {
    expect(() => resolveRootedPath(input)).toThrow(
      expect.objectContaining<Partial<VirtualPathError>>({ code: 'INVALID_PATH', metadata: { input } }),
    );
  });

  it.each(['../secret', 'src/../../secret'])('should reject traversal above root for %j', (input) => {
    expect(() => resolveRootedPath(input)).toThrow(
      expect.objectContaining<Partial<VirtualPathError>>({ code: 'PATH_OUTSIDE_ROOT', metadata: { input } }),
    );
  });

  it.each(['', 'main.ts', 'lib/gear.ts', '.tau/AGENTS.md', 'προσχέδιο/部品.ts'])(
    'should leave canonical rooted path %j unchanged',
    (input) => {
      expect(resolveRootedPath(input)).toBe(input);
    },
  );

  it.each(['.', './main.ts', 'lib//gear.ts', 'lib/gear.ts/'])('should expose noncanonical rooted path %j', (input) => {
    expect(resolveRootedPath(input)).not.toBe(input);
  });
});

describe('assertRootedPath', () => {
  it.each(['', 'main.ts', 'lib/gear.ts'])('should return canonical rooted path %j unchanged', (input) => {
    expect(assertRootedPath(input)).toBe(input);
  });

  it.each(['/main.ts', '.', './main.ts', 'lib//gear.ts', 'lib/gear.ts/'])(
    'should reject noncanonical rooted path %j',
    (input) => {
      expect(() => assertRootedPath(input)).toThrow(
        expect.objectContaining<Partial<VirtualPathError>>({ code: 'INVALID_PATH', metadata: { input } }),
      );
    },
  );
});

describe('resolveAuthorityPath', () => {
  it.each([
    ['/', '/'],
    ['/src//./model.ts', '/src/model.ts'],
    ['/src/lib/../model.ts', '/src/model.ts'],
    ['/προσχέδιο/部品.ts', '/προσχέδιο/部品.ts'],
  ])('should resolve %j to %j', (input, expected) => {
    expect(resolveAuthorityPath(input)).toBe(expected);
  });

  it.each([
    '',
    'src/model.ts',
    '//server/share',
    '/C:/model.ts',
    'file:///model.ts',
    String.raw`/src\model.ts`,
    '/a\0b',
  ])('should reject invalid host path %j', (input) => {
    expect(() => resolveAuthorityPath(input)).toThrow(
      expect.objectContaining<Partial<VirtualPathError>>({ code: 'INVALID_PATH', metadata: { input } }),
    );
  });

  it.each(['/../secret', '/src/../../secret'])('should reject traversal above root for %j', (input) => {
    expect(() => resolveAuthorityPath(input)).toThrow(
      expect.objectContaining<Partial<VirtualPathError>>({ code: 'PATH_OUTSIDE_ROOT', metadata: { input } }),
    );
  });
});

describe('normalizePath', () => {
  it('should normalize a simple path', () => {
    expect(normalizePath('/projects/id/main.scad')).toBe('/projects/id/main.scad');
  });

  it('should remove redundant slashes', () => {
    expect(normalizePath('//projects//id//main.scad')).toBe('/projects/id/main.scad');
  });

  it('should handle double slashes at the start', () => {
    expect(normalizePath('//projects/id/main.scad')).toBe('/projects/id/main.scad');
  });

  it('should handle path without leading slash', () => {
    expect(normalizePath('projects/id/main.scad')).toBe('/projects/id/main.scad');
  });

  it('should handle empty path', () => {
    expect(normalizePath('')).toBe('/');
  });

  it('should handle root path', () => {
    expect(normalizePath('/')).toBe('/');
  });

  it('should handle multiple consecutive slashes', () => {
    expect(normalizePath('///projects///id///main.scad///')).toBe('/projects/id/main.scad');
  });
});

describe('joinPath', () => {
  describe('basic joining', () => {
    it('should join two relative paths', () => {
      expect(joinPath('root', 'file.txt')).toBe('/root/file.txt');
    });

    it('should join multiple segments', () => {
      expect(joinPath('/root', 'dir', 'subdir', 'file.txt')).toBe('/root/dir/subdir/file.txt');
    });

    it('should join root with relative path', () => {
      expect(joinPath('/', 'projects', 'id', 'main.scad')).toBe('/projects/id/main.scad');
    });
  });

  describe('absolute path handling', () => {
    it('should reset to absolute path when encountered', () => {
      expect(joinPath('/root', '/absolute', 'file.txt')).toBe('/absolute/file.txt');
    });

    it('should handle absolute path as first argument', () => {
      expect(joinPath('/projects/id/main.scad')).toBe('/projects/id/main.scad');
    });

    it('should handle root directory with absolute path', () => {
      expect(joinPath('/', '/projects/hero-qrcode-v2/main.scad')).toBe('/projects/hero-qrcode-v2/main.scad');
    });

    it('should reset multiple times with multiple absolute paths', () => {
      expect(joinPath('/first', '/second', '/third')).toBe('/third');
    });
  });

  describe('empty segment handling', () => {
    it('should ignore empty strings', () => {
      expect(joinPath('/root', '', 'file.txt')).toBe('/root/file.txt');
    });

    it('should handle all empty strings', () => {
      expect(joinPath('', '', '')).toBe('/');
    });

    it('should handle empty string at start', () => {
      expect(joinPath('', 'projects', 'file.txt')).toBe('/projects/file.txt');
    });
  });

  describe('edge cases', () => {
    it('should return root for no arguments', () => {
      expect(joinPath()).toBe('/');
    });

    it('should handle single relative segment', () => {
      expect(joinPath('file.txt')).toBe('/file.txt');
    });

    it('should handle single absolute segment', () => {
      expect(joinPath('/file.txt')).toBe('/file.txt');
    });

    it('should normalize the final result', () => {
      expect(joinPath('/root/', '/dir/', 'file.txt')).toBe('/dir/file.txt');
    });
  });
});

describe('joinRelativePath', () => {
  describe('basic joining', () => {
    it('should join two relative segments', () => {
      expect(joinRelativePath('lib', 'utils.ts')).toBe('lib/utils.ts');
    });

    it('should join multiple segments', () => {
      expect(joinRelativePath('src', 'components', 'App.tsx')).toBe('src/components/App.tsx');
    });

    it('should handle single segment', () => {
      expect(joinRelativePath('main.ts')).toBe('main.ts');
    });
  });

  describe('empty segment handling', () => {
    it('should skip empty segments', () => {
      expect(joinRelativePath('', 'main.ts')).toBe('main.ts');
    });

    it('should skip empty segments in the middle', () => {
      expect(joinRelativePath('lib', '', 'utils.ts')).toBe('lib/utils.ts');
    });

    it('should return empty string for all empty segments', () => {
      expect(joinRelativePath('', '', '')).toBe('');
    });

    it('should return empty string for no arguments', () => {
      expect(joinRelativePath()).toBe('');
    });
  });

  describe('slash handling', () => {
    it('should collapse redundant slashes within segments', () => {
      expect(joinRelativePath('lib/', 'utils.ts')).toBe('lib/utils.ts');
    });

    it('should handle segments with trailing slashes', () => {
      expect(joinRelativePath('src/', 'components/', 'App.tsx')).toBe('src/components/App.tsx');
    });

    it('should handle segments with leading slashes (strips them)', () => {
      expect(joinRelativePath('/lib', 'utils.ts')).toBe('lib/utils.ts');
    });
  });

  describe('file tree key construction', () => {
    it('should build tree keys like readDirectoryActor does', () => {
      expect(joinRelativePath('lib', 'utils.ts')).toBe('lib/utils.ts');
      expect(joinRelativePath('src/components', 'Button.tsx')).toBe('src/components/Button.tsx');
    });

    it('should handle root-level entries (empty parent)', () => {
      expect(joinRelativePath('', 'main.ts')).toBe('main.ts');
    });
  });
});

describe('isSafeRelativePath', () => {
  it('should accept nested producer-authored paths and spaces unchanged', () => {
    expect(isSafeRelativePath('model.gltf')).toBe(true);
    expect(isSafeRelativePath('textures/base color.png')).toBe(true);
  });

  it.each([
    '',
    '/model.gltf',
    String.raw`C:\model.gltf`,
    String.raw`textures\base.png`,
    './model.gltf',
    '../model.gltf',
    'a//b',
  ])('should reject unsafe path %j', (path) => {
    expect(isSafeRelativePath(path)).toBe(false);
  });

  it('should reject embedded NUL bytes', () => {
    expect(isSafeRelativePath('model\0.gltf')).toBe(false);
  });
});

describe('parentDirectory', () => {
  it('should return parent of a nested path', () => {
    expect(parentDirectory('/projects/abc/main.scad')).toBe('/projects/abc');
  });

  it('should return root for a top-level file', () => {
    expect(parentDirectory('/file.txt')).toBe('/');
  });

  it('should return root for root path', () => {
    expect(parentDirectory('/')).toBe('/');
  });

  it('should handle two-level path', () => {
    expect(parentDirectory('/a/b')).toBe('/a');
  });
});

describe('canonicalizePath', () => {
  it('should normalize duplicate slashes', () => {
    expect(canonicalizePath('//projects//id//main.scad')).toBe('/projects/id/main.scad');
  });

  it('should strip trailing slash', () => {
    expect(canonicalizePath('/projects/abc/')).toBe('/projects/abc');
  });

  it('should preserve root', () => {
    expect(canonicalizePath('/')).toBe('/');
  });

  it('should add leading slash if missing', () => {
    expect(canonicalizePath('projects/abc')).toBe('/projects/abc');
  });

  it('should handle empty string', () => {
    expect(canonicalizePath('')).toBe('/');
  });

  it('should handle multiple trailing slashes', () => {
    expect(canonicalizePath('/projects///')).toBe('/projects');
  });
});
