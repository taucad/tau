/** Prim paths. A site path may hold variant selections, each a component of its own: `/Model{size=big}Leg`. */

/**
 * The components of a path.
 *
 * @param path - A prim or site path.
 * @returns Names, and `{set=variant}` for a selection.
 */
export const splitPath = (path: string): string[] => path.match(/{[^}]*}|[^/{}]+/g) ?? [];

/**
 * Put a name under a prim or a variant.
 *
 * @param path - The parent's path.
 * @param name - The child's name.
 * @returns The child's path.
 */
export const childPath = (path: string, name: string): string =>
  path === '/' || path.endsWith('}') ? `${path}${name}` : `${path}/${name}`;

/**
 * The prim a prim stands in.
 *
 * @param path - A prim path.
 * @returns The parent's path; `/` for a root prim.
 */
export const parentPath = (path: string): string => {
  const slash = path.lastIndexOf('/');
  return slash <= 0 ? '/' : path.slice(0, slash);
};

/**
 * The prim that a site path speaks of.
 *
 * @param path - A site path.
 * @returns The path without variant selections.
 */
export const stripVariants = (path: string): string => {
  const names = splitPath(path).filter((part) => !part.startsWith('{'));
  return `/${names.join('/')}`;
};

/**
 * Whether a path is a prim or stands in it.
 *
 * @param path - The path asked about; it may name a property.
 * @param prefix - The prim.
 * @returns Whether it is inside.
 */
export const isWithin = (path: string, prefix: string): boolean =>
  prefix === '/' || path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}.`);

/**
 * A prim and those it stands in, nearest first, without the pseudo-root.
 *
 * @param path - A prim path.
 * @returns The paths.
 */
export const ancestorsOf = (path: string): string[] => {
  const found: string[] = [];
  for (let at = path; at !== '/'; at = parentPath(at)) {
    found.push(at);
  }
  return found;
};

/**
 * Read a path as written at a prim: `<../Leg>` or `<.size>` as well as `</Table/Leg>`.
 *
 * @param path - The path as written.
 * @param at - The prim it is written at.
 * @returns The absolute path.
 */
export const absolutePath = (path: string, at: string): string => {
  if (path.startsWith('/')) {
    return path;
  }
  if (/^\.[A-Z_a-z]/.test(path)) {
    return `${at}${path}`;
  }
  let from = at;
  let rest = path;
  while (rest.startsWith('../') || rest === '..') {
    from = parentPath(from);
    rest = rest.slice(3);
  }
  return rest === '' ? from : childPath(from, rest.replace(/^\.\//, ''));
};
