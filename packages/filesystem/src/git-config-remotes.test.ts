import { describe, expect, it } from 'vitest';
import { remoteUrlsOf } from '#git-config-remotes.js';

describe('remoteUrlsOf (project identity OQ11)', () => {
  it('should read every remote’s url, whatever the remote is called', () => {
    expect(
      remoteUrlsOf(
        [
          '[core]',
          '\turl = https://not-a-remote.test/x.git',
          '[remote "origin"]',
          '\turl = https://api.tau.test/v1/git/proj_a.git',
          '\tfetch = +refs/heads/*:refs/remotes/origin/*',
          '[branch "main"]',
          '\tremote = origin',
          '[Remote "my tau"]',
          '\tURL = "https://api.tau.test/v1/git/proj_b.git" ; a comment',
          '[remote "github"]',
          '\turl=git@github.com:a/b.git # another',
        ].join('\n'),
      ),
    ).toEqual([
      'https://api.tau.test/v1/git/proj_a.git',
      'https://api.tau.test/v1/git/proj_b.git',
      'git@github.com:a/b.git',
    ]);
  });

  it('should read nothing from a config with no remote, and keep an escaped quote', () => {
    expect(remoteUrlsOf('[core]\n\tbare = false\r\n')).toEqual([]);
    expect(remoteUrlsOf('[remote "a\\"b"]\r\n\turl = x\\"y\r\n')).toEqual(['x"y']);
  });

  it('should read a url assigned on its section header line, as git does', () => {
    expect(
      remoteUrlsOf(
        [
          '[remote "origin"] url = https://api.tau.test/v1/git/proj_a.git',
          '[core] url = https://not-a-remote.test/x.git',
          '[remote "b"]',
          '\turl = https://api.tau.test/v1/git/proj_b.git',
        ].join('\n'),
      ),
    ).toEqual(['https://api.tau.test/v1/git/proj_a.git', 'https://api.tau.test/v1/git/proj_b.git']);
  });
});
