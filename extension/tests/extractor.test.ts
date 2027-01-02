import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { extractPageContext } from '../src/content/extractor';

describe('extractPageContext', () => {
  it('builds heading-aware chunks and strips scripts, styles, nav, ads, and hidden elements', () => {
    const dom = new JSDOM(`
      <!doctype html>
      <html lang="en">
        <head>
          <title>ChatWeb Test Page</title>
          <meta name="description" content="Sample article for extractor tests" />
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <nav><a href="/home">Home Nav Link</a><p>Navigation boilerplate should be skipped.</p></nav>
          <div class="advertisement">Buy cheap widgets right now!</div>
          <main>
            <h1>Getting Started</h1>
            <p>ChatWeb turns any webpage into an interactive voice experience with grounded answers.</p>
            <script>console.log("should never appear");</script>
            <p style="display: none;">Secret hidden text must be ignored.</p>
            <p aria-hidden="true">Aria hidden text must be ignored.</p>
            <p hidden>HTML hidden attribute text must be ignored.</p>
            <h2>Pricing Plans</h2>
            <p>The starter tier is completely free and supports local grounded extraction without API keys.</p>
            <ul>
              <li>Voice commands for smooth scrolling and highlights.</li>
              <li>Clickable citations directly linked to DOM selectors.</li>
            </ul>
          </main>
          <footer><p>Copyright 2026 Example Corp</p></footer>
        </body>
      </html>
    `, { url: 'https://example.com/docs' });

    const ctx = extractPageContext(dom.window.document);

    expect(ctx.url).toBe('https://example.com/docs');
    expect(ctx.title).toBe('ChatWeb Test Page');
    expect(ctx.description).toBe('Sample article for extractor tests');
    expect(ctx.language).toBe('en');
    expect(ctx.chunks.length).toBeGreaterThanOrEqual(2);

    const allText = ctx.chunks.map((c) => c.text).join(' ');
    expect(allText).toContain('interactive voice experience');
    expect(allText).toContain('starter tier is completely free');
    expect(allText).not.toContain('should never appear');
    expect(allText).not.toContain('Secret hidden text');
    expect(allText).not.toContain('Aria hidden text');
    expect(allText).not.toContain('HTML hidden attribute');
    expect(allText).not.toContain('Navigation boilerplate');
    expect(allText).not.toContain('Buy cheap widgets');
    expect(allText).not.toContain('Copyright 2026');

    const gettingStarted = ctx.chunks.find((c) => c.heading === 'Getting Started');
    const pricing = ctx.chunks.find((c) => c.heading === 'Pricing Plans');
    expect(gettingStarted).toBeDefined();
    expect(pricing).toBeDefined();
    expect(gettingStarted?.selector).toMatch(/^\[data-chatweb-id="cw-c-\d+"\]$/);
    expect(pricing?.selector).not.toBe(gettingStarted?.selector);

    // Ensure tagged selectors actually resolve in the DOM
    const resolved = dom.window.document.querySelector(pricing!.selector);
    expect(resolved?.textContent).toContain('Pricing Plans');
  });

  it('extracts interactive elements with accessible labels and unique selectors', () => {
    const dom = new JSDOM(`
      <!doctype html>
      <html>
        <body>
          <main>
            <h1>Checkout Demo</h1>
            <a href="/docs">Read Documentation</a>
            <button type="button" aria-label="Open Help Drawer">?</button>
            <label for="search-box">Search articles</label>
            <input id="search-box" type="search" placeholder="Search..." />
            <input type="hidden" name="csrf" value="abc123" />
          </main>
        </body>
      </html>
    `, { url: 'https://example.com/app' });

    const ctx = extractPageContext(dom.window.document);
    const labels = ctx.elements.map((e) => e.label);

    expect(labels).toContain('Read Documentation');
    expect(labels).toContain('Open Help Drawer');
    expect(labels).toContain('Search articles');
    expect(
      ctx.elements.find((e) => e.tagName === 'input' && e.inputType === 'hidden')
    ).toBeUndefined();
    expect(ctx.elements.find((e) => e.type === 'link' && e.label === 'Read Documentation')).toBeDefined();
    expect(ctx.elements.find((e) => e.type === 'button' && e.label === 'Open Help Drawer')).toBeDefined();
    expect(ctx.elements.find((e) => e.type === 'input' && e.label === 'Search articles')).toBeDefined();

    const selectors = new Set(ctx.elements.map((e) => e.selector));
    expect(selectors.size).toBe(ctx.elements.length);
  });

  it('serializes tables row-by-row with headers and resolves selectors back to the table', () => {
    const dom = new JSDOM(`
      <!doctype html>
      <html>
        <body>
          <main>
            <h2>Comparison</h2>
            <table>
              <caption>Cloud Tiers</caption>
              <thead>
                <tr><th>Tier</th><th>Price</th><th>Storage</th></tr>
              </thead>
              <tbody>
                <tr><td>Free</td><td>$0</td><td>5 GB</td></tr>
                <tr><td>Team</td><td>$29</td><td>500 GB</td></tr>
              </tbody>
            </table>
          </main>
        </body>
      </html>
    `, { url: 'https://example.com/pricing' });

    const ctx = extractPageContext(dom.window.document);
    const tableChunk = ctx.chunks.find((c) => c.text.includes('Tier: Team'));
    expect(tableChunk).toBeDefined();
    expect(tableChunk?.heading).toBe('Comparison');
    expect(tableChunk?.text).toContain('Cloud Tiers');
    expect(tableChunk?.text).toContain('Tier: Free | Price: $0 | Storage: 5 GB');
    expect(tableChunk?.text).toContain('Tier: Team | Price: $29 | Storage: 500 GB');

    const el = dom.window.document.querySelector(tableChunk!.selector);
    expect(el?.tagName).toBe('TABLE');
  });

  it('preserves code-block indentation, newlines, and language fence', () => {
    const dom = new JSDOM(`
      <!doctype html>
      <html>
        <body>
          <main>
            <h2>Quickstart</h2>
            <pre><code class="language-python">def greet(name):
    if name:
        return f"hi {name}"
    return "hi"</code></pre>
          </main>
        </body>
      </html>
    `, { url: 'https://example.com/docs' });

    const ctx = extractPageContext(dom.window.document);
    const codeChunk = ctx.chunks.find((c) => c.text.includes('def greet(name):'));
    expect(codeChunk).toBeDefined();
    expect(codeChunk?.text.startsWith('```python\n')).toBe(true);
    expect(codeChunk?.text).toContain('\n    if name:\n        return f"hi {name}"');
    expect(codeChunk?.text.endsWith('\n```')).toBe(true);

    const el = dom.window.document.querySelector(codeChunk!.selector);
    expect(el?.tagName).toBe('PRE');
  });

  it('extracts JSON-LD structured data and safely skips malformed JSON-LD', () => {
    const dom = new JSDOM(`
      <!doctype html>
      <html>
        <head>
          <title>Acme Bottle</title>
          <script type="application/ld+json">{ bad json</script>
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "Product",
                  "name": "Insulated Bottle",
                  "brand": { "@type": "Brand", "name": "TrailCo" },
                  "offers": {
                    "price": "34.50",
                    "priceCurrency": "USD",
                    "availability": "https://schema.org/InStock"
                  },
                  "aggregateRating": { "ratingValue": "4.7", "reviewCount": "89" }
                },
                {
                  "@type": "Event",
                  "name": "Product Launch",
                  "startDate": "2027-02-01",
                  "offers": { "price": "0", "priceCurrency": "USD" }
                }
              ]
            }
          </script>
        </head>
        <body>
          <main>
            <h1>Insulated Bottle</h1>
            <p>Keeps beverages cold for 24 hours with double-wall steel.</p>
          </main>
        </body>
      </html>
    `, { url: 'https://shop.example.com/bottle' });

    const ctx = extractPageContext(dom.window.document);
    expect(ctx.metadata?.brand).toBe('TrailCo');
    expect(ctx.metadata?.price).toBe('34.50');
    expect(ctx.metadata?.priceCurrency).toBe('USD');
    expect(ctx.metadata?.availability).toBe('In Stock');
    expect(ctx.metadata?.rating).toBe('4.7');
    expect(ctx.metadata?.startDate).toBe('2027-02-01');
    expect(ctx.text).not.toContain('bad json');

    const structured = ctx.chunks.find((c) => c.heading === 'Structured Details');
    expect(structured).toBeDefined();
    expect(structured?.text).toContain('Price: 34.50 USD');
    expect(structured?.text).toContain('Availability: In Stock');
  });
});
