// The JSON-LD of a page, from the HTML string to the values of its <script type="application/ld+json"> blocks:
// fasthtmlparser's jsonLd() against the usual Node way, cheerio (or htmlparser2, or a regular expression) to find the
// blocks and JSON.parse to read them. The others only trim the block; jsonLd() also repairs broken blocks, opens
// arrays and "@graph", makes the items and keeps the text of numbers, so it does more. Time is the median per call,
// the parsing included; memory is what one call allocates (heap used after the call, from a collected heap, with a
// new space big enough that no collection runs during the call).
//
//   npm install && npm run bench:jsonld [dir]   (in this folder; build the library first: npm run build in ..)
//
// dir: a folder with pages saved as jsonld-*.html (third-party content, not in the repository; the .NET benchmarks
// use the same ones). Without it the books page with a product block stands in.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as fh from 'z3l-fasthtmlparser';
import * as cheerio from 'cheerio';
import * as htmlparser2 from 'htmlparser2';

const url = 'https://example.com/p/1';
const read = (name) => readFileSync(new URL(`../testdata/${name}`, import.meta.url), 'utf8');

const dir = process.argv[2];
const pages = dir
  ? readdirSync(dir).filter((f) => f.startsWith('jsonld-') && f.endsWith('.html')).sort().map((f) => [f.slice(7, -5), readFileSync(join(dir, f), 'utf8')])
  : [['books + JSON-LD', read('books/product-light-in-the-attic.html').replace('</head>',
      '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"A Light in the Attic","offers":{"@type":"Offer","price":"51.77","priceCurrency":"GBP"}}</script></head>')]];

/** The block as the others read it: trimmed, without CDATA. */
const json = (text) => JSON.parse(text.trim().replace(/^<!\[CDATA\[|\]\]>$/g, ''));

const isJsonLd = /^\s*application\/ld\+json\s*(;|$)/i;

const readers = {
  fasthtmlparser: (html) => fh.parse(html, url).jsonLd().items,
  'cheerio + JSON.parse': (html) => {
    const $ = cheerio.load(html);
    return $('script[type="application/ld+json"]').map((_, el) => json($(el).text())).get();
  },
  'htmlparser2 + JSON.parse': (html) => {
    const document = htmlparser2.parseDocument(html);
    return htmlparser2.DomUtils.findAll((el) => el.name === 'script' && isJsonLd.test(el.attribs.type ?? ''), document.children)
      .map((el) => json(htmlparser2.DomUtils.textContent(el)));
  },
  'regex + JSON.parse': (html) => {
    const values = [];
    for (const m of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) values.push(json(m[1]));
    return values;
  },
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

const fmt = (us) => (us >= 1000 ? `${(us / 1000).toFixed(2)} ms` : `${us < 100 ? us.toFixed(1) : Math.round(us).toLocaleString('en-US')} μs`);
const mb = (bytes) => (bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);

console.log(`Node ${process.version}; time per call (median), memory allocated per call\n`);
const names = Object.keys(readers);
console.log(`| page | ${names.join(' | ')} |`);
console.log(`|---|${names.map(() => '---:').join('|')}|`);
for (const [name, html] of pages) {
  // all have to read the same blocks: an error is not a faster result
  const data = fh.parse(html, url).jsonLd();
  const blocks = new Set(data.items.map((i) => i.position)).size;
  for (const reader of names.slice(1)) {
    const n = readers[reader](html).length;
    if (data.errors.length > 0 || n !== blocks) throw new Error(`${name}: ${blocks} blocks (${data.errors.length} errors), ${n} by ${reader}`);
  }
  const cells = [];
  let base = 0;
  let baseMemory = 0;
  for (const reader of names) {
    const fn = () => readers[reader](html);
    const time = measure(fn);
    const memory = allocated(fn);
    if (reader === names[0]) {
      base = time;
      baseMemory = memory;
      cells.push(`**${fmt(time)}**, ${mb(memory)}`);
    } else {
      cells.push(`${fmt(time)} (${(time / base).toFixed(1)}x), ${mb(memory)} (${(memory / baseMemory).toFixed(0)}x)`);
    }
  }
  console.log(`| ${name}, ${Math.round(Buffer.byteLength(html) / 1024)} KB | ${cells.join(' | ')} |`);
}
