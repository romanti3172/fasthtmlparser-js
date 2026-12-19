// The article of a page, from the HTML string to the clean content and the metadata: fasthtmlparser's article()
// against Mozilla's Readability (@mozilla/readability, the reader view of Firefox) on a DOM made by jsdom, as its
// README shows, and on linkedom, a faster DOM. Readability changes the DOM it is given, so each call parses the page
// anew; the parsing is part of the time of all of them. The pages are the 130 test pages of Mozilla Readability.
//
// Time is the median per call; memory is what one call allocates (heap used after the call, from a collected heap,
// with a new space big enough that no collection runs during most calls). Quality: the words of the article
// against Readability's own expected output (expected.html of each page), as F1.
//
//   npm install && npm run bench:readability <readability>/test/test-pages   (build the library first: npm run build in ..)
//
// The pages are not in this repository (Apache License 2.0): clone github.com/mozilla/readability.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as fh from 'z3l-fasthtmlparser';
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { JSDOM, VirtualConsole } from 'jsdom';
import { parseHTML } from 'linkedom';

const url = 'http://fakehost/test/page.html';
const dir = process.argv[2] ?? process.env.FHP_READABILITY_PAGES;
if (!dir || !existsSync(dir)) {
  console.error('usage: node --expose-gc readability.mjs <readability>/test/test-pages');
  process.exit(1);
}
const only = process.argv[3]; // one page, for a quick look
const pages = readdirSync(dir)
  .filter((name) => existsSync(join(dir, name, 'source.html')) && (!only || name === only))
  .sort()
  .map((name) => ({
    name,
    html: readFileSync(join(dir, name, 'source.html'), 'utf8'),
    expected: fh.htmlToText(readFileSync(join(dir, name, 'expected.html'), 'utf8')),
  }));

const quiet = new VirtualConsole(); // jsdom: no CSS errors on the console

const extractors = {
  fasthtmlparser: (html) => fh.parse(html, url).article(),
  'Readability + jsdom': (html) => {
    const { window } = new JSDOM(html, { url, virtualConsole: quiet });
    const article = new Readability(window.document).parse();
    window.close(); // jsdom keeps a window alive until it is closed
    return article;
  },
  'Readability + linkedom': (html) => {
    const { document } = parseHTML(html);
    return new Readability(document).parse();
  },
};

const checks = {
  fasthtmlparser: (html) => fh.parse(html).isProbablyReadable(),
  'Readability + jsdom': (html) => {
    const { window } = new JSDOM(html, { url, virtualConsole: quiet });
    const readable = isProbablyReaderable(window.document);
    window.close();
    return readable;
  },
  'Readability + linkedom': (html) => isProbablyReaderable(parseHTML(html).document),
};

/** Median time per call in microseconds: batches of calls for about `seconds`, after a warm-up. */
function measure(fn, seconds) {
  let batch = 1;
  for (;;) {
    const t = performance.now();
    for (let i = 0; i < batch; i++) fn();
    if (performance.now() - t > 10) break;
    batch *= 2;
  }
  const until = performance.now() + seconds * 200;
  while (performance.now() < until) fn(); // warm-up
  globalThis.gc();
  const samples = [];
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end || samples.length < 5) {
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
  for (let i = 0; i < 7; i++) {
    globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    const result = fn();
    samples.push(process.memoryUsage().heapUsed - before);
    if (result === undefined) throw new Error(); // keep the result alive until it is measured
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

function words(text) {
  return text.toLowerCase().split(/[^\p{L}\p{Mn}\p{Nd}\p{Pc}]+/u).filter((w) => w.length > 0);
}

function f1(actual, expected) {
  const a = words(actual);
  const e = words(expected);
  if (a.length === 0 && e.length === 0) return 1;
  const bag = new Map();
  for (const w of e) bag.set(w, (bag.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of a) {
    const n = bag.get(w) ?? 0;
    if (n > 0) {
      bag.set(w, n - 1);
      common++;
    }
  }
  if (common === 0) return 0;
  const p = common / a.length;
  const r = common / e.length;
  return (2 * p * r) / (p + r);
}

const fmt = (us) => (us >= 1000 ? `${(us / 1000).toFixed(2)} ms` : `${Math.round(us)} μs`);
const mb = (bytes) => (bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`);
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const names = Object.keys(extractors);
const seconds = Number(process.env.BENCH_SECONDS ?? 0.4);
const results = Object.fromEntries(names.map((n) => [n, { time: [], memory: [], f1: [], failed: 0, checkTime: [] }]));
const perPage = [];

console.error(`${pages.length} pages, ${seconds} s per page and extractor`);
for (const { name, html, expected } of pages) {
  const row = { name, kb: Buffer.byteLength(html) / 1024 };
  for (const extractor of names) {
    const fn = () => extractors[extractor](html);
    const r = results[extractor];
    let article;
    try {
      article = fn();
    } catch {
      r.failed++;
      row[extractor] = null;
      continue;
    }
    // the words of the article as its HTML gives them, the same way for all
    r.f1.push(f1(article ? fh.htmlToText(article.content ?? '') : '', expected));
    const time = measure(() => fn() ?? null, seconds);
    const memory = allocated(() => fn() ?? null);
    const checkTime = measure(() => checks[extractor](html), seconds / 4);
    r.time.push(time);
    r.memory.push(memory);
    r.checkTime.push(checkTime);
    row[extractor] = { time, memory };
  }
  perPage.push(row);
  // jsdom frees its windows only when the event loop runs: without this the heap fills up after some 30 pages
  for (let k = 0; k < 3; k++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    globalThis.gc();
  }
  console.error(`${name}: ${names.map((n) => (row[n] ? fmt(row[n].time) : 'fails')).join(' | ')} (heap ${mb(process.memoryUsage().heapUsed)})`);
}

const sum = (values) => values.reduce((a, b) => a + b, 0);
console.log(`Node ${process.version}; ${pages.length} test pages of Mozilla Readability (${mb(sum(pages.map((p) => Buffer.byteLength(p.html))))}), ` +
  `@mozilla/readability 0.6.0, jsdom, linkedom; parsing included\n`);
console.log('| | ' + names.join(' | ') + ' |');
console.log('|---|' + names.map(() => '---:').join('|') + '|');
const base = results[names[0]];
const cell = (n, f, unit) => {
  const v = f(results[n]);
  const b = f(base);
  return n === names[0] ? `**${unit(v)}**` : `${unit(v)} (${(v / b).toFixed(1)}x)`;
};
console.log('| article: all pages, one after another | ' + names.map((n) => cell(n, (r) => sum(r.time), fmt)).join(' | ') + ' |');
console.log('| article: median page | ' + names.map((n) => cell(n, (r) => median(r.time), fmt)).join(' | ') + ' |');
console.log('| article: memory allocated, median page | ' + names.map((n) => cell(n, (r) => median(r.memory), mb)).join(' | ') + ' |');
console.log('| article: memory allocated, all pages | ' + names.map((n) => cell(n, (r) => sum(r.memory), mb)).join(' | ') + ' |');
console.log('| isProbablyReadable: all pages | ' + names.map((n) => cell(n, (r) => sum(r.checkTime), fmt)).join(' | ') + ' |');
console.log('| words of the article vs expected (mean F1) | ' + names.map((n) => `${(sum(results[n].f1) / results[n].f1.length).toFixed(3)}`).join(' | ') + ' |');
console.log('| pages that fail | ' + names.map((n) => results[n].failed).join(' | ') + ' |');

// the largest pages, and some of the usual size
const largest = [...perPage].sort((a, b) => b.kb - a.kb).slice(0, 4);
console.log('\nThe largest pages:\n');
console.log('| page | ' + names.join(' | ') + ' |');
console.log('|---|' + names.map(() => '---:').join('|') + '|');
for (const row of largest) {
  const b = row[names[0]];
  console.log(`| ${row.name}, ${Math.round(row.kb)} KB | ` + names.map((n) => {
    const v = row[n];
    if (!v) return 'fails';
    return n === names[0] ? `**${fmt(v.time)}**, ${mb(v.memory)}` : `${fmt(v.time)} (${(v.time / b.time).toFixed(1)}x), ${mb(v.memory)}`;
  }).join(' | ') + ' |');
}
