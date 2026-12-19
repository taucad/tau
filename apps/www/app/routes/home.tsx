import {
  HeroComposer,
  kicker,
  heroDoors,
  heroFigure,
  projectViews,
  waysBand,
  ecosystemGrid,
  closing,
} from '#www/page-components.js';
import { MarketingPage } from '#app/marketing-page.js';
import { loader as loadMarketingPage } from '#app/route-loader.server.js';
export const loader: typeof loadMarketingPage = loadMarketingPage;

/*
 * Five bands: the hero (claim, composer, the drone), one project in three kernels, three ways to work, what Tau
 * works with, and the closing. `scripts/browser-check.ts` holds the page to its length, word and band budgets.
 */
export const content = (): React.JSX.Element => (
  <>
    <section className='band hero' aria-labelledby='hero-title'>
      <div className='cell hero-copy'>
        {kicker('AI-native CAD')}
        <h1 id='hero-title'>Design hardware by describing it.</h1>
        <p className='lead'>
          Describe a part or a whole product. Tau’s agent writes it as editable CAD code, mechanical parts and circuit
          boards in one project.
        </p>
        <HeroComposer />
      </div>
      {heroDoors()}
      {heroFigure()}
    </section>
    {projectViews()}
    {waysBand()}
    {ecosystemGrid()}
    {closing()}
  </>
);
export default function Page(): React.JSX.Element {
  return <MarketingPage>{content()}</MarketingPage>;
}
