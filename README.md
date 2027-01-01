# z3l-fasthtmlparser

[![CI](https://github.com/romanti3172/fasthtmlparser-js/actions/workflows/ci.yml/badge.svg)](https://github.com/romanti3172/fasthtmlparser-js/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/z3l-fasthtmlparser)](https://www.npmjs.com/package/z3l-fasthtmlparser)

JavaScript / TypeScript port of [z3l.FastHtmlParser](https://github.com/romanti3172/z3l.FastHtmlParser): a fast
HTML / XML parser for scraping, with **XPath 1.0** and **CSS selectors**. It is built for extracting data, not for
building a DOM: a page becomes a flat list of tags that hold only positions in the source. Text, attributes and
entities are read when you ask for them, and the values are substrings of the page.

**[fasthtmlparser.com](https://fasthtmlparser.com)** · [Documentation](https://fasthtmlparser.com/docs) · [Benchmarks](#benchmarks) · [License](#license)

## Features

- **CSS selectors and XPath 1.0**: `doc.css(...)`, `doc.xpath(...)`, compiled and cached.
- **Text as a reader sees it**, attributes decoded, links made absolute.
- **Forms** as a browser submits them: `form.fields(null)`.
- **HTML to Markdown** with tables, lists and code blocks: `doc.markdown()`.
- **Article extraction** by the method of Mozilla's Readability: `doc.article()`.
- **HTML sanitizer** for untrusted markup: `doc.sanitize()`.
- **JSON-LD**: the schema.org products, prices and articles of a page: `doc.jsonLd()`.
- **The same results** as the .NET original and the ports to [other languages](https://fasthtmlparser.com/#languages), checked on the same test pages.

## Install

```
npm install z3l-fasthtmlparser
```

No dependencies. ES modules and CommonJS, TypeScript types included. Node 18 or later, and any modern browser or
runtime (Deno, Bun).

## Quick start

```js
import { parse } from 'z3l-fasthtmlparser';

const html = '<article class="book"><h3><a href="b/1">A Light in the Attic</a></h3><p class="price">£51.77</p></article>';
const doc = parse(html, 'https://example.com/');

for (const book of doc.css('article.book')) {
  const link = book.cssFirst('h3 a');
  console.log(link?.text(), link?.href(), book.cssFirst('p.price')?.text());
}
console.log(doc.markdown());
```

## Documentation

- [Documentation](https://fasthtmlparser.com/docs) and [guides](https://fasthtmlparser.com/guides): HTML to Markdown, article
  extraction, JSON-LD.
- Try it without installing: [the tag tree, CSS and XPath of any page](https://fasthtmlparser.com/#try), [a page as Markdown for RAG](https://fasthtmlparser.com/html-to-markdown-for-rag).
- Below: [the API in one page](#the-api-in-one-page), [forms](#forms), [markdown](#markdown), [sanitizing HTML](#sanitizing-html), [structured data (JSON-LD)](#structured-data-json-ld), [article extraction (Readability)](#article-extraction-readability),
  [benchmarks](#benchmarks).

## The API in one page

```ts
import { parse, by, Tag, Attr } from 'z3l-fasthtmlparser';

const doc = parse(page, 'https://example.com/catalog/'); // or parse(page); bytes are read as UTF-8

// CSS selectors, as querySelectorAll / querySelector / matches
for (const pod of doc.css('article.product_pod')) {
  const title = pod.cssFirst('h3 a')?.attr('title');
  const price = pod.cssFirst('p.price_color')?.text();
}
doc.cssFirst('ul#menu > li:last-child a')?.attr('href');
doc.css('tr:has(> td.price)');
card.css('> span'); // the children of card

// XPath 1.0
doc.xpath("//div[@class='card']//span[@class='price']");
doc.xpathValues("//a[contains(@href, '/product/')]/@href");
doc.xpathValue("//dt[.='Price']/following-sibling::dd[1]");
doc.xpathValue('count(//table//tr)'); // "12"

// compile once, reuse on any number of pages
import { XPathQuery, CssQuery } from 'z3l-fasthtmlparser';
const titles = XPathQuery.compile('//article//h3/a/@title');
titles.values(doc);

// search by name, class, id, attribute, text
for (const pod of doc.findAll(by(Tag.Article).class('product_pod'))) {
  pod.find(by(Tag.P).class('price_color'))?.text();
}

// one-call shortcuts (findByName*, findAllByName*, isName*, parentByName, nextSiblingByName, attribute*, ...)
const pod = doc.findByNameClass(Tag.Article, 'product_pod');
pod?.findByNameItemprop(Tag.Span, 'price')?.text();
doc.findByNameText(Tag.Dt, 'Price')?.nextSiblingByName(Tag.Dd)?.text();
doc.findByNameClass('my-widget', 'x'); // any name works as a string

// reading a tag
tag.text();           // visible text, entities decoded
tag.textLineBreaks(); // <br> and block elements → new line, <p> and headings → paragraph
tag.attr(Attr.DataSrc); // decoded value; attrRaw(): as written
for (const [name, value] of tag.attributes()) {} // all attributes: lower-case names, decoded values
tag.href();           // absolute URL, resolved against the page URL; src() for src
tag.hrefMailTo();     // the address of a mailto: link; hrefTelephone() for tel:
tag.source();         // the opening tag without '<' and '>'
tag.name; tag.depth; tag.index; tag.start; tag.end;

// navigation
tag.parent(); tag.children(); tag.nextSibling(); tag.previousSibling(); tag.next(); tag.previous();
tag.parentMatching(by(Tag.Table));
tag.textAfterUntil(by(Tag.Br)); // the source between the tag and the next <br>
```

Queries: `by(Tag.Div)`, `by('custom-tag')` or `any()`, then `.class`, `.id`, `.attr`, `.text`, `.idStartsWith`,
`.textStartsWith`, `.body`, `.bodyStartsWith`, `.source`. Queries are immutable. `Tag` and `Attr` cover about 250 tag
and 230 attribute names (HTML, SVG, MathML, RSS, Atom, sitemap); any other name works as a string.

A missing tag is `null` (chain with `?.`), a missing value is `""`. The string methods (`css`, `xpath`, ...) compile
and cache the query and throw `CssSelectorError` / `XPathError` (both `SyntaxError`s) on an invalid one;
`xpath()` on an expression that gives a number or string throws a `TypeError` (use `xpathValue`).

CSS: type, `*`, `#id`, `.class`, attribute selectors with all operators and the `i` / `s` flags, the four combinators,
selector lists, `:first-child`, `:last-child`, `:only-child`, `:*-of-type`, `:nth-child(An+B [of S])` and its
relatives, `:not()`, `:is()`, `:where()`, `:has()`, `:empty`, `:root`, `:scope`, `:link`, `:checked`, `:disabled`,
`:enabled`, `:required`, `:optional`, `:contains("text")`. XPath: all axes except namespace, predicates, `|`, the
operators and all XPath 1.0 functions, plus `ends-with()`, `lower-case()`, `upper-case()`. HTML rules apply: names are
case-insensitive, the string-value of an element is its visible text, attribute values and text are decoded.

Parsing follows what a browser makes of the page where it matters for scraping: HTML5 optional end tags (`<li>`, `<p>`,
`<td>`, `<tr>`, `<option>` without end tags give the same elements as a browser), raw text in `<script>`, `<style>`,
`<textarea>`, `<title>`, comments as HTML5 reads them, void elements, nesting flattened past 512 levels, all 2125
named entities, CR LF read as LF. XML documents (RSS, Atom, sitemaps) are parsed by XML rules. Not done: full HTML5
tree construction (no implied `<tbody>` or `<html>`), and documents are read-only.

## Forms

`form()` gives the form of a tag (the `<form>` itself or the form a control belongs to), `forms()` all forms of the
page (or of a tag). `fields()` returns what a browser sends when the form is submitted, as `[name, value]` pairs.

```ts
const form = doc.findById('form1')!.form()!;

form.action;   // absolute URL
form.method;   // "get" / "post" / "dialog"
form.enctype;  // "application/x-www-form-urlencoded" / "multipart/form-data" / "text/plain"
form.fields(); // [["__VIEWSTATE", "..."], ["__EVENTVALIDATION", "..."], ["txtSearch", "phone"]]
form.controls(); // the input, select, textarea and button tags of the form

// an ASP.NET postback: send the clicked button too
const button = doc.find(by(Tag.Input).attr('name', 'btnSearch'));
await fetch(form.action, { method: 'POST', body: new URLSearchParams(form.fields(button)) });

const data = new FormData(); // or multipart
for (const [name, value] of form.fields()) data.append(name, value);
```

As in a browser: controls without a name and disabled ones (also inside `<fieldset disabled>`) are left out, a checkbox
or radio button is sent only when checked (with its value or `on`), a `select` sends its selected option or the first
enabled one, an option without `value` sends its text, a `textarea` its text, line breaks are sent as CR LF, controls
outside the form with `form="id"` belong to it, and submit buttons are sent only as the submitter (an image button as
`name.x=0` and `name.y=0`). File inputs are left out.

`attributes()` gives every attribute of a tag in source order as a browser reads them: names in lower case, values
decoded, and of attributes with the same name only the first one. Each `TagAttribute` has `name`, `value`, `body()`
(the value as written) and `hasValue` (false for `<input disabled>`). `attrs()` gives the names and values as written.

## Markdown

`markdown()` gives a page, or any part of it, as Markdown: for a language model, a search index, a note to keep.
The output is the same as `Markdown()` of the .NET version, char for char.

```ts
import { parse, htmlToMarkdown, Tag, by } from 'z3l-fasthtmlparser';

const doc = parse(html, 'https://example.com/blog/post');

doc.markdown();                                  // the whole page
doc.find(by(Tag.Article))?.markdown();           // one part of it
doc.cssFirst('table.specs')?.markdown();         // "| Name | Value |\n| --- | --- |\n| ..."

// only the text and its structure: less to read for a language model
doc.find(by(Tag.Main))?.markdown({ links: false, images: false });

htmlToMarkdown('<h2>Title</h2><p>Some <b>bold</b> text</p>'); // "## Title\n\nSome **bold** text"
```

`MarkdownOptions`: `links` (default `true`; `false` keeps only the text of links) and `images` (default `true`;
`false` leaves images out). `markdown()` of a tag is the tag itself with its content (a heading gives `## Title`, a
link `[text](address)`), `""` when nothing in it is shown; `htmlToMarkdown("")` is `""`.

- Headings, paragraphs, line breaks, emphasis, strikethrough, quotes, rules, nested lists (numbered from their `start`,
  task lists with checkboxes), definition lists, code spans, code blocks with their language (`class="language-…"`),
  links and images with their titles.
- A table of data becomes a GitHub table: `colspan` and `rowspan` keep the columns in place, and a table without
  a heading row gets an empty one. A table that only lays out a page (a table inside it, a single column,
  `role="presentation"`) is written as the blocks in its cells.
- Only what a browser shows: `head`, `script`, `style`, `noscript`, `template`, comments, `svg` and form controls
  are left out.
- Links and images are absolute when the document has a page URL, the same addresses as `href()` and `src()` give.
  An image that a script loads on scroll is taken from `data-src`; a link without an address or with a script
  is written as its text.
- Text gets a backslash only where Markdown would read it as its own: `snake_case`, `2 * 3`, `[1]` and `AT&T` stay as
  they are; `*text*`, or a line that starts with `#`, `-` or `1.`, is escaped.
- The Markdown renders as the page reads. Emphasis that Markdown would not take for emphasis (`**Note:**text`,
  `文**「字」**文`) gets an empty comment next to it, two lists in a row get different markers, a link around
  several blocks becomes a link in each of them.
- One pass over the parsed tags, no object per tag, linear time on any markup (deep nesting, huge `colspan` and
  `rowspan`, thousands of unclosed tags). Lines end with LF; the result has no line break at its start or end.

Benchmark: `cd bench && npm install && npm run bench:markdown` (Node 26, AMD Ryzen 7 3800X, Windows). The time is the
median per call, parsing included; the memory is what one call allocates. turndown 7.2.5 runs with its GitHub tables
plugin, on its own DOM (domino) and on a page parsed by linkedom or jsdom, as it is used in Node.

| Page: HTML → Markdown | fasthtmlparser | turndown | turndown + linkedom | turndown + jsdom | node-html-markdown |
|---|---:|---:|---:|---:|---:|
| quotes, 11 KB | **235 μs, 80 KB** | 2.81 ms, 1.2 MB | 3.14 ms, 1.3 MB | 14.91 ms, 5.7 MB | 926 μs, 2.2 MB |
| laptops, 38 KB | **555 μs, 143 KB** | 7.45 ms, 3.5 MB | 7.93 ms, 3.4 MB | 35.45 ms, 16.8 MB | 2.23 ms, 5.4 MB |
| tables, 15 KB | **307 μs, 105 KB** | 6.01 ms, 2.5 MB | fails ¹ | 29.06 ms, 14.2 MB | 1.57 ms, 3.0 MB |
| books, 51 KB | **919 μs, 181 KB** | 10.66 ms, 5.6 MB | 8.99 ms, 3.8 MB | 38.74 ms, 17.3 MB | 3.54 ms, 7.6 MB |
| books x10, 510 KB | **9.48 ms, 1.6 MB** | 97.90 ms, 55.0 MB | ² | 321.54 ms, 142.1 MB | 114.33 ms, 78.4 MB |

¹ The tables plugin reads `table.rows`, which linkedom does not have. ² linkedom keeps only the first of the ten
`<html>` elements of the page, a tenth of the text. The full output is in `bench-results.txt`.

## Sanitizing HTML

`sanitize()` makes untrusted HTML (comments, posts, e-mails, scraped pages) safe to put in a page. The output is the
same as `Sanitize()` of the .NET version, char for char. No DOM is needed: it works the same in Node and in browsers.

```ts
import { parse, sanitizeHtml, SanitizeOptions } from 'z3l-fasthtmlparser';

sanitizeHtml('<p onclick="steal()">Hi <script>alert(1)</script></p>');   // "<p>Hi </p>"

const options = new SanitizeOptions({ linkRel: 'nofollow noopener' });  // every link gets this rel
options.allowedAttributes.delete('style');
options.allowedTags.add('iframe');                                      // video embeds
const doc = parse(html, 'https://example.com/post/1');
doc.sanitize(options);                     // relative links made absolute
doc.cssFirst('article')?.sanitize();       // one part of the page: the tag itself is kept when it is allowed
doc.sanitize({ absoluteUrls: false, allowDataImages: true });   // a plain object works too
```

`SanitizeOptions` (every set starts with the defaults, `defaultSanitizeTags` and the like, and can be changed in place;
names are compared ignoring case):

| Option | Default |
|---|---|
| `allowedTags` | the tags of text, lists, tables, links, images and the page sections (`p`, `b`, `a`, `img`, `table`, `article`, ...); no forms, frames or media |
| `allowedAttributes` | `href`, `src`, `alt`, `title`, `class`, `id`, `style`, the table and list attributes, the old presentation attributes (`align`, `width`, `color`, ...) |
| `urlAttributes` | `href`, `src`, `srcset` (checked URL by URL), `cite`, `action`, `poster`, ...: a value whose scheme is not allowed is left out with its attribute |
| `allowedSchemes` | `http`, `https`, `mailto`, `tel`; a relative URL has none and is kept |
| `allowedCssProperties` | colors, fonts, text alignment, margins, padding, borders, sizes |
| `removedWithContent` | `script`, `style`, form controls, frames, `object`, media, `title`, `svg`, `math`, ... (left out with their content; out of the set, their text stays) |
| `allowDataAttributes` | `false`: `data-*` attributes are left out |
| `allowDataImages` | `false`: `data:image/...` in `src` of `img` (png, gif, jpeg, webp, avif, bmp, ico; never svg) is left out |
| `absoluteUrls` | `true`: relative URLs are made absolute when the document has a page URL |
| `linkRel` | `null`: when set, every kept link (`a` with `href`) gets this `rel` in place of its own |

- Only the allowed tags, attributes, URL schemes and CSS properties with plain values are kept. A tag that is not
  allowed is left out and its text stays; `script`, `style`, form controls, frames and media go with their content.
- Never kept, whatever the options say: event handlers (`on*`), `srcdoc`, `script`, `style`, `template`, `noscript`,
  `svg`, `math` and the other tags whose content a browser does not read as HTML. Hidden schemes (`JaVaScRiPt:`,
  `jav&#x09;ascript:`, entities, control chars) are found; CSS with `url(`, `expression` or escapes is dropped.
- The result is written anew: lower-case tags, attributes in double quotes, every text and value escaped, every
  element closed and the end tags a browser would imply written where it would imply them. On random broken markup
  parse5 (a parser that follows the HTML standard, as browsers do) finds only allowed elements and attributes in the
  result, and sanitizing it again changes nothing (`test/sanitize.test.ts`).
- One pass over the parsed tags, linear time on any markup (100,000 nested or unclosed tags).

Benchmark: `cd bench && npm install && npm run bench:sanitize` (Node 26, AMD Ryzen 7 3800X, Windows). The time is the
median per call, parsing included; the memory is what one call allocates. Each library runs with its default options
(sanitize-html 2.19 keeps fewer tags by default, DOMPurify 3.5 more); DOMPurify runs on jsdom, as it is used in Node.

| Page: sanitize | fasthtmlparser | sanitize-html | DOMPurify + jsdom |
|---|---:|---:|---:|
| a comment, 1 KB | **21 μs, 24 KB** | 105 μs (5x), 55 KB | 913 μs (43x), 343 KB |
| quotes, 11 KB | **239 μs, 136 KB** | 733 μs (3x), 392 KB | 4.19 ms (18x), 2.0 MB |
| laptops, 38 KB | **565 μs, 286 KB** | 2.13 ms (4x), 879 KB | 15.02 ms (27x), 5.4 MB |
| books, 51 KB | **812 μs, 457 KB** | 2.16 ms (3x), 1017 KB | 15.34 ms (19x), 5.9 MB |
| books x10, 510 KB | **9.02 ms, 4.4 MB** | 20.94 ms (2x), 9.8 MB | 168.86 ms (19x), 56.4 MB |

The full output is in `bench-results.txt`.

## Structured data (JSON-LD)

`jsonLd()` reads the `<script type="application/ld+json">` blocks of a page: the products, offers, breadcrumbs,
articles and organizations it describes for search engines. The results are the same as `JsonLd()` of the .NET
version.

```ts
import { parse, readJsonLd } from 'z3l-fasthtmlparser';

const data = parse(html, 'https://shop.example.com/p/1').jsonLd();   // or readJsonLd(html, url)

const product = data.find('Product');        // at the top, in "@graph" or inside another item
if (product) {
  const offer = product.getItem('offers');
  console.log(product.getString('name'), offer?.getDecimal('price'), offer?.getString('priceCurrency'));
  console.log(product.getUrl('image'));      // absolute with the page URL, from a string or an ImageObject
}
for (const crumb of data.find('BreadcrumbList')?.getItems('itemListElement') ?? []) {
  console.log(crumb.getString('name') ?? crumb.getItem('item')?.getString('name'));
}
```

- `StructuredData`: `items` are the items at the top of the blocks (arrays and `"@graph"` opened, an object with only
  `"@context"` is none), `errors` the blocks that could not be read (`position`, `message`); `find(type)` /
  `findAll(type)` find a type at any depth, compared without the schema.org prefix and the case (`"product"` finds
  `"https://schema.org/Product"`, not `"ProductGroup"`); `findById(id)` finds an item by its `"@id"`.
- `StructuredItem`: `types` (without the schema.org prefix), `id`, `position` (UTF-16 index of `<script`), `source`
  (`StructuredDataSource.JsonLd`), `value`, `is(type)`, `has(property)` and the getters, which take the different ways
  sites write one thing:
  - `getString` / `getStrings`: a string trimmed with `&amp;` and the like decoded, a number as written, true or false,
    the first value of an array, the `"@value"` of a value object;
  - `getDecimal`: the exact number as a string, as .NET's `decimal` writes it (`1990`, `"1990"`, `"1 990,50"` and
    `"1,990.50"` all work; `"1.50"` keeps its zero); `getNumber` gives it as a JavaScript number;
  - `getUrl` / `getUrls`: a string, or the `url`, `contentUrl` or `@id` of an item (an `ImageObject`), absolute against
    the page URL;
  - `getItem` / `getItems`: the items of an object or an array; a reference (`{"@id":"#org"}`) gives the item with
    that id on the page.
- `value` is a `JsonObject`, read by a JSON reader that keeps what `JSON.parse` loses: the text of numbers
  (`JsonNumber`: `text` is exact, `valueOf()` the JavaScript number), the order of the properties (also of names like
  `"1"`) and a property written twice (`names`, `values`; `get(name)` gives the last one, as .NET does).
  `value.toObject()` gives plain JavaScript data, `JSON.stringify(value)` works, `value.toString()` writes it back with
  the numbers as written.
- A block that is not JSON is read again with the usual mistakes put right: raw line breaks and tabs in strings, `\'`
  and other bad escapes, trailing commas and semicolons, comments, `<!-- -->` and CDATA, several objects in one block
  (`{...}{...}`, `{...},{...}`), a block escaped as HTML (`{&quot;@type&quot;:...}`). What still fails is in `errors`;
  nothing is thrown. The JSON reader accepts and rejects what .NET's `System.Text.Json` does with the same options.
- The items have the form of JSON-LD whatever the source: microdata and Open Graph will come as calls of their own.

Benchmark: `cd bench && npm install && npm run bench:jsonld <dir>` (Node 26, AMD Ryzen 7 3800X, Windows), on the
pages the .NET benchmarks use (third-party pages, saved locally, not in the repository; without them the books page
with a product block stands in). The others find the blocks and read them with `JSON.parse`, with no repairs and no
items: they do less than `jsonLd()`. The time is the median per call, parsing included; the memory is what one call
allocates.

| JSON-LD of a page | fasthtmlparser | cheerio + JSON.parse | htmlparser2 + JSON.parse |
|---|---:|---:|---:|
| BBC News, 375 KB | **1.96 ms, 366 KB** | 24.93 ms (13x), 13.7 MB | 6.72 ms (3x), 1.1 MB |
| Nike product page, 797 KB | **5.09 ms, 618 KB** | 48.45 ms (10x), 28.6 MB | 10.18 ms (2x), 1.7 MB |
| New York Times, 923 KB | **4.71 ms, 260 KB** | 45.18 ms (10x), 31.0 MB | 7.69 ms (2x), 911 KB |
| Wikipedia, 1016 KB | **6.33 ms, 2.0 MB** | 90.57 ms (14x), 48.6 MB | 33.12 ms (5x), 6.9 MB |
| The Guardian, 1134 KB | **5.97 ms, 275 KB** | 58.96 ms (10x), 37.6 MB | 10.91 ms (2x), 1.1 MB |
| books + a product block, 10 KB | **65 μs, 27 KB** | 917 μs (14x), 583 KB | 328 μs (5x), 96 KB |

Most of the time is the parsing of the page. A regular expression over the source with `JSON.parse` (in the
benchmark too) is about ten times faster still, as it parses no HTML: it also takes a block that is inside a comment,
and it fails on the broken blocks `jsonLd()` reads. The full output, with four more pages, is in
`bench-results.txt`.

## Article extraction (Readability)

`article()` finds the main content of a page by the method of Mozilla's Readability (the reader view of Firefox): the
article without the menus, sidebars, comments, ads and footers around it, with its title, author, date and image. The
results are the same as `Article()` of the .NET version, field for field.

```ts
import { parse, readArticle, isProbablyReadable } from 'z3l-fasthtmlparser';

const doc = parse(html, 'https://example.com/news/2026/11/foxes');

if (doc.isProbablyReadable()) {              // the quick test passes over lists and search pages
  const article = doc.article();             // or readArticle(html, url); null when the page has no text
  if (article !== null) {
    console.log(`${article.title} by ${article.byline}, ${article.publishedTime}`);
    const markdown = article.markdown;       // for a language model
    const clean = article.content;           // clean HTML, safe to show
  }
}
```

- `ReadableArticle`: `title`, `byline`, `excerpt`, `siteName`, `publishedTime`, `image` from JSON-LD, Open Graph,
  Twitter and Dublin Core metadata, or from the page itself (`<title>` without the site name, a byline, the first
  paragraph); `language` from `<html lang>`. A field the page does not give is `null`.
- `content` is the article as clean HTML, written by `sanitize()`: paragraphs, headings, lists, tables of data, links,
  images (lazy ones from `data-src`) and code, absolute with the page URL. `textContent` (lines joined with `"\n"`),
  `length` (of `textContent`, in UTF-16 code units) and `markdown` are made from it.
- `isProbablyReadable(minContentLength = 140, minScore = 20)` is Readability's `isProbablyReaderable`: enough shown
  paragraphs of text outside the parts that look like sidebars. It reads no more than it needs, much faster than
  `article()`. `isProbablyReadable(html, ...)` takes a string.
- The page is not changed: what Readability removes is marked in the tag list, the text of every element is counted in
  one pass, and hostile markup (100,000 nested or unclosed elements) takes linear time. No DOM, no dependency; it runs
  in Node 18+ and in browsers.
- On the 130 test pages of Mozilla Readability the text of the article matches Readability's expected output at 0.99
  (mean F1 by words), and 498 of 502 metadata fields are the same, as in .NET.

Benchmark: `cd bench && npm install && npm run bench:readability <readability>/test/test-pages` (Node 26, AMD Ryzen 7
3800X, Windows), on the 130 test pages of Mozilla Readability (24.5 MB), against
[@mozilla/readability](https://github.com/mozilla/readability) 0.6.0 on jsdom, as its README shows, and on linkedom, a
faster DOM. Readability changes the DOM it is given, so every call parses the page; the parsing is in the time of all
three. The time is the median per call, the memory what one call allocates; F1 compares the words of the article with
Readability's own expected output.

| Article of a page: HTML → title, metadata, content | fasthtmlparser | Readability + jsdom | Readability + linkedom |
|---|---:|---:|---:|
| all 130 pages, one after another | **381 ms** | 11.76 s (31x) | 2.51 s (6.6x) |
| median page | **2.27 ms**, 535 KB | 60.3 ms (27x), 24.0 MB | 13.9 ms (6.1x), 5.8 MB |
| the largest page (yahoo-2, 1.6 MB) | **7.95 ms**, 1.2 MB | 312 ms (39x), 116 MB | 56.6 ms (7.1x), 22.7 MB |
| memory allocated, all pages | **98 MB** | 4.6 GB (47x) | 1.0 GB (11x) |
| `isProbablyReadable`, all pages | **122 ms** | 6.35 s (52x) | 895 ms (7.3x) |
| words of the article vs Readability's expected output (mean F1) | 0.990 | 0.996 | 0.989 |

Readability on jsdom gives Readability's own expected output most closely (the expected files were made with it);
`article()` gives what the .NET version gives, and on linkedom Readability is a little further off. The full output,
with the largest pages, is in `bench-results.txt`.

## Same results as the .NET version

The conformance tests compare the port with z3l.FastHtmlParser 1.4.1 (.NET) on 121 pages: the test fixtures, the
broken-markup snippets of the .NET cross-check tests, extra edge cases (entities, raw text, comments, XML, custom
elements, 600-deep nesting, Unicode whitespace, links of every kind, line breaks), and every fixture with
`</li> </p> </td> </tr>` left out, plus three copies of each with random end tags dropped, names upper-cased and the
page cut off, and copies saved with CR LF and with a lone CR.

- `test/conformance.test.ts`, every tag (over 15,000): names, parents, depths, positions, visible text, text with line
  breaks, 10 attribute values, the opening tag source, next / previous tag and sibling, children, the resolved href
  and src, mailto: and tel: values, and the text after the tag must be identical.
- The same file, 569 queries: every string of the .NET XPath and CSS tests plus extra ones for the axes, functions and
  selectors. Whether each one compiles must be the same (119 are invalid); the 228 XPath and 222 CSS queries that
  compile are run on every page, on the document and from three tags of the page, and every CSS selector is also
  matched against every tag. Selected tags and values must be identical.

- `test/features.test.ts`, `attributes()` and forms on 613 pages (the 121 above and 492 made from the .NET feature
  tests): the attributes of every tag (13,310 tags with attributes), the action, method, enctype, controls and fields of
  204 forms, with every control as the submitter, and the form of every tag (873 tags) must be identical.
- The same file, `markdown()` on the same 613 pages: the whole page with the page URL, without links and images,
  without images, the page without a URL (`htmlToMarkdown`), and the first six blocks of each page (`article`, `main`,
  `table`, lists, quotes, `pre`, `dl`, `form`, `p`; 647 of them), with and without links, must be byte-identical.
  `test/markdown.test.ts` has the cases of the .NET Markdown tests and checks the saved Markdown of the fixture pages.
- The same file, `sanitize()` on the same 613 pages: the whole page with the default options and with the two option
  sets of the conformance tool (between them every switch of `SanitizeOptions`), the page without a URL
  (`sanitizeHtml`), and the same 647 blocks must be byte-identical. `test/sanitize.test.ts` has the cases of the .NET
  sanitizer tests (XSS vectors), the hostile markup of its hardening tests and the random-markup check.
- `test/jsonld-conformance.test.ts`, `jsonLd()` on the same 613 pages: the types, id, position and value of every item
  (the value compared as JSON with the numbers as written), every getter of every property, the positions of the
  blocks that could not be read, `findAll` of every type and `findById` of every id on the page must be identical.
  `test/jsonld.test.ts` has the cases of the .NET JSON-LD tests (the blocks of real shops, the repairs, hostile blocks)
  and the JSON reader checked against `System.Text.Json`.
- `test/readability.test.ts`, `isProbablyReadable()` and `article()` on the same 613 pages (345 articles) and on the
  130 test pages of Mozilla Readability (with `FHP_READABILITY_PAGES` set to the `test/test-pages` folder of a clone of
  [mozilla/readability](https://github.com/mozilla/readability); CI fetches them): every field of the article (title,
  byline, excerpt, site name, time, image, language, content, text, length) must be identical. It also has the cases
  of the .NET Article tests and the hostile markup of its hardening tests. Checked further against the .NET library
  on 43,000 random pages.

All pass, with one documented exception: on the page nested 600 levels deep, where the .NET result depends on the
order of an unstable sort.

Positions (`start`, `end`) are UTF-16 indexes into the source, as everywhere in JavaScript and in .NET. Intended
differences: `textLineBreaks()` joins lines with `"\n"` on every OS (.NET uses `Environment.NewLine`), and a missing
value is `""` where .NET returns null. Links resolved against the page are written as .NET's `System.Uri` writes them
(host in lower case, no default port, readable escapes); absolute links are returned as written.

The expected output in `testdata/conformance` and `testdata/features` is produced by `tools/conformance`, a small .NET
program that references the z3l.FastHtmlParser package or a checkout (see its README); it is shared with the other ports.

## Benchmarks

`cd bench && npm install && npm run bench` (Node 26, AMD Ryzen 7 3800X, Windows; median time per call). cheerio
parses with parse5, the others with their own parsers. Before timing, the benchmark checks that every library extracts
exactly the same records.

Parse a page:

| Page | fasthtmlparser | htmlparser2 | node-html-parser | parse5 | cheerio | linkedom |
|---|---:|---:|---:|---:|---:|---:|
| quotes, 11 KB | **69 μs** | 257 μs | 297 μs | 439 μs | 637 μs | 1.26 ms |
| laptops, 38 KB | **197 μs** | 902 μs | 835 μs | 1.50 ms | 1.71 ms | 3.44 ms |
| books, 51 KB | **205 μs** | 865 μs | 922 μs | 1.89 ms | 1.87 ms | 2.73 ms |
| books x10, 510 KB | **2.68 ms** | 10.55 ms | 10.05 ms | 20.74 ms | 27.26 ms | 46.10 ms |
| books without `</li>` `</p>` | **237 μs** | 974 μs | 863 μs | 1.94 ms | 2.86 ms | 2.67 ms |

Scrape a page: parse and extract the records. Books: 20 × title, price, rating; quotes: 10 × text, author, tags.

| Task | fasthtmlparser `find` | CSS | XPath | cheerio | node-html-parser | linkedom | jsdom XPath |
|---|---:|---:|---:|---:|---:|---:|---:|
| books | **275 μs** | 282 μs | 307 μs | 2.81 ms | 1.33 ms | 3.41 ms | 42.67 ms |
| quotes | 110 μs | **100 μs** | | 1.11 ms | 532 μs | 1.48 ms | |

The full output is in `bench-results.txt`.

## Development

```
npm install
npm test            # runs the TypeScript sources directly (Node 22.18+ / 24)
npm run typecheck
npm run build       # dist/esm and dist/cjs
npm run gen         # the tag, attribute and entity tables from the C# sources, and the shortcuts
```

Releases: bump `version` in `package.json`, commit, and push a tag `v<version>`. The `Publish` workflow checks
everything again and publishes to npm with trusted publishing (no stored token) and a provenance statement.

- `src/parse.ts`: the scanner and the HTML5 optional-end-tag rules (port of `ParsingCore.cs`)
- `src/attr.ts`, `decode.ts`, `text.ts`, `textlines.ts`: attributes, character references, visible text, text with line breaks
- `src/document.ts`: `HtmlDocument`, `HtmlNode`, `Query`, search, navigation and the generated shortcuts; `links.ts`: href / src
- `src/forms.ts`: `attributes()` and forms; `src/markdown.ts`: HTML to Markdown (port of `Core/Markdown`);
  `src/sanitize.ts`: the sanitizer (port of `Core/Sanitizer` and `SanitizeOptions`); `src/json.ts`, `jsonld.ts`:
  JSON-LD (port of `Core/JsonLd`); `src/readability.ts`: `article()` (port of `Core/Readability`)
- `src/css.ts`: CSS selectors; `src/xpath.ts`: XPath 1.0
- `src/names.ts`, `attributes.ts`, `entities.ts`: generated by `tools/gen.mjs` from the C# sources
- `bench/`: benchmarks in their own package, so the library has no dependencies

## Other languages

The same parser is available for:

| Language | Package | Source |
|---|---|---|
| C# (.NET 9 and 10) | [z3l.FastHtmlParser](https://www.nuget.org/packages/z3l.FastHtmlParser) on NuGet | [romanti3172/z3l.FastHtmlParser](https://github.com/romanti3172/z3l.FastHtmlParser) |
| Go | `github.com/romanti3172/fasthtmlparser` | [romanti3172/fasthtmlparser](https://github.com/romanti3172/fasthtmlparser) |
| Rust | [fasthtmlparser](https://crates.io/crates/fasthtmlparser) on crates.io | [romanti3172/fasthtmlparser-rs](https://github.com/romanti3172/fasthtmlparser-rs) |
| JavaScript / TypeScript | [z3l-fasthtmlparser](https://www.npmjs.com/package/z3l-fasthtmlparser) on npm | [romanti3172/fasthtmlparser-js](https://github.com/romanti3172/fasthtmlparser-js) |
| Python | [fasthtmlparser](https://pypi.org/project/fasthtmlparser/) on PyPI | [romanti3172/fasthtmlparser-py](https://github.com/romanti3172/fasthtmlparser-py) |

## License

**Source-available.** Free for individuals and for companies with fewer than 100 people and under about USD 1 million
annual revenue, commercial use included. Larger organizations pay once: USD 1,000 for every z3l library, all versions
([commercial license](https://github.com/romanti3172/z3l.FastHtmlParser/blob/main/COMMERCIAL-LICENSE.md),
[pricing](https://fasthtmlparser.com/#pricing)).

The free part is the [PolyForm Small Business License 1.0.0](https://polyformproject.org/licenses/small-business/1.0.0)
(SPDX `PolyForm-Small-Business-1.0.0`) with additional permissions: see [LICENSE.md](LICENSE.md). It is not an
OSI open-source license.
