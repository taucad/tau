import rehypeStringify from 'rehype-stringify';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { markdownMathPlugin } from '#components/markdown/markdown-math.js';

const toHtml = (markdown: string): string =>
  String(
    unified()
      .use(remarkParse)
      .use([markdownMathPlugin.remarkPlugin])
      .use(remarkRehype)
      .use(rehypeStringify)
      .processSync(markdown),
  );

const inlineMath = (value: string): string => `<code class="language-math math-inline">${value}</code>`;

describe('markdownMathPlugin', () => {
  it.each([
    ['about $5 for the batch plus $10–25 shipping, so roughly $1.50–3 each.'],
    ['roughly $100–150 in total, so $10–15 each.'],
    ['from about $29, parts at about $4 per board.'],
    ['Only the $5 board price and the $29 assembly offer.'],
    ['It costs $5-$10.'],
    ['between $ 5 and $10'],
  ])('should keep prices as text: %s', (markdown) => {
    const html = toHtml(markdown);

    expect(html).not.toContain('math-inline');
    expect(html).toBe(`<p>${markdown}</p>`);
  });

  it.each([
    [String.raw`The area is $\pi r^2$.`, inlineMath(String.raw`\pi r^2`)],
    ['Let $x$ be the width.', inlineMath('x')],
    [String.raw`A gap of $3\,\mathrm{mm}$ here.`, inlineMath(String.raw`3\,\mathrm{mm}`)],
    ['Inline display $$E = mc^2$$ math.', inlineMath('E = mc^2')],
  ])('should still render single-dollar math: %s', (markdown, expected) => {
    expect(toHtml(markdown)).toContain(expected);
  });

  it('should render real math after a price in the same paragraph', () => {
    const html = toHtml('It costs $5, and the gap is $x + 1$ mm.');

    expect(html).toContain('It costs $5, and the gap is ');
    expect(html).toContain(inlineMath('x + 1'));
  });

  it('should keep every price in a cost estimate reply as text', () => {
    const reply = [
      '**Cost estimate for 10 boards**',
      '- **Bare boards:** about $5 for the batch plus $10–25 shipping, so roughly $1.50–3 each.',
      '- **Assembled:** roughly $100–150 in total, so $10–15 each. That is assembly from about $29, parts at about $4 per board, stencils and shipping.',
      '',
      "Only the $5 board price and the $29 assembly offer come from PCBWay's site today.",
    ].join('\n');

    const html = toHtml(reply);

    expect(html).not.toContain('math-inline');
    expect(html.match(/\$/gu)).toHaveLength(9);
  });

  it('should keep math blocks', () => {
    expect(toHtml('$$\nE = mc^2\n$$')).toContain('math-display');
  });

  it('should keep an escaped dollar literal', () => {
    expect(toHtml(String.raw`Pay \$5 and \$10 now.`)).toBe('<p>Pay $5 and $10 now.</p>');
  });

  it('should leave dollars in code spans alone', () => {
    expect(toHtml('Run `echo $HOME $PATH` first.')).toContain('<code>echo $HOME $PATH</code>');
  });
});
