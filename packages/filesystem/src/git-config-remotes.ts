/**
 * The remote URLs a repository's own `.git/config` names, read as text (project identity OQ11). Discovery restores a
 * missing identity record from the remote whose URL is this deployment's repository URL, whatever the remote is called:
 * a stock `git clone` names it `origin`, not Tau's reserved `tau`.
 *
 * Only `[remote "<name>"]` sections and their `url` keys are read. Section and key names are case-insensitive, a value
 * may be quoted, and an unquoted `#` or `;` starts a comment, as git reads them. Nothing else of git's config syntax
 * (includes, `insteadOf` rewrites, continuation lines) is followed: a URL it would rewrite is not this deployment's
 * repository URL as written, and is left alone. Git's deprecated `[remote.origin]` section spelling is not read either:
 * no current git writes it, and a remote spelled that way is treated as absent.
 *
 * @module
 */

const remoteSection = /^\s*\[\s*remote\s+"((?:[^"\\]|\\.)*)"\s*\]/iu;
const anySection = /^\s*\[/u;
const urlKey = /^\s*url\s*=(.*)$/iu;

/**
 * A config value with its quotes and trailing comment removed.
 *
 * @param raw - The text after a key's `=`.
 * @returns The value.
 */
const valueOf = (raw: string): string => {
  let value = '';
  let quoted = false;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index]!;
    if (character === '\\' && index + 1 < raw.length) {
      value += raw[index + 1];
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && (character === '#' || character === ';')) {
      break;
    } else {
      value += character;
    }
  }
  return value.trim();
};

/**
 * Every remote URL a git config names, in file order.
 *
 * @param config - The text of a `.git/config`.
 * @returns The `url` value of every `[remote "<name>"]` section.
 * @public
 */
export const remoteUrlsOf = (config: string): string[] => {
  const urls: string[] = [];
  let inRemote = false;
  for (let line of config.split(/\r?\n/u)) {
    if (anySection.test(line)) {
      /* A key may follow its section header on the same line (`[remote "origin"] url = …`), as git reads it. */
      const header = remoteSection.exec(line);
      inRemote = header !== null;
      line = header === null ? '' : line.slice(header[0].length);
    }
    const url = inRemote ? urlKey.exec(line) : null;
    if (url !== null) {
      const value = valueOf(url[1]!);
      if (value.length > 0) {
        urls.push(value);
      }
    }
  }
  return urls;
};
