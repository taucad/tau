/** Id of the hidden element the sprite symbols are injected into. */
export const svgSpriteElementId = 'tau-svg-sprite';

/**
 * Fetch the sprite files and append their symbols to the document in one hidden element, unless it is there already.
 *
 * The inline script runs this function's own source in the server-rendered document, and the sprite mount calls it on
 * the client, so a client re-render of the document, which discards the element and never runs an inline script,
 * gets the sprite back (app styling performance B2). It is serialised with `Function.prototype.toString`, so it reads
 * nothing outside its parameters and the browser's globals. The element is checked again before the append, so two
 * overlapping loads append it once. Symbols that need no paint server arrive inside the sprite's `display="none"`
 * group (`generate-svg-sprite.mts`); the element itself is a zero-size box, not `display: none`, because the logos'
 * gradients, masks and clip paths can blank there.
 *
 * @param id - The element's id, {@link svgSpriteElementId}.
 * @param urls - The hashed sprite asset URLs, in document order.
 * @returns A promise that settles once the sprite is appended or the load has failed.
 */
// oxlint-disable-next-line tau-lint/branded-id-signature -- a DOM element id, not an entity id.
export const loadSvgSprite = async (id: string, urls: readonly string[]): Promise<void> => {
  const selector = `#${CSS.escape(id)}`;
  if (document.querySelector(selector)) {
    return;
  }
  try {
    // A failed response appends nothing, so the other load in flight, or the next mount, can still append the symbols.
    const parts = await Promise.all(
      urls.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Sprite ${url} answered ${response.status}`);
        }
        return response.text();
      }),
    );
    if (document.querySelector(selector)) {
      return;
    }
    const container = document.createElement('div');
    container.id = id;
    container.setAttribute('aria-hidden', 'true');
    container.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    container.innerHTML = parts.join('');
    document.body.append(container);
  } catch {
    // An icon without its sprite draws nothing; the next client mount tries again.
  }
};

/**
 * The inline script that runs {@link loadSvgSprite} in the server-rendered document.
 *
 * The element lives outside the React tree, so hydration never compares it, and React 19 skips an unexpected trailing
 * node of `<body>`. As an inline script it runs once the render-blocking stylesheets have loaded, so the sprite's
 * bytes never compete with first-paint CSS. Its leading guard is the prefix `check-static-shells.mts` recognises.
 *
 * @param urls - The hashed sprite asset URLs, in document order.
 * @returns The script source.
 */
export const buildSvgSpriteScript = (urls: readonly string[]): string =>
  `(()=>{if(document.getElementById(${JSON.stringify(svgSpriteElementId)}))return;` +
  `(${String(loadSvgSprite)})(${JSON.stringify(svgSpriteElementId)},${JSON.stringify(urls)});})();`;

/**
 * Loads the generated SVG icon sprites once per document so every
 * `<SvgIcon>` `<use href="#id" />` resolves as a same-document reference.
 *
 * Same-document references avoid the cross-document
 * `<use href="external.svg#id">` path, where Safari (and other engines, less
 * aggressively) silently drop `<filter>`, `<mask>`, `<clipPath>` and
 * `<linearGradient>` definitions, breaking icons such as `opencascadejs`,
 * `meta` and `autodesk`. The sprites are hashed, cached assets rather than
 * markup inlined into every page and every client bundle.
 *
 * @param props - The component props.
 * @param props.urls - The hashed sprite asset URLs.
 * @returns The loader script.
 */
export function SvgSpriteLoader({ urls }: { readonly urls: readonly string[] }): React.JSX.Element {
  return (
    <script
      // The page runs the server's copy; the client bundle prints the embedded loader's source differently.
      suppressHydrationWarning
      // oxlint-disable-next-line react/no-danger -- build-time asset URLs serialised as JSON.
      dangerouslySetInnerHTML={{ __html: buildSvgSpriteScript(urls) }}
    />
  );
}
