import { Link } from 'react-router';
import type { PublishedArticle } from '#www/editorial.js';
import { Button } from '@taucad/ui/components/button';
import { Label } from '@taucad/ui/components/label';
import { Textarea } from '@taucad/ui/components/textarea';
import { SiteLink } from '#www/site-link.js';
import { AgentPrompt } from '#www/agent-prompt.js';
import { PlanCards } from '@taucad/ui-kit/components/plan-cards';
import type { PlanCatalogEntry } from '@taucad/billing/plan-catalog';
import { tauPlanCatalog } from '@taucad/billing/plan-catalog';
import type { ReactNode } from 'react';
import { appHomeMarker, appHref, docsOrigin, heroIdeaTextLimit } from '#www/environment.js';
import type { DroneImage } from '#www/content.js';
import {
  droneImages,
  droneProjectHref,
  droneViews,
  ecosystem,
  salesEmail,
  sourceUrl,
  starters,
  useCases,
  waysToWork,
} from '#www/content.js';
export const out = (
  <span className='out' aria-hidden='true'>
    ↗
  </span>
);
export const down = <span aria-hidden='true'>↓</span>;
const forward = <span aria-hidden='true'>→</span>;
/** The page's one primary action: into the browser app, under one label wherever it appears. */
export const primaryActionLabel = 'Start designing';
export const cta: (label?: string, path?: string, placement?: string) => ReactNode = (
  label = primaryActionLabel,
  path = '/',
  placement = 'primary',
) => (
  <SiteLink
    className='button primary'
    href={path === '/download/' ? path : appHref(path as `/${string}`)}
    isAppLink={path !== '/download/'}
    data-open-app={path === '/' ? '' : undefined}
    data-event='cta'
    data-placement={placement}
    data-host-download={path === '/download/' ? 'page' : undefined}
  >
    {label} {out}
  </SiteLink>
);
export const kicker: (text: string) => ReactNode = (text) => <p className='kicker'>{text}</p>;
export const intro: (options: { eyebrow: string; title: ReactNode; body: string; aside?: ReactNode }) => ReactNode = ({
  eyebrow,
  title,
  body,
  aside = '',
}) => (
  <header className='cell page-intro'>
    <div>
      {kicker(eyebrow)}
      <h1>{title}</h1>
      <p className='lead'>{body}</p>
    </div>
    {aside}
  </header>
);

type Theme = 'light' | 'dark';
const darkScheme = '(prefers-color-scheme: dark)';
const phoneWidth = '(max-width: 760px)';

/** The `srcset` of one generated image family (`scripts/optimize-assets.ts` writes the files it names). */
const imageSet = (image: DroneImage, theme: Theme, format: 'avif' | 'webp'): string =>
  image.widths
    .map((width) => `/_www/assets/${image.name}${image.themed ? `-${theme}` : ''}-${width}.${format} ${width}w`)
    .join(', ');

/** The AVIF and WebP sources of one image family for one theme, under an optional media condition. */
const imageSources = ({
  image,
  theme,
  sizes,
  media,
}: {
  readonly image: DroneImage;
  readonly theme: Theme;
  readonly sizes: string;
  readonly media?: string;
}): React.JSX.Element => (
  <>
    {(['avif', 'webp'] as const).map((format) => (
      <source
        key={`${image.name}-${theme}-${format}`}
        media={media}
        type={`image/${format}`}
        srcSet={imageSet(image, theme, format)}
        sizes={sizes}
        width={image.width}
        height={image.height}
      />
    ))}
  </>
);

/**
 * A drone render in the visitor's colour scheme: dark sources first, then light AVIF, then the light WebP `img`.
 * `phone` swaps in a crop made for a phone column below 760 px.
 */
function DronePicture({
  image,
  phone,
  sizes,
  alt,
  isFirstScreen = false,
}: {
  readonly image: DroneImage;
  readonly phone?: DroneImage;
  readonly sizes: string;
  readonly alt: string;
  readonly isFirstScreen?: boolean;
}): React.JSX.Element {
  return (
    <picture>
      {phone?.themed
        ? imageSources({
            image: phone,
            theme: 'dark',
            sizes,
            media: `${phoneWidth} and ${darkScheme}`,
          })
        : null}
      {phone
        ? imageSources({
            image: phone,
            theme: 'light',
            sizes,
            media: phoneWidth,
          })
        : null}
      {image.themed ? imageSources({ image, theme: 'dark', sizes, media: darkScheme }) : null}
      <source
        type='image/avif'
        srcSet={imageSet(image, 'light', 'avif')}
        sizes={sizes}
        width={image.width}
        height={image.height}
      />
      <img
        src={`/_www/assets/${image.name}${image.themed ? '-light' : ''}-${image.widths.at(-1)}.webp`}
        srcSet={imageSet(image, 'light', 'webp')}
        sizes={sizes}
        width={image.width}
        height={image.height}
        alt={alt}
        loading={isFirstScreen ? 'eager' : 'lazy'}
        decoding={isFirstScreen ? 'sync' : 'async'}
        fetchPriority={isFirstScreen ? 'high' : undefined}
      />
    </picture>
  );
}

const heroIdeaId = 'hero-idea';

/**
 * The hero's composer: a native form around a native textarea. Submitting it opens the app's Home; the head
 * bootstrap (`src/entry.ts`) leaves the typed idea in same-origin `sessionStorage` for the app's composer to pick up.
 * The textarea has no `name`, so the idea never enters the address; the submit button's `app` name is the marker the
 * UI's marketing edge reads, so without JavaScript the form still lands on the app's composer.
 * @returns The composer and its example starters.
 */
export function HeroComposer(): React.JSX.Element {
  return (
    <div className='hero-composer'>
      <form className='composer' action='/' method='get' data-hero-composer=''>
        <Label htmlFor={heroIdeaId}>What do you want to build?</Label>
        <Textarea
          id={heroIdeaId}
          rows={2}
          maxLength={heroIdeaTextLimit}
          placeholder='A wall bracket for a 20 mm tube, with two M4 screw holes'
          autoComplete='off'
          enterKeyHint='go'
        />
        <div className='composer-bar'>
          {/* The button's own name is the form's only field, so the address is exactly the app's Home marker. */}
          <Button type='submit' size='lg' name={appHomeMarker} value='' data-event='cta' data-placement='hero'>
            {primaryActionLabel} {out}
          </Button>
        </div>
      </form>
      <p className='starters'>
        <span className='fine'>Or open an example:</span>
        {starters.map(({ label, href }) => (
          <Button key={href} asChild variant='outline' size='sm'>
            <a href={href} rel='noreferrer' data-event='cta' data-placement='hero-starter'>
              {label}
            </a>
          </Button>
        ))}
      </p>
    </div>
  );
}

/** The hero's secondary and tertiary doors: the visitor's own coding agent, then the desktop app. */
export const heroDoors = (): React.JSX.Element => (
  <div className='hero-doors'>
    <div className='agent-prompt'>
      <p className='fine'>Use Tau from Claude Code or Codex:</p>
      <AgentPrompt />
    </div>
    <SiteLink
      className='text-link desktop-door'
      href='/download/'
      data-event='cta'
      data-placement='hero-download'
      data-host-download='page'
    >
      Download the desktop app
    </SiteLink>
  </div>
);

/** The hero visual: the drone with its canopy off, the flight controller seated in the fuselage. */
export const heroFigure = (): React.JSX.Element => (
  <figure className='hero-figure'>
    <DronePicture
      image={droneImages.hero}
      phone={droneImages.heroPhone}
      sizes='(max-width: 760px) calc(100vw - 2rem), min(74rem, 92vw)'
      alt='The Wren 85 micro drone with its canopy off: a white airframe with four ducted propellers and a black flight controller board seated in the fuselage'
      isFirstScreen
    />
    <figcaption>
      <span>Wren 85 micro drone · canopy off</span>
      <span>Rendered from the project in Tau</span>
    </figcaption>
  </figure>
);

/** One project, three kernels: the drone project's assembly, board and schematic, and the way into it. */
export const projectViews = (): React.JSX.Element => (
  <section className='band project' id='project' aria-labelledby='project-title'>
    <header className='cell section-head'>
      {kicker('Wren 85 micro drone')}
      <h2 id='project-title'>One project, three kernels.</h2>
    </header>
    <div className='project-views'>
      {droneViews.map((view) => (
        <figure key={view.id} className={`project-view view-${view.id}`}>
          <DronePicture
            image={droneImages[view.id]}
            sizes={
              view.id === 'assembly'
                ? '(max-width: 760px) calc(100vw - 2rem), min(43rem, 55vw)'
                : '(max-width: 760px) calc(100vw - 2rem), min(29rem, 36vw)'
            }
            alt={view.alt}
          />
          <figcaption>
            <p className='kicker'>
              <span className='step'>{view.label}</span> {view.kernel}
            </p>
            <p>{view.body}</p>
          </figcaption>
        </figure>
      ))}
    </div>
    <div className='cell band-foot'>
      <SiteLink className='button' href={droneProjectHref} isAppLink data-event='cta' data-placement='project'>
        Open the drone project {forward}
      </SiteLink>
    </div>
  </section>
);

const wayAction = (id: (typeof waysToWork)[number]['id']): React.JSX.Element => {
  switch (id) {
    case 'browser': {
      return (
        <SiteLink
          className='text-link'
          href={appHref('/')}
          isAppLink
          data-open-app=''
          data-event='cta'
          data-placement='ways-browser'
        >
          {primaryActionLabel} {forward}
        </SiteLink>
      );
    }
    case 'agent': {
      return (
        <SiteLink
          className='text-link'
          href={`${docsOrigin}/editor/agent-plugin`}
          data-event='cta'
          data-placement='ways-agent'
        >
          Set up the plugin {out}
        </SiteLink>
      );
    }
    case 'desktop': {
      return (
        <SiteLink
          className='text-link desktop-door'
          href='/download/'
          data-event='cta'
          data-placement='ways-desktop'
          data-host-download='page'
        >
          Download the desktop app
        </SiteLink>
      );
    }
  }
};

/** Three ways to work, in order of commitment: the browser, the visitor's own agent, the desktop app. */
export const waysBand = (): React.JSX.Element => (
  <section className='band ways' aria-labelledby='ways-title'>
    <header className='cell section-head'>
      {kicker('Three ways to work')}
      <h2 id='ways-title'>Start where you already work.</h2>
    </header>
    <div className='ways-grid'>
      {waysToWork.map((way, index) => (
        <article key={way.id} className='cell way'>
          <p className='kicker'>
            <span className='step'>0{index + 1}</span>
          </p>
          <h3>{way.title}</h3>
          <p>{way.body}</p>
          {wayAction(way.id)}
        </article>
      ))}
    </div>
  </section>
);

export const workspaceFigure = (loading: 'lazy' | 'eager' = 'lazy'): React.JSX.Element => (
  <figure className='workspace'>
    <picture>
      <source
        media='(prefers-color-scheme: dark)'
        srcSet='/_www/assets/workspace-dark-640.webp 640w, /_www/assets/workspace-dark-1280.webp 1280w, /_www/assets/workspace-dark-1920.webp 1920w, /_www/assets/workspace-dark-2560.webp 2560w'
        sizes='(max-width: 760px) calc((100vw - 48px) * 1.065), calc(min(1180px, 90vw) * 1.065)'
      />
      <img
        src='/_www/assets/workspace-1280.webp'
        srcSet='/_www/assets/workspace-640.webp 640w, /_www/assets/workspace-1280.webp 1280w, /_www/assets/workspace-1920.webp 1920w, /_www/assets/workspace-2560.webp 2560w'
        sizes='(max-width: 760px) calc((100vw - 48px) * 1.065), calc(min(1180px, 90vw) * 1.065)'
        width='3680'
        height='2384'
        loading={loading}
        alt='The Tau workspace: an AI conversation, editable design files, the planetary gearbox in the viewport and its parameters'
      />
    </picture>
    <figcaption>
      <span>Actual Tau workspace</span>
      <span>Describe it → edit it → export it</span>
    </figcaption>
  </figure>
);
export const ecosystemGrid = (): React.JSX.Element => (
  <section className='band ecosystem' aria-labelledby='ecosystem-title'>
    <header className='cell section-head'>
      {kicker('Open source')}
      <h2 id='ecosystem-title'>Works with the tools you use.</h2>
    </header>
    {ecosystem.map((group) => (
      <div key={group.title} className='eco-row'>
        <h3 className='cell eco-label'>{group.title}</h3>
        <ul className='eco-items'>
          {group.items.map(([name, where]) => (
            <li key={name}>
              <span>{name}</span>
              <span className='where'>{where}</span>
            </li>
          ))}
        </ul>
      </div>
    ))}
    <div className='cell eco-foot'>
      <p>Tau is open source under the Apache‑2.0 license.</p>
      <SiteLink className='text-link' href={sourceUrl}>
        View on GitHub {out}
      </SiteLink>
    </div>
  </section>
);
export const caseCards = (): React.JSX.Element => (
  <div className='case-grid'>
    {useCases.map((item) => (
      <SiteLink key={item.slug} className='case' href={`/use-cases/${item.slug}/`}>
        <div className='case-image'>
          <img
            src={`/_www/assets/${item.image.replace('.webp', '-768.webp')}`}
            srcSet={`/_www/assets/${item.image.replace('.webp', '-480.webp')} 480w, /_www/assets/${item.image.replace('.webp', '-768.webp')} 768w`}
            sizes='(max-width: 760px) calc(100vw - 48px), 400px'
            alt={item.alt}
            loading='lazy'
            width='1536'
            height='1152'
          />
        </div>
        <div className='case-text'>
          {kicker(item.audience)}
          <h3>
            {item.title} <span aria-hidden='true'>→</span>
          </h3>
        </div>
      </SiteLink>
    ))}
  </div>
);
/** Where each plan's action goes from the public site. The catalogue names the action; the site owns the link. */
const planCta = (entry: PlanCatalogEntry): React.JSX.Element => {
  switch (entry.cta.kind) {
    case 'contact-sales': {
      return (
        <SiteLink className='button' href={`mailto:${salesEmail}`}>
          {entry.cta.label} {out}
        </SiteLink>
      );
    }
    case 'subscribe': {
      return (
        <SiteLink
          className='button primary'
          href={appHref('/?settings=billing')}
          isAppLink
          data-event='cta'
          data-placement={`pricing-${entry.id}`}
        >
          {entry.cta.label} {out}
        </SiteLink>
      );
    }
    case 'signup': {
      return (
        <SiteLink
          className='button'
          href={appHref('/')}
          isAppLink
          data-open-app=''
          data-event='cta'
          data-placement={`pricing-${entry.id}`}
        >
          {entry.cta.label} {out}
        </SiteLink>
      );
    }
  }
};

/**
 * The plan grid: the same `PlanCards` component and `tauPlanCatalog` the app's
 * Billing settings render, so the two can never disagree. `compact` is the
 * home page teaser: name, price and action only.
 */
export const planCards = (compact = false): React.JSX.Element => (
  <div className='cell plans'>
    <PlanCards entries={tauPlanCatalog} isCompact={compact} renderCta={planCta} />
  </div>
);
const proPrice = tauPlanCatalog.find((entry) => entry.id === 'pro')?.priceLabel;

/**
 * The closing band: the price in one line, the way to the plans, and the page's primary action again.
 * @param isPlansLinked - False on the pricing page itself, which is where the link leads.
 */
export const closing = (isPlansLinked = true): React.JSX.Element => (
  <section className='band closing' aria-labelledby='closing-title'>
    <div className='cell closing-copy'>
      {kicker('Get started')}
      <h2 id='closing-title'>Start your first design.</h2>
      <p className='lead'>
        Free to start. Pro is {proPrice} a month.
        {isPlansLinked ? (
          <>
            {' '}
            <SiteLink className='text-link' href='/pricing/'>
              Compare plans {forward}
            </SiteLink>
          </>
        ) : null}
      </p>
      <div className='actions'>{cta(primaryActionLabel, '/', 'closing')}</div>
    </div>
    <div className='closing-art'>
      <DronePicture image={droneImages.closed} sizes='(max-width: 760px) calc(100vw - 2rem), min(32rem, 40vw)' alt='' />
    </div>
  </section>
);
export function PublishedArticleContent({ article }: { article: PublishedArticle }): React.JSX.Element {
  return (
    <article className='wrap cell prose'>
      <header className='page-intro'>
        <p className='kicker'>The Tau blog</p>
        <h1>{article.title}</h1>
        <p>
          By {article.author} · <time dateTime={article.date}>{article.date}</time>
        </p>
      </header>
      {article.paragraphs.map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
      <Link to='/blog/'>← All posts</Link>
    </article>
  );
}

export function UseCase({ item }: { item: (typeof useCases)[number] }): React.JSX.Element {
  return (
    <>
      <section className='band use-case'>
        {intro({
          eyebrow: item.audience,
          title: item.heading,
          body: item.description,
          aside: (
            <img
              className='case-detail-image'
              src={`/_www/assets/${item.image.replace('.webp', '-768.webp')}`}
              srcSet={`/_www/assets/${item.image.replace('.webp', '-480.webp')} 480w, /_www/assets/${item.image.replace('.webp', '-768.webp')} 768w`}
              sizes='(max-width: 760px) calc(100vw - 48px), 420px'
              width='1536'
              height='1152'
              alt={item.alt}
            />
          ),
        })}
        <ol className='steps'>
          {item.steps.map(([title, body], index) => (
            <li key={title} className='cell'>
              <p className='kicker'>
                <span className='step'>0{index + 1}</span>
              </p>
              <h2>{title}</h2>
              <p>{body}</p>
            </li>
          ))}
        </ol>
        <p className='cell fine'>
          Images show example models from the Tau library, not customer projects.{' '}
          <SiteLink href='/use-cases/'>All use cases →</SiteLink>
        </p>
      </section>
      {closing()}
    </>
  );
}
