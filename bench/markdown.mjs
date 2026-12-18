// HTML → Markdown: fasthtmlparser's markdown() against turndown (with the GitHub tables plugin; on its own DOM,
// on linkedom and on jsdom, as it is used in Node) and node-html-markdown. Time is the median per call;
// memory is what one call allocates (heap used after the call, from a collected heap, with a new space big enough
// that no collection runs during the call).
//
//   npm install && npm run bench:markdown     (in this folder; build the library first: npm run build in ..)
import { readFileSync } from 'node:fs';
import * as fh from 'z3l-fasthtmlparser';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { parseHTML } from 'linkedom';
import { JSDOM } from 'jsdom';

const read = (name) => readFileSync(new URL(`../testdata/${name}`, import.meta.url), 'utf8');
const books = read('books/index.html');
const pages = [
  ['quotes, 11 KB', read('quotes/page1.html')],
  ['laptops, 38 KB', read('webscraper/laptops.html')],
  ['tables, 15 KB', read('webscraper/tables.html')],
  ['books, 51 KB', books],
  ['books x10, 510 KB', books.repeat(10)],
];

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
turndown.use(gfm);
turndown.remove(['script', 'style', 'noscript', 'template', 'head']);
const nhm = new NodeHtmlMarkdown();

const converters = {
  fasthtmlparser: (html) => fh.parse(html).markdown(),
  'turndown (domino)': (html) => turndown.turndown(html),
  'turndown + linkedom': (html) => turndown.turndown(parseHTML(html).document.documentElement),
  'turndown + jsdom': (html) => turndown.turndown(new JSDOM(html).window.document.documentElement),
  'node-html-markdown': (html) => nhm.translate(html),
};

/** Median time per call in microseconds: batches of calls for about `seconds`, after a warm-up. */
function measure(fn, seconds = 1.5) {
  let batch = 1;
  for (;;) {
    const t = performance.now();
    for (let i = 0; i < batch; i++) fn();
    if (performance.now() - t > 20) break;
    batch *= 2;
  }
  const until = performance.now() + 300;
  while (performance.now() < until) fn(); // warm-up
  globalThis.gc();
  const samples = [];
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end) {
    const t = performance.now();
    for (let i = 0; i < batch; i++) fn();
    samples.push(((performance.now() - t) * 1000) / batch);
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

/** Median bytes one call allocates. */
function allocated(fn) {
  const samples = [];
  for (let i = 0; i < 15; i++) {
    globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    const result = fn();
    samples.push(process.memoryUsage().heapUsed - before);
    if (result.length < 0) throw new Error(); // keep the result alive until it is measured
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

const fmt = (us) => (us >= 1000 ? `${(us / 1000).toFixed(2)} ms` : `${Math.round(us).toLocaleString('en-US')} μs`);
const mb = (bytes) => (bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);

console.log(`Node ${process.version}; median time per call and memory allocated per call\n`);
console.log(`| Page | ${Object.keys(converters).join(' | ')} |`);
console.log(`|---|${Object.keys(converters).map(() => '---:').join('|')}|`);
/** The Markdown, or the error a library stops with on the page. */
function attempt(convert, page) {
  try {
    return convert(page);
  } catch (e) {
    return e;
  }
}

const sizes = [];
for (const [name, page] of pages) {
  const results = Object.values(converters).map((convert) => attempt(convert, page));
  const cells = Object.values(converters).map((convert, i) => results[i] instanceof Error
    ? `fails (${results[i].constructor.name})`
    : `${fmt(measure(() => convert(page)))}, ${mb(allocated(() => convert(page)))}`);
  console.log(`| ${name} | ${cells.join(' | ')} |`);
  sizes.push(`| ${name} | ${results.map((r) => (r instanceof Error ? '' : r.length.toLocaleString('en-US'))).join(' | ')} |`);
}

console.log('\nLength of the Markdown (chars):\n');
console.log(`| Page | ${Object.keys(converters).join(' | ')} |`);
console.log(`|---|${Object.keys(converters).map(() => '---:').join('|')}|`);
for (const line of sizes) console.log(line);
