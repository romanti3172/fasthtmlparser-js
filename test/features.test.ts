// The features built on the parser, compared with what z3l.FastHtmlParser (.NET) makes of the same pages
// (tools/conformance/Features.cs; the format is in tools/conformance/README.md). Tags are named by their index in
// document order. Two sets of pages: the parser's conformance pages (testdata/conformance/input, expected in
// testdata/features/expected-conformance) and the pages made from the .NET feature tests (testdata/features/input,
// expected in testdata/features/expected). So far: attributes(), forms, markdown() and sanitize().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { htmlToMarkdown, parse, sanitizeHtml, SanitizeOptions, type HtmlDocument, type HtmlNode } from '../src/index.ts';

const testdata = new URL('../testdata/', import.meta.url);
const pageUrl = 'https://Example.com:443/catalog/page-1.html?sort=asc#top'; // as in tools/conformance/Features.cs

const sets: [input: string, expected: string][] = [
  ['conformance/input/', 'features/expected-conformance/'],
  ['features/input/', 'features/expected/'],
];

type Fields = [string, string][];

/** What Features.cs writes for attributes and forms, in the same shape. */
function dump(doc: HtmlDocument) {
  const attributes: [number, [string, string, string, boolean][]][] = [];
  const formOf: [number, number][] = [];
  for (const n of doc) {
    const list = n.attributes();
    if (list.length > 0) attributes.push([n.index, list.map((a) => [a.name, a.value, a.body(), a.hasValue])]);
    const form = n.form();
    if (form !== null) formOf.push([n.index, form.node.index]);
  }
  const forms = doc.forms().map((form) => {
    const controls = form.controls();
    return {
      tag: form.node.index,
      action: form.action,
      method: form.method,
      enctype: form.enctype,
      controls: controls.map((c: HtmlNode) => c.index),
      fields: form.fields(),
      fieldsBySubmitter: controls.map((c): [number, Fields] => [c.index, form.fields(c)]),
    };
  });
  return { attributes, forms, formOf };
}

test('attributes and forms are the same as in .NET', () => {
  let pages = 0;
  let tagsWithAttributes = 0;
  let forms = 0;
  let formOf = 0;
  const failures: string[] = [];
  for (const [input, expectedDir] of sets) {
    const files = readdirSync(new URL(expectedDir, testdata)).filter((f) => f.endsWith('.json')).sort();
    assert.ok(files.length > 100, `${files.length} pages in ${expectedDir}`);
    for (const file of files) {
      const name = file.slice(0, -5);
      const source = readFileSync(new URL(`${input}${name}.html`, testdata), 'utf8');
      const expected = JSON.parse(readFileSync(new URL(`${expectedDir}${file}`, testdata), 'utf8'));
      const got = dump(parse(source, pageUrl));
      pages++;
      tagsWithAttributes += expected.attributes.length;
      forms += expected.forms.length;
      formOf += expected.formOf.length;
      for (const field of ['attributes', 'forms', 'formOf'] as const) {
        try {
          assert.deepStrictEqual(got[field], expected[field]);
        } catch (e) {
          failures.push(`${expectedDir}${file} ${field}: ${(e as Error).message.slice(0, 1500)}`);
        }
      }
    }
  }
  assert.deepStrictEqual(failures, []);
  assert.ok(pages >= 600 && forms > 100 && formOf > 500, `${pages} pages, ${forms} forms, ${formOf} formOf`);
  console.log(`${pages} pages: ${tagsWithAttributes} tags with attributes, ${forms} forms, ${formOf} tags with a form`);
});

/** What Features.cs writes for Markdown, in the same shape. */
function markdownDump(doc: HtmlDocument, source: string) {
  const noLinks = { links: false, images: false };
  // the parts a port is asked for besides the whole page: the first few blocks of each kind
  const scopes = doc.css('article, main, table, ul, ol, blockquote, pre, dl, form, p').slice(0, 6);
  return {
    page: doc.markdown(),
    pageNoLinksNoImages: doc.markdown(noLinks),
    pageLinksOnly: doc.markdown({ images: false }),
    text: htmlToMarkdown(source), // no page URL: links stay as written
    scopes: scopes.map((t) => [t.index, t.markdown(), t.markdown(noLinks)]),
  };
}

test('markdown() is the same as in .NET', () => {
  let pages = 0;
  let scopes = 0;
  let chars = 0;
  const failures: string[] = [];
  for (const [input, expectedDir] of sets) {
    const files = readdirSync(new URL(expectedDir, testdata)).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const name = file.slice(0, -5);
      const source = readFileSync(new URL(`${input}${name}.html`, testdata), 'utf8');
      const expected = JSON.parse(readFileSync(new URL(`${expectedDir}${file}`, testdata), 'utf8')).markdown;
      const got = markdownDump(parse(source, pageUrl), source) as Record<string, unknown>;
      pages++;
      scopes += expected.scopes.length;
      chars += expected.page.length;
      for (const field of ['page', 'pageNoLinksNoImages', 'pageLinksOnly', 'text', 'scopes']) {
        try {
          // HtmlText.ToMarkdown gives null for an empty page, htmlToMarkdown ""
          assert.deepStrictEqual(got[field], expected[field] ?? '');
        } catch (e) {
          failures.push(`${expectedDir}${file} markdown.${field}: ${(e as Error).message.slice(0, 1500)}`);
        }
      }
    }
  }
  assert.deepStrictEqual(failures, []);
  assert.ok(pages >= 600 && scopes > 500, `${pages} pages, ${scopes} scopes`);
  console.log(`${pages} pages: markdown identical in 5 fields, ${scopes} scopes, ${chars} chars of page Markdown`);
});

/** The option sets of Features.cs besides the default one, so that every switch of SanitizeOptions is used. */
function sanitizeA(): SanitizeOptions {
  const options = new SanitizeOptions({ linkRel: 'nofollow noopener' });
  options.allowedAttributes.delete('style');
  options.allowedTags.add('iframe');
  options.removedWithContent.delete('iframe');
  options.allowedSchemes.add('ftp');
  options.allowedCssProperties.delete('color');
  return options;
}

const sanitizeB = () => new SanitizeOptions({ allowDataAttributes: true, allowDataImages: true, absoluteUrls: false });

/** What Features.cs writes for Sanitize, in the same shape. */
function sanitizeDump(doc: HtmlDocument, source: string) {
  const scopes = doc.css('article, main, table, ul, ol, blockquote, pre, dl, form, p').slice(0, 6);
  return {
    page: doc.sanitize(),
    pageA: doc.sanitize(sanitizeA()),
    pageB: doc.sanitize(sanitizeB()),
    text: sanitizeHtml(source), // no page URL
    scopes: scopes.map((t) => [t.index, t.sanitize()]),
  };
}

test('sanitize() is the same as in .NET', () => {
  let pages = 0;
  let scopes = 0;
  let chars = 0;
  const failures: string[] = [];
  for (const [input, expectedDir] of sets) {
    const files = readdirSync(new URL(expectedDir, testdata)).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const name = file.slice(0, -5);
      const source = readFileSync(new URL(`${input}${name}.html`, testdata), 'utf8');
      const expected = JSON.parse(readFileSync(new URL(`${expectedDir}${file}`, testdata), 'utf8')).sanitize;
      const got = sanitizeDump(parse(source, pageUrl), source) as Record<string, unknown>;
      pages++;
      scopes += expected.scopes.length;
      chars += expected.page.length;
      for (const field of ['page', 'pageA', 'pageB', 'text', 'scopes']) {
        try {
          // HtmlText.Sanitize gives null for an empty page, sanitizeHtml ""
          assert.deepStrictEqual(got[field], expected[field] ?? '');
        } catch (e) {
          failures.push(`${expectedDir}${file} sanitize.${field}: ${(e as Error).message.slice(0, 1500)}`);
        }
      }
    }
  }
  assert.deepStrictEqual(failures, []);
  assert.ok(pages >= 600 && scopes > 500, `${pages} pages, ${scopes} scopes`);
  console.log(`${pages} pages: sanitize identical in 5 fields, ${scopes} scopes, ${chars} chars of sanitized page`);
});
