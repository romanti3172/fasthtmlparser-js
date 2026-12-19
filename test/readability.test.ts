// article() and isProbablyReadable(): the main content of a page and its metadata, as Mozilla's Readability finds
// them. A port of ArticleTests, the Article parts of ArticleAndSanitizerHardeningTests and
// SanitizerAndReadabilityPackageTests (.NET), and the check against what .NET makes of the same pages: every field of
// the article on the pages of testdata/features, and on the 130 test pages of Mozilla Readability when
// FHP_READABILITY_PAGES points at their folder (test/test-pages of a clone of github.com/mozilla/readability).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { htmlToText, isProbablyReadable, parse, readArticle, sanitizeHtml, type ReadableArticle } from '../src/index.ts';

const testdata = new URL('../testdata/', import.meta.url);

// ----- the same as in .NET -----

const fields = ['title', 'byline', 'excerpt', 'siteName', 'publishedTime', 'image', 'language', 'content', 'textContent', 'length'] as const;

interface Expected {
  probablyReadable: boolean;
  article: Record<string, string | number | null> | null;
}

/** The differences of one page; [] when it is the same as in .NET. */
function compare(source: string, url: string, expected: Expected): string[] {
  const doc = parse(source, url);
  const failures: string[] = [];
  const readable = doc.isProbablyReadable();
  if (readable !== expected.probablyReadable) failures.push(`probablyReadable: ${readable}, .NET ${expected.probablyReadable}`);

  const article = doc.article();
  const want = expected.article;
  if (article === null || want === null) {
    if ((article === null) !== (want === null)) failures.push(`article: ${article === null ? 'null' : 'found'}, .NET ${want === null ? 'null' : 'found'}`);
    return failures;
  }
  for (const field of fields) {
    let value = want[field];
    // .NET wrote the data on Windows: its TextContent had "\r\n" between lines (written "\n" in the file), and Length
    // counted both chars. Here the lines end with "\n" alone.
    if (field === 'length') value = (value as number) - ((want.textContent as string).match(/\n/g) ?? []).length;
    const got = article[field as keyof ReadableArticle];
    if (got !== value) failures.push(`${field}:\n  got:  ${JSON.stringify(got)?.slice(0, 400)}\n  .NET: ${JSON.stringify(value)?.slice(0, 400)}`);
  }
  return failures;
}

test('article() and isProbablyReadable() are the same as in .NET', () => {
  const pageUrl = 'https://Example.com:443/catalog/page-1.html?sort=asc#top'; // as in tools/conformance/Features.cs
  const sets: [input: string, expected: string][] = [
    ['conformance/input/', 'features/expected-conformance/'],
    ['features/input/', 'features/expected/'],
  ];
  let pages = 0;
  let articles = 0;
  let readable = 0;
  const failures: string[] = [];
  for (const [input, expectedDir] of sets) {
    for (const file of readdirSync(new URL(expectedDir, testdata)).filter((f) => f.endsWith('.json')).sort()) {
      const name = file.slice(0, -5);
      const source = readFileSync(new URL(`${input}${name}.html`, testdata), 'utf8');
      const expected = JSON.parse(readFileSync(new URL(`${expectedDir}${file}`, testdata), 'utf8')) as Expected;
      pages++;
      if (expected.article !== null) articles++;
      if (expected.probablyReadable) readable++;
      for (const f of compare(source, pageUrl, expected)) failures.push(`${expectedDir}${file} ${f}`);
    }
  }
  assert.deepStrictEqual(failures, []);
  assert.ok(pages >= 600 && articles > 300, `${pages} pages, ${articles} articles`);
  console.log(`${pages} pages: ${articles} articles identical in ${fields.length} fields, isProbablyReadable identical (${readable} readable)`);
});

const mozillaPages = process.env.FHP_READABILITY_PAGES;
const skipMozilla = mozillaPages === undefined || mozillaPages === '' || !existsSync(mozillaPages)
  ? 'FHP_READABILITY_PAGES is not set: clone github.com/mozilla/readability and set it to its test/test-pages folder'
  : false;

test('article() on the test pages of Mozilla Readability is the same as in .NET', { skip: skipMozilla }, () => {
  const expectedDir = new URL('features/expected-articles/', testdata);
  const files = readdirSync(expectedDir).filter((f) => f.endsWith('.json')).sort();
  const dirs = readdirSync(mozillaPages!, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.deepStrictEqual(dirs, files.map((f) => f.slice(0, -5)).sort(), 'the test pages are those of the expected data');

  const failures: string[] = [];
  let articles = 0;
  for (const file of files) {
    const name = file.slice(0, -5);
    const source = readFileSync(`${mozillaPages}/${name}/source.html`, 'utf8');
    const expected = JSON.parse(readFileSync(new URL(file, expectedDir), 'utf8')) as Expected;
    if (expected.article !== null) articles++;
    for (const f of compare(source, 'http://fakehost/test/page.html', expected)) failures.push(`${name} ${f}`);
  }
  assert.deepStrictEqual(failures, []);
  assert.equal(files.length, 130);
  console.log(`${files.length} Mozilla test pages: ${articles} articles identical in ${fields.length} fields`);
});

/** The words of a text, for F1: lower case, split at anything that is not a letter, digit or '_'. */
function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{Mn}\p{Nd}\p{Pc}]+/u).filter((w) => w.length > 0);
}

function f1(actual: string, expected: string): number {
  const a = words(actual);
  const e = words(expected);
  if (a.length === 0 && e.length === 0) return 1;
  const bag = new Map<string, number>();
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
  const precision = common / a.length;
  const recall = common / e.length;
  return (2 * precision * recall) / (precision + recall);
}

test('the test pages of Mozilla Readability give the articles Readability gives', { skip: skipMozilla }, () => {
  // The text of each article is compared with the expected one word by word (F1), and the metadata field by field.
  let sum = 0;
  let pages = 0;
  let fieldCount = 0;
  let same = 0;
  const report: string[] = [];
  const spaces = (s: string) => s.replace(/\s+/g, ' ').trim();
  for (const name of readdirSync(mozillaPages!).sort()) {
    const dir = `${mozillaPages}/${name}`;
    if (!existsSync(`${dir}/source.html`)) continue;
    const expectedText = htmlToText(readFileSync(`${dir}/expected.html`, 'utf8'));
    const metadata = JSON.parse(readFileSync(`${dir}/expected-metadata.json`, 'utf8')) as Record<string, unknown>;
    const article = parse(readFileSync(`${dir}/source.html`, 'utf8'), 'http://fakehost/test/page.html').article();
    const score = f1(htmlToText(article?.content ?? ''), expectedText);
    sum += score;
    pages++;
    if (score < 0.8) report.push(`${name}: F1 ${score.toFixed(2)}`);
    const values: [string, string | null | undefined][] = [
      ['title', article?.title], ['byline', article?.byline], ['excerpt', article?.excerpt],
      ['siteName', article?.siteName], ['publishedTime', article?.publishedTime], ['lang', article?.language],
    ];
    for (const [field, value] of values) {
      const want = metadata[field];
      if (typeof want !== 'string') continue;
      fieldCount++;
      if (spaces(want) === spaces(value ?? '')) same++;
    }
  }
  const mean = sum / pages;
  console.log(`${pages} pages: mean F1 ${mean.toFixed(3)}, metadata ${same}/${fieldCount}`);
  assert.ok(mean >= 0.98, report.join('\n'));
  assert.ok(same / fieldCount >= 0.97, `metadata ${same}/${fieldCount}`);
});

// ----- ArticleTests -----

const paragraph =
  'The quick brown fox jumps over the lazy dog, again and again, while the reporters watch, take notes, and ask ' +
  'whether the dog will ever wake up, which, as everyone knows, it never does before noon.';

const page = (head: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

const newsBody =
  '<nav class="menu"><ul><li><a href="/">Home</a></li><li><a href="/news">News</a></li><li><a href="/sport">Sport</a></li></ul></nav>' +
  '<div class="sidebar"><h3>Popular</h3><ul><li><a href="/a">Another story people read</a></li><li><a href="/b">And one more story</a></li></ul></div>' +
  '<div id="main"><article class="post">' +
  '<h1>Foxes and dogs: a story of a long morning</h1>' +
  '<p class="byline">By <a rel="author" href="/authors/jane">Jane Doe</a></p>' +
  `<p>${paragraph}</p>` +
  '<p style="color:red" onclick="track()">A second paragraph, with <a href="/more">a link</a> and <b>bold</b> text, ' +
  'long enough to count as a paragraph of the story and not as a caption, as the rules say.</p>' +
  '<img data-src="/img/fox.jpg" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="A fox">' +
  '<script>var tracking = 1;</script>' +
  `<p>${paragraph} ${paragraph}</p>` +
  '<div class="share-buttons"><a href="https://twitter.com/share">Tweet</a> <a href="https://facebook.com/share">Share</a></div>' +
  '<p hidden>A hidden paragraph that a reader does not see, so it is not a part of the article that is shown.</p>' +
  '</article></div>' +
  '<div id="comments"><h3>Comments</h3><p>First! What a great story about a fox, I loved every word of it, really.</p></div>' +
  '<footer class="footer"><p>Copyright 2026 Example News. All rights reserved. Terms of use and privacy policy.</p></footer>';

test('the article is the story, without the rest of the page', () => {
  const article = parse(page('<title>Foxes and dogs: a story of a long morning | Example News</title>', newsBody),
    'https://news.example.com/2026/11/foxes').article();

  assert.ok(article !== null);
  const text = article.textContent;
  assert.ok(text.includes('The quick brown fox jumps over the lazy dog'));
  assert.ok(text.includes('A second paragraph'));
  for (const notArticle of ['Home', 'Popular', 'First!', 'Copyright', 'tracking', 'hidden paragraph', 'Tweet']) {
    assert.ok(!text.includes(notArticle), `${notArticle} in: ${text}`);
  }

  // clean HTML: no scripts, handlers, styles, classes; the links and the lazy image absolute
  const content = article.content;
  assert.ok(!/onclick|style=|class=|<script/i.test(content), content);
  assert.ok(content.includes('<a href="https://news.example.com/more">a link</a>'), content);
  assert.ok(content.includes('<img src="https://news.example.com/img/fox.jpg" alt="A fox">'), content);
  assert.ok(article.markdown.includes('[a link](https://news.example.com/more)'), article.markdown);
  assert.ok(article.markdown.includes('![A fox](https://news.example.com/img/fox.jpg)'), article.markdown);

  assert.equal(article.title, 'Foxes and dogs: a story of a long morning');
  assert.equal(article.byline, 'By Jane Doe'); // the text of the byline element, as Readability takes it
  assert.equal(article.language, 'en');
  assert.equal(article.length, article.textContent.length);
  assert.ok(article.excerpt?.startsWith('The quick brown fox'), article.excerpt ?? 'null');
});

test('metadata from JSON-LD comes first', () => {
  const jsonLd =
    '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Site"},' +
    '{"@type":"NewsArticle","headline":"Foxes and dogs","author":[{"@type":"Person","name":"Jane Doe"},{"name":"John Roe"}],' +
    '"datePublished":"2026-11-20T08:00:00Z","description":"What the fox did.","publisher":{"name":"Example News"},' +
    '"image":{"@type":"ImageObject","url":"/img/lead.jpg"}}]}</script>';
  const meta =
    '<meta property="og:title" content="OG title"><meta property="og:site_name" content="OG site">' +
    '<meta name="author" content="Meta Author"><meta property="og:image" content="https://cdn.example.com/og.jpg">';

  const article = parse(page('<title>Page title</title>' + jsonLd + meta, newsBody), 'https://news.example.com/2026/11/foxes').article();

  assert.ok(article !== null);
  assert.equal(article.title, 'Foxes and dogs');
  assert.equal(article.byline, 'Jane Doe, John Roe');
  assert.equal(article.excerpt, 'What the fox did.');
  assert.equal(article.siteName, 'Example News');
  assert.equal(article.publishedTime, '2026-11-20T08:00:00Z');
  assert.equal(article.image, 'https://news.example.com/img/lead.jpg');
});

test('metadata from JSON-LD: references are not followed, the meta tags give those fields (Yoast)', () => {
  // Yoast gives the author, the publisher and the image as {"@id"} references into the graph. They are not followed,
  // as in Readability: the publisher is the company, not the site, and the "primaryimage" may be any picture of the
  // text, so og:site_name and og:image win
  const jsonLd =
    '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[' +
    '{"@type":"Article","@id":"https://news.example.com/foxes/#article","headline":"Foxes and dogs",' +
    '"author":{"@id":"https://news.example.com/#/schema/person/jane"},"publisher":{"@id":"https://news.example.com/#organization"},' +
    '"image":{"@id":"https://news.example.com/foxes/#primaryimage"},"datePublished":"2026-11-20T08:00:00+00:00"},' +
    '{"@type":"ImageObject","@id":"https://news.example.com/foxes/#primaryimage","url":"https://news.example.com/img/lead.jpg"},' +
    '{"@type":"Organization","@id":"https://news.example.com/#organization","name":"Example News"},' +
    '{"@type":"Person","@id":"https://news.example.com/#/schema/person/jane","name":"Jane Doe"}]}</script>';
  const meta = '<meta property="og:site_name" content="OG site"><meta property="og:image" content="https://cdn.example.com/og.jpg">';

  const article = parse(page('<title>Page title</title>' + jsonLd + meta, newsBody), 'https://news.example.com/foxes/').article();

  assert.ok(article !== null);
  assert.equal(article.title, 'Foxes and dogs');
  assert.equal(article.publishedTime, '2026-11-20T08:00:00+00:00');
  assert.equal(article.siteName, 'OG site');
  assert.equal(article.image, 'https://cdn.example.com/og.jpg');
});

test('metadata from JSON-LD as sites write it', () => {
  // a raw line break in a string and a trailing semicolon: not JSON, read anyway
  const jsonLd = '<script type="application/ld+json">\n{"@type":"NewsArticle","headline":"Foxes and dogs",' +
    '"description":"What the fox\ndid.","author":"Jane Doe"};\n</script>';

  const article = parse(page('<title>Page title</title>' + jsonLd, newsBody), 'https://news.example.com/x').article();

  assert.equal(article?.title, 'Foxes and dogs');
  assert.equal(article?.excerpt, 'What the fox did.');
  assert.equal(article?.byline, 'Jane Doe');
});

test('the image is the image, not its type or size', () => {
  // og:image:type came after og:image and took its place: "image/jpeg" as the address of the image
  const meta = '<meta property="og:image" content="https://cdn.example.com/lead.webp">' +
    '<meta property="og:image:width" content="1920"><meta property="og:image:type" content="image/jpeg">' +
    '<meta property="og:title:alt" content="not the title"><meta property="og:title" content="The title">';
  const article = parse(page(meta, newsBody), 'https://news.example.com/x').article();

  assert.equal(article?.image, 'https://cdn.example.com/lead.webp');
  assert.equal(article?.title, 'The title');
});

for (const image of ['javascript:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>', 'vbscript:x']) {
  test(`the image is a web address only: ${image}`, () => {
    const meta = `<meta property="og:image" content="${image}">`;
    assert.equal(parse(page(meta, newsBody), 'https://news.example.com/x').article()?.image, null);
    assert.equal(parse(page(meta, newsBody)).article()?.image, null);
    assert.equal(parse(page('<meta property="og:image" content="/img/a.png">', newsBody)).article()?.image, '/img/a.png');
  });
}

test('the image is an address System.Uri reads as an http one', () => {
  // as .NET: a backslash may stand for the slashes after the scheme, not in the host
  const image = (address: string) => parse(page(`<meta property="og:image" content="${address}">`, newsBody), 'https://news.example.com/x').article()?.image;
  assert.equal(image('http:\\\\cdn.example.com/a.jpg'), 'http:\\\\cdn.example.com/a.jpg');
  assert.equal(image('http:\\\\cdn.example.com\\a.jpg'), null);
  assert.equal(image('https://exa mple.com/a.jpg'), null);
  assert.equal(image('http://x:99999/a.jpg'), null);
  assert.equal(image('//cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
});

test('metadata from the meta tags when there is no JSON-LD', () => {
  const meta =
    '<meta property="og:title" content="The &amp; title"><meta property="og:site_name" content="Example News">' +
    '<meta name="author" content="Meta Author"><meta property="article:published_time" content="2026-11-21">' +
    '<meta name="description" content="A description."><meta name="twitter:image" content="/t.jpg">' +
    '<script type="application/ld+json">{ broken json</script>';

  const article = parse(page('<title>Page title</title>' + meta, newsBody), 'https://news.example.com/x').article();

  assert.ok(article !== null);
  assert.equal(article.title, 'The & title');
  assert.equal(article.byline, 'Meta Author');
  assert.equal(article.excerpt, 'A description.');
  assert.equal(article.siteName, 'Example News');
  assert.equal(article.publishedTime, '2026-11-21');
  assert.equal(article.image, 'https://news.example.com/t.jpg');
});

for (const [title, expected] of [
  ['A long article title about foxes | Example News', 'A long article title about foxes'],
  ['Example News - A long article title about foxes and dogs', 'A long article title about foxes and dogs'],
  ['Example News: A long article title about foxes', 'A long article title about foxes'],
  ['Short | Site', 'Short | Site'],
]) {
  test(`the title without the site name: ${title}`, () => {
    const article = parse(page(`<title>${title}</title>`, `<div><p>${paragraph}</p><p>${paragraph}</p></div>`)).article();
    assert.equal(article?.title, expected);
  });
}

test('a page without text has no article', () => {
  assert.equal(parse('').article(), null);
  assert.equal(parse('<html><body><script>x()</script><img src=a.png></body></html>').article(), null);
});

test('a short page still gives its text', () => {
  // less than 500 chars: Readability tries again with fewer rules and takes the longest result
  const article = parse(page('<title>Note</title>', '<div class="comment"><p>Only a short note here, in a part named comment.</p></div>')).article();

  assert.ok(article !== null);
  assert.equal(article.textContent, 'Only a short note here, in a part named comment.');
});

test('data tables are kept, layout lists of links are not', () => {
  let rows = '';
  for (let i = 1; i <= 12; i++) rows += `<tr><td>Fox ${i}</td><td>${i * 3} kg</td><td>Forest</td></tr>`;
  const body = `<div class="content"><p>${paragraph}</p><table><tr><th>Name</th><th>Weight</th><th>Home</th></tr>${rows}</table>` +
    `<p>${paragraph}</p><ul class="related"><li><a href="/1">Related one</a></li><li><a href="/2">Related two</a></li></ul></div>`;

  const article = parse(page('<title>Foxes by weight in a forest near us</title>', body)).article();

  assert.ok(article !== null);
  assert.ok(article.content.includes('<th>Weight</th>'), article.content);
  assert.ok(article.markdown.includes('| Fox 12 | 36 kg | Forest |'), article.markdown);
  assert.ok(!article.textContent.includes('Related one'), article.content);
});

test('isProbablyReadable() for an article, not for a list of links', () => {
  assert.ok(parse(page('', newsBody)).isProbablyReadable());
  assert.ok(parse(page('', newsBody)).isProbablyReadable(100, 5));

  let links = '';
  for (let i = 1; i <= 50; i++) links += `<li><a href="/${i}">Story number ${i}</a></li>`;
  assert.ok(!parse(page('', `<ul>${links}</ul>`)).isProbablyReadable());
  assert.ok(!parse(page('', `<p hidden>${paragraph}${paragraph}${paragraph}</p>`)).isProbablyReadable());
});

test('the fixture pages give an article or nothing, and never throw', () => {
  for (const dir of ['books', 'quotes', 'webscraper']) {
    for (const file of readdirSync(new URL(`${dir}/`, testdata)).filter((f) => f.endsWith('.html'))) {
      const article = parse(readFileSync(new URL(`${dir}/${file}`, testdata), 'utf8'), `https://example.com/${dir}/${file}`).article();
      if (article === null) continue;
      assert.ok(article.length > 0, file);
      assert.equal(typeof article.markdown, 'string');
    }
  }
});

// ----- readArticle() and isProbablyReadable() on a string (SanitizerAndReadabilityPackageTests) -----

test('readArticle() is the article of the parsed page', () => {
  const html = '<html><head><title>A title of the story about foxes</title></head><body><nav><a href=/>Home</a></nav>' +
    '<article><p>The quick brown fox jumps over the lazy dog, again and again, while the reporters watch, take notes, and ask.</p>' +
    '<p>A second paragraph, long enough to count as one, with <a href="/more">a link</a> in it, as the rules say.</p></article></body></html>';

  const article = readArticle(html, 'https://example.com/news/1');
  const expected = parse(html, 'https://example.com/news/1').article();

  assert.ok(article !== null && expected !== null);
  assert.equal(article.content, expected.content);
  assert.equal(article.title, expected.title);
  assert.ok(article.markdown.includes('[a link](https://example.com/more)'), article.markdown);

  assert.equal(readArticle(''), null);
  assert.equal(isProbablyReadable(''), false);
  assert.equal(isProbablyReadable(html), false);
  assert.equal(isProbablyReadable(html, 50, 5), true);
});

// ----- hostile markup (ArticleAndSanitizerHardeningTests) -----

const many = 100_000;
const hostile: Record<string, () => string> = {
  'deep divs': () => '<div>'.repeat(many) + 'text, with commas' + '</div>'.repeat(many),
  'deep divs with line breaks': () => '<div>x<br>'.repeat(many / 4) + '</div>'.repeat(many / 4),
  'deep headings': () => '<title>A title of the page here</title>' + '<h2>'.repeat(many) + 'x' + '</h2>'.repeat(many),
  'deep bylines': () => '<div class="author">'.repeat(many) + 'x' + '</div>'.repeat(many),
  'deep articles': () => '<article>'.repeat(many / 4) + 'text of an article, long enough to count. '.repeat(10) + '</article>'.repeat(many / 4),
  'deep spans': () => '<span>'.repeat(many) + 'x',
  'unclosed paragraphs': () => '<p>a'.repeat(many),
  'unclosed list items': () => '<ul>' + '<li>a'.repeat(many),
  'unclosed cells': () => '<table><tr><td>a'.repeat(many / 4),
  'cells out of tables': () => '<p><td><div>a'.repeat(many / 4),
  'many paragraphs': () => '<div>' + '<div class="x"><p>Some text, with commas, long enough to count as a paragraph.</p></div>'.repeat(many / 4) + '</div>',
};

for (const [name, make] of Object.entries(hostile)) {
  test(`hostile markup is read in linear time: ${name}`, () => {
    const doc = parse('<html><body>' + make() + '</body></html>');
    // Milliseconds when linear, well under the limit on a slow CI runner.
    const started = performance.now();
    const sanitized = doc.sanitize();
    doc.article();
    doc.isProbablyReadable();
    const ms = performance.now() - started;
    assert.ok(ms < 10_000, `${name}: ${ms.toFixed(0)} ms`);
    assert.equal(sanitizeHtml(sanitized), sanitized, name);
  });
}
