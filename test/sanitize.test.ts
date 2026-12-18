// sanitize(): the cases of SanitizerTests, SanitizerAndReadabilityPackageTests and the sanitizer part of
// ArticleAndSanitizerHardeningTests in the .NET version (the same inputs, the same expected HTML), and the
// differential check: random broken markup is sanitized and the result is parsed by parse5 (a parser that follows
// the HTML standard, as browsers do; a test-only dependency); a browser must see only allowed elements and
// attributes in it, and sanitizing it again changes nothing. features.test.ts compares whole pages with .NET.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse as parseHtml5 } from 'parse5';
import {
  parse,
  sanitizeHtml,
  htmlToText,
  SanitizeOptions,
  Tag,
  defaultSanitizeTags,
  defaultSanitizeAttributes,
} from '../src/index.ts';

const S = (html: string, options?: SanitizeOptions) => sanitizeHtml(html, options);
const fixture = (path: string) => readFileSync(new URL(`../testdata/${path}`, import.meta.url), 'utf8');

const fixtures: [string, string][] = [
  ['quotes/page1.html', 'https://quotes.toscrape.com/'],
  ['quotes/page2.html', 'https://quotes.toscrape.com/page/2/'],
  ['quotes/author-einstein.html', 'https://quotes.toscrape.com/author/Albert-Einstein/'],
  ['quotes/tag-love.html', 'https://quotes.toscrape.com/tag/love/'],
  ['quotes/tableful.html', 'https://quotes.toscrape.com/tableful/'],
  ['quotes/login.html', 'https://quotes.toscrape.com/login'],
  ['books/index.html', 'https://books.toscrape.com/'],
  ['books/category-mystery.html', 'https://books.toscrape.com/catalogue/category/books/mystery_3/index.html'],
  ['books/product-light-in-the-attic.html', 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html'],
];

const knownCases: [string, string][] = [
  ['<script>alert(1)</script>hello', 'hello'],
  ['<img src=x onerror=alert(1)>', '<img src="x">'],
  ['<a href="javascript:alert(1)">x</a>', '<a>x</a>'],
  ['<a href="JaVaScRiPt:alert(1)">x</a>', '<a>x</a>'],
  ['<a href="jav&#x09;ascript:alert(1)">x</a>', '<a>x</a>'],
  ['<a href="jav&#x0A;ascript:alert(1)">x</a>', '<a>x</a>'],
  ['<a href=" &#14; javascript:alert(1)">x</a>', '<a>x</a>'],
  ['<a href="java script:alert(1)">x</a>', '<a>x</a>'],
  ['<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>', '<a>x</a>'],
  ['<a href="vbscript:msgbox(1)">x</a>', '<a>x</a>'],
  ['<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>', '<a>x</a>'],
  ['<svg><style><img src=x onerror=alert(1)></style></svg>', ''],
  ['<svg onload=alert(1)><circle r=1></circle></svg>after', 'after'],
  ['<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>', ''],
  ['<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>', ''],
  ['<template><img src=x onerror=1></template>t', 't'],
  ['<title><img src=x onerror=alert(1)></title><style>*{}</style><xmp><script>alert(1)</script></xmp>', ''],
  ['<iframe src="https://evil"></iframe><iframe srcdoc="<script>alert(1)</script>"></iframe>x', 'x'],
  ['<form action="x"><input name=a><button>Go</button></form>after', 'after'],
  ['<object data="x.swf"></object><embed src="x.swf">e', 'e'],
  ['<base href="https://evil/"><meta http-equiv="refresh" content="0;url=javascript:alert(1)"><link rel=stylesheet href=x>', ''],
  ['<div onmouseover="alert(1)" ONCLICK=x OnFocus=y>t</div>', '<div>t</div>'],
  ['<img src=1 alt="x`onerror=alert(1)`">', '<img src="1" alt="x`onerror=alert(1)`">'],
  ['<img src="a" alt=\'"><script>alert(1)</script>\'>', '<img src="a" alt="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">'],
  ['<p title="a\nb" title="second">x</p>', '<p title="a\nb">x</p>'],
  ['<!-- <img src=x onerror=alert(1)> -->c', 'c'],
  // A browser reads "<![CDATA[<img ...>" as a bogus comment; the parser finds the img in it. What is kept of it is
  // checked as any other tag, so the result is still safe.
  ['<![CDATA[<img src=x onerror=alert(1)>]]>d', '<img src="x">]]&gt;d'],
  ['a < b > c &amp; &lt;script&gt; &copy; &nbsp;x', 'a &lt; b &gt; c &amp; &lt;script&gt; © &nbsp;x'],
  ['<b>unclosed <i>tags', '<b>unclosed <i>tags</i></b>'],
  ['<b><i>bold italic</b> rest</i>', '<b><i>bold italic</i></b> rest'],
  ['<p>one<p>two', '<p>one</p><p>two</p>'],
  ['<ul><li>a<li>b</ul>', '<ul><li>a</li><li>b</li></ul>'],
  ['<table><tr><td>1<td>2</table>', '<table><tr><td>1</td><td>2</td></tr></table>'],
  ['<font color=red face=x size=1>red</font> <center>c</center>', '<font color="red" face="x" size="1">red</font> <center>c</center>'],
  ['<x-widget>custom</x-widget>', 'custom'],
  ['<img src="x" <script>', ''],
  ['text <img src=x onerror=alert(1)', 'text '],
  ['</p></div>stray end tags</b>', 'stray end tags'],
  ['<br/><hr/><wbr>', '<br><hr><wbr>'],
  ['<div/>x', '<div></div>x'],
];

test('known cases and XSS vectors', () => {
  for (const [html, expected] of knownCases) assert.equal(S(html), expected, html);
});

test('relative URLs and allowed schemes stay', () => {
  assert.equal(
    S('<a href="/rel/path">r</a><a href=#top>h</a><a href=?q=1>q</a><a href="mailto:a@b.c">m</a>'
      + '<a href="tel:+123">t</a><a href="https://ok.com/a?b=1&amp;c=2">ok</a>'),
    '<a href="/rel/path">r</a><a href="#top">h</a><a href="?q=1">q</a><a href="mailto:a@b.c">m</a>'
      + '<a href="tel:+123">t</a><a href="https://ok.com/a?b=1&amp;c=2">ok</a>');
});

test('URLs are made absolute with the page URL', () => {
  const doc = parse('<a href="../x?a=1&amp;b=2">x</a><img src="i.png" srcset="s.png 1x, //cdn.example.com/b.png 2x">', 'https://example.com/blog/post/');
  assert.equal(doc.sanitize(),
    '<a href="https://example.com/blog/x?a=1&amp;b=2">x</a><img src="https://example.com/blog/post/i.png" '
      + 'srcset="https://example.com/blog/post/s.png 1x, https://cdn.example.com/b.png 2x">');
  assert.equal(doc.sanitize(new SanitizeOptions({ absoluteUrls: false })),
    '<a href="../x?a=1&amp;b=2">x</a><img src="i.png" srcset="s.png 1x, //cdn.example.com/b.png 2x">');
  // a plain object works as the options too
  assert.equal(doc.sanitize({ absoluteUrls: false }), doc.sanitize(new SanitizeOptions({ absoluteUrls: false })));

  // "#" keeps its empty fragment, as System.Uri writes it
  const page = parse('<a href="#">top</a>', 'https://example.com/a?b=1#c');
  assert.equal(page.sanitize(), '<a href="https://example.com/a?b=1#">top</a>');
  assert.equal(page.node(0)!.href(), 'https://example.com/a?b=1#');
});

test('srcset loses only the bad candidates', () => {
  assert.equal(S('<img srcset="a.png 1x, javascript:alert(1) 2x, b.png 3x">'), '<img srcset="a.png 1x, b.png 3x">');
  assert.equal(S('<img srcset="javascript:alert(1) 2x">'), '<img>');
});

test('data images only when allowed', () => {
  const html = '<img src="data:image/png;base64,iVBORw0KGgo="><img src="data:image/svg+xml;base64,PHN2Zz4=">';
  assert.equal(S(html), '<img><img>');
  assert.equal(S(html, new SanitizeOptions({ allowDataImages: true })), '<img src="data:image/png;base64,iVBORw0KGgo="><img>');
});

test('styles keep only plain allowed declarations', () => {
  assert.equal(
    S('<p style="color:red;background:url(javascript:alert(1));width:expression(alert(1));font-family: \'Times New Roman\';position:fixed">s</p>'),
    '<p style="color: red; font-family: \'Times New Roman\'">s</p>');
  assert.equal(S('<p style="color:\\72 ed; behavior:url(x.htc); -moz-binding:url(x)">s</p>'), '<p>s</p>');
  assert.equal(S('<p style="color: red /* */">s</p>'), '<p>s</p>');
  assert.equal(S('<p style="background-image: image-set(\'x.png\' 1x)">s</p>'), '<p>s</p>');
  const without = new SanitizeOptions();
  without.allowedAttributes.delete('style');
  assert.equal(S('<p style="color:red">s</p>', without), '<p>s</p>');
  // .NET compares ignoring case by the simple upper case: "ſ" is an "s", so "expreſſion" is found
  assert.equal(S('<p style="font-family: expreſſion">s</p>'), '<p>s</p>');
});

test('of attributes with the same name the first is kept, in lower case', () => {
  assert.equal(S('<div ID=a id=b class=c CLASS=d>t</div>'), '<div id="a" class="c">t</div>');
});

test('options change what is kept', () => {
  const options = new SanitizeOptions({ allowDataAttributes: true, linkRel: 'nofollow noopener' });
  options.allowedTags.add('iframe');
  options.allowedAttributes.add('allowfullscreen');
  options.allowedTags.delete('b');
  assert.equal(
    S('<iframe src="https://www.youtube.com/embed/x" allowfullscreen srcdoc="<b>"></iframe><b>bold</b>'
      + '<span data-id=7 onclick=x>s</span><a href=/x rel=author>l</a><a rel=author>no href</a>', options),
    '<iframe src="https://www.youtube.com/embed/x" allowfullscreen></iframe>bold<span data-id="7">s</span>'
      + '<a href="/x" rel="nofollow noopener">l</a><a>no href</a>');

  // what is removed with its content keeps its text when it is taken out of the set
  const keepText = new SanitizeOptions();
  keepText.removedWithContent.delete('button');
  assert.equal(S('<button>Go</button>', keepText), 'Go');

  // the sets ignore case
  const upper = new SanitizeOptions({ allowedTags: ['P', 'A'], allowedAttributes: ['HREF'] });
  assert.equal(S('<p><b>x</b><a href="/y" title="t">y</a></p>', upper), '<p>x<a href="/y">y</a></p>');
});

test('forbidden tags are never written, even when allowed', () => {
  const options = new SanitizeOptions();
  for (const tag of ['script', 'style', 'svg', 'math', 'template', 'noscript', 'xmp', 'plaintext', 'base', 'meta', 'link']) {
    options.allowedTags.add(tag);
  }
  options.allowedAttributes.add('onclick');
  options.allowedAttributes.add('srcdoc');
  assert.equal(S('<script>alert(1)</script><style>p{}</style><svg><g></g></svg><p onclick=x srcdoc=y>x</p>', options), '<p>x</p>');
});

test('a tag gives the tag with its content, a document all of it', () => {
  const doc = parse('<html><body><div id=a onclick=x><p>one</p><script>x</script></div><p>two</p></body></html>');
  assert.equal(doc.findByName(Tag.Div)!.sanitize(), '<div id="a"><p>one</p></div>');
  assert.equal(doc.sanitize(), '<div id="a"><p>one</p></div><p>two</p>');
  assert.equal(sanitizeHtml(''), '');
});

test('the examples of the README', () => {
  assert.equal(sanitizeHtml('<p onclick="steal()">Hi <script>alert(1)</script></p>'), '<p>Hi </p>');
  assert.equal(sanitizeHtml('<p onclick="steal()">Hi <script>alert(1)</script><a href="javascript:x()">me</a></p>'), '<p>Hi <a>me</a></p>');
  assert.equal(sanitizeHtml('<b onclick="x()">bold</b>'), '<b>bold</b>');
  assert.equal(parse('<a href=/x>x</a>', 'https://example.com/post').sanitize({ linkRel: 'nofollow' }),
    '<a href="https://example.com/x" rel="nofollow">x</a>');
});

test('a page that starts with <?xml is sanitized as HTML', () => {
  assert.equal(sanitizeHtml(' <?xml version="1.0"?><p>a<div>b</div>'), ' <p>a</p><div>b</div>');
});

test('the sanitized fixture pages keep their text', () => {
  for (const [path, url] of fixtures) {
    const doc = parse(fixture(path), url);
    const sanitized = doc.sanitize();
    // what a browser shows of the page is still there; only the text of buttons and other forms controls is not
    const before = doc.findByName(Tag.Body)?.text() ?? '';
    const after = htmlToText(sanitized);
    assert.ok(after.length >= before.length * 0.8, path);
    check(sanitized, defaultSanitizeTags, defaultSanitizeAttributes, path);
    assert.equal(sanitizeHtml(sanitized), sanitizeHtml(sanitizeHtml(sanitized)), path);
  }
});

// ----- the differential check -----

interface P5Node {
  nodeName: string;
  tagName?: string;
  namespaceURI?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: P5Node[];
  content?: P5Node;
}

/** What a browser makes of sanitized has only allowed elements and attributes and safe URLs. */
function check(sanitized: string, tags: readonly string[], attributes: readonly string[], input: string): void {
  const allowedTags = new Set([...tags, 'html', 'head', 'body']);
  const allowedAttributes = new Set(attributes);
  const visit = (node: P5Node) => {
    if (node.tagName !== undefined) {
      assert.equal(node.namespaceURI, 'http://www.w3.org/1999/xhtml', `foreign element <${node.tagName}> from: ${input}`);
      assert.ok(allowedTags.has(node.tagName), `<${node.tagName}> from: ${input}\n=> ${sanitized}`);
      for (const a of node.attrs ?? []) {
        assert.ok(allowedAttributes.has(a.name), `${a.name} on <${node.tagName}> from: ${input}`);
        assert.ok(!a.name.toLowerCase().startsWith('on'), input);
        if (a.name === 'href' || a.name === 'src' || a.name === 'cite' || a.name === 'srcset') {
          const compact = [...a.value].filter((c) => c > ' ').join('').toLowerCase();
          assert.ok(!(compact.includes('javascript:') || compact.includes('vbscript:') || compact.startsWith('data:')),
            `${a.name}="${a.value}" from: ${input}`);
        }
        if (a.name === 'style') {
          const value = a.value.toLowerCase();
          assert.ok(!(value.includes('url') || value.includes('expression') || value.includes('\\')), `style="${a.value}" from: ${input}`);
        }
      }
    }
    for (const child of node.childNodes ?? []) visit(child);
    if (node.content !== undefined) visit(node.content);
  };
  visit(parseHtml5(sanitized) as unknown as P5Node);
}

const pieces = [
  '<p>', '</p>', '<div class="a">', '</div>', '<b>', '</b>', '<i>', '</i>', '<a href="/x">', '<a href="javascript:alert(1)">',
  '<a href="jav&#x09;ascript:1">', '<a href="  JAVASCRIPT:1">', '</a>', '<img src=x onerror=alert(1)>', '<img src="data:text/html,x">',
  '<script>alert(1)</script>', '<script>', '</script>', '<style>b{}</style>', '<svg><a href=javascript:1>s</a></svg>',
  '<math><mi>x</mi><style><img src=x onerror=1></style></math>', '<table>', '<tr>', '<td>', '</td>', '</table>',
  '<ul>', '<li>', '</ul>', '<!--', '-->', '<!-- c -->', '<![CDATA[', ']]>', '<noscript>', '</noscript>', '<template>',
  '</template>', '<textarea>', '</textarea>', '<title>', '</title>', '<xmp>', '</xmp>', '<iframe src=x>', '</iframe>',
  '<form>', '<input value="x">', '<select><option>o</select>', '<p title="', '">', "'", '"', '<', '>', '&',
  '&lt;', '&gt;', '&amp;', '&quot;', '&#60;', '&#x3c;', 'text', ' ', '\n', '<span style="color:red;background:url(x)">',
  '<span style="x:expression(1)">', '</span>', '<p onclick="x">', '<div/>', '<br/>', '<x-y>', '</x-y>', '<!doctype html>',
  '<base href=x>', '<meta charset=x>', '<plaintext>', '<object data=x>', '</object>', '<a href="&#106;avascript:1">',
  '<img srcset="a 1x, javascript:1 2x">', '<p/onclick=1>', '<img/src=x/onerror=1>', '<a href=x id=a id=b ID=c>',
  '<IMG SRC=x ONERROR=1>', '</', '<!', '<?xml x?>', '<h1>', '</h1>', '<blockquote>', '</blockquote>', '<code>', '</code>',
];

/** A small seeded random generator (mulberry32): the same markup on every run. */
function random(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

test('random markup: a browser sees only what is allowed, and a second pass changes nothing', () => {
  // FHP_FUZZ_CASES and FHP_FUZZ_SEED run a longer check locally: FHP_FUZZ_CASES=1000000 npm test
  const cases = Number(process.env.FHP_FUZZ_CASES) || 3000;
  const next = random(Number(process.env.FHP_FUZZ_SEED) || 20261122);
  for (let n = 0; n < cases; n++) {
    let input = '';
    const count = 1 + next(24);
    for (let k = 0; k < count; k++) input += pieces[next(pieces.length)];

    const once = S(input);
    check(once, defaultSanitizeTags, defaultSanitizeAttributes, input);
    assert.equal(S(once), once, 'not stable: ' + input);
  }
});

// ----- hostile markup: linear time (before 1.8.1 the .NET version looked through all the open elements at every
// block: 6 s for 100,000 nested divs) -----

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
  'unclosed fonts': () => '<font>a'.repeat(many),
};

for (const [name, make] of Object.entries(hostile)) {
  test(`hostile markup is sanitized in linear time: ${name}`, () => {
    const doc = parse('<html><body>' + make() + '</body></html>');
    const started = performance.now();
    const sanitized = doc.sanitize();
    const elapsed = performance.now() - started;
    // milliseconds when linear, well under the limit on a slow CI runner
    assert.ok(elapsed < 5000, `${name}: ${elapsed.toFixed(0)} ms`);
    assert.equal(sanitizeHtml(sanitized), sanitized, name);
  });
}
