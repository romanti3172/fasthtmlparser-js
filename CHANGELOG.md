# Changelog

Releases before this file are described in the GitHub releases and tags of the repository.

## 1.10.0 (2026-12-19)

The port catches up with z3l.FastHtmlParser and takes its version number: from 1.10.0 the .NET library and every
port are released together, with the same features and the same results on the same conformance data.

### Added

- `HtmlNode.attributes()`: every attribute of a tag in source order, as a browser reads them: names in lower case,
  values decoded, of duplicate names only the first. Each `TagAttribute` has `name`, `value`, `body()` (as written)
  and `hasValue`, and destructures as `[name, value]`. `attrs()` (raw names and values) stays as it was.
- Forms: `HtmlNode.form()`, `HtmlDocument.forms()`, `HtmlNode.forms()`; `HtmlForm` has `node`, `action`, `method`,
  `enctype`, `controls()` and `fields(submitter?)`: the `[name, value]` pairs a browser submits (ready for
  `URLSearchParams` and `FormData`), by the HTML form-submission rules (disabled controls and fieldsets, checkboxes and
  radio buttons, selects, textareas, `form="id"`, the submitter, image buttons, CR LF line breaks).
- HTML to Markdown: `HtmlDocument.markdown(options?)`, `HtmlNode.markdown(options?)` and `htmlToMarkdown(html, options?)`
  with `MarkdownOptions` (`links`, `images`): headings, lists, task lists, definition lists, links, images (also lazy
  ones from `data-src`), GitHub tables with `colspan` / `rowspan`, code spans and fenced code blocks with their
  language, quotes, emphasis; links absolute against the page URL. A port of `Markdown()` of the .NET version with the
  same output, char for char, on the 613 pages of the conformance data (`test/features.test.ts`), in one pass over
  the tags and in linear time on any markup (`test/markdown.test.ts`). Benchmark against turndown and
  node-html-markdown: `npm run bench:markdown` in `bench/`.
- HTML sanitizer: `HtmlDocument.sanitize(options?)`, `HtmlNode.sanitize(options?)` and `sanitizeHtml(html, options?)`
  with `SanitizeOptions` (`allowedTags`, `allowedAttributes`, `urlAttributes`, `allowedSchemes`,
  `allowedCssProperties`, `removedWithContent`, `allowDataAttributes`, `allowDataImages`, `absoluteUrls`, `linkRel`;
  the defaults as `defaultSanitizeTags` and the like): only the allowed tags, attributes, URL schemes and CSS
  properties are kept, written anew (lower-case tags, quoted attributes, escaped text, every element closed); event
  handlers, `srcdoc`, `script`, `style`, `template`, `svg`, `math` and the like never, whatever the options say.
  A port of `Sanitize()` of the .NET version with the same output, char for char, on the 613 pages of the conformance
  data with three option sets (`test/features.test.ts`); the .NET XSS cases, linear time on hostile markup and a
  random-markup check against parse5 (a test-only dependency) in `test/sanitize.test.ts`. No DOM, no dependency.
  Benchmark against sanitize-html and DOMPurify: `npm run bench:sanitize` in `bench/`.
- Structured data: `HtmlDocument.jsonLd()` and `readJsonLd(html, url?)` read the `<script type="application/ld+json">`
  blocks into `StructuredData` (`items`, `errors`, `find`, `findAll`, `findById`) of `StructuredItem`s (`types`
  without the schema.org prefix, `id`, `position`, `source`, `value`, `is`, `has`, `getString(s)`, `getDecimal`,
  `getNumber`, `getUrl(s)`, `getItem(s)` following `{"@id"}` references). Arrays and `"@graph"` are opened; broken
  blocks are read again with the usual mistakes put right (raw line breaks and bad escapes in strings, comments,
  trailing commas, CDATA, several objects in one block, a block escaped as HTML). Values are `JsonObject` /
  `JsonNumber` from a JSON reader of its own that accepts what .NET's `System.Text.Json` accepts and keeps the text of
  numbers, the order of properties and repeated properties (`toObject()` gives plain data). A port of `JsonLd()` of
  the .NET version with the same results on the 613 pages of the conformance data (`test/jsonld-conformance.test.ts`),
  checked further against the .NET library on 100,000 random pages; the .NET tests in `test/jsonld.test.ts`.
  Benchmark against cheerio / htmlparser2 / a regular expression with `JSON.parse`: `npm run bench:jsonld` in `bench/`.
- Article extraction: `HtmlDocument.article()` and `readArticle(html, url?)` find the main content of a page by the
  method of Mozilla's Readability and give a `ReadableArticle` (`title`, `byline`, `excerpt`, `siteName`,
  `publishedTime`, `image`, `language`, `content` as clean HTML from the sanitizer, `textContent`, `markdown`,
  `length`), or null for a page without text; `HtmlDocument.isProbablyReadable(minContentLength?, minScore?)` and
  `isProbablyReadable(html, ...)` are Readability's quick test. Metadata from JSON-LD (through `jsonLd()`, without
  following `{"@id"}` references, as .NET), Open Graph, Twitter and Dublin Core tags. The page is not changed: the
  parts left out are marked in the tag list, and hostile markup takes linear time. A port of `Article()` and
  `IsProbablyReadable()` of the .NET version with the same results, every field, on the 613 pages of the conformance
  data and the 130 test pages of Mozilla Readability (`test/readability.test.ts`; the pages are fetched in CI, or
  locally with `FHP_READABILITY_PAGES`), checked further against the .NET library on 43,000 random pages.
  Benchmark against @mozilla/readability on jsdom and on linkedom: `npm run bench:readability` in `bench/`; on the 130
  Mozilla test pages, parsing included, 2.27 ms and 535 KB on the median page against 60.3 ms / 24.0 MB (jsdom) and
  13.9 ms / 5.8 MB (linkedom), all pages in 381 ms against 11.76 s and 2.51 s.
- Conformance with the .NET version for these features (`test/features.test.ts`) on 613 pages. The conformance tool in
  `tools/conformance` is the new canonical copy from z3l.FastHtmlParser, and `testdata/features` holds the .NET data
  of all features (JSON-LD and Article too, for the next stages); it is not in the npm package.

### Changed

- `href()` and `src()` resolve links as `System.Uri` does where they did not before: `( ) ! ' * [ ]` and the escapes
  written in a path stay as they are when the path is escaped again (`/a b/c(d)` gave `c%28d%29`), and a link with
  control chars or with a `:` in its first segment and no valid scheme before it (`jav&#9;ascript:x`, `java script:x`,
  `x y:z`) is resolved as a relative link instead of being returned as written.
- Links are resolved as `System.Uri` does in a few more cases (in `href()`, `src()`, `markdown()`, `sanitize()` and
  `getUrl()`), found by the JSON-LD conformance data and a differential test against the .NET library: a `%` that
  starts no escape is written `%25` (`15%, 250 г` was left unresolved); a backslash in the path of an http(s) page is
  a slash (`A\B`, `\x`, `\/host/x`); a host after `//` is read as `System.Uri` reads it (IPv4 in the short, octal
  and hex forms written dotted, `//1` → `0.0.0.1`; IPv6 kept in brackets, also in the page URL, which lost them; a
  link with an invalid host, empty label or port over 65535 is not resolved, `//#x`, `//a,b/x`); the scheme of the
  page with no `//` after it is relative (`https:/p`, `https:?q`), any other link with a scheme stays as written, also
  one that is no valid URL (`https://a b/` was resolved as a path); a Windows path is a relative path in `href()`
  (`c:/x`) and a file URL in `getUrl()`, as are `\\server\share` and `file:` URLs, written as `System.Uri` writes
  them (`file:///C:/x`); a path that starts with `/\` keeps its slashes; U+FFFD stays escaped (`%EF%BF%BD`); `'`, `[`,
  `]` and control chars of a fragment are kept as they are.
- A relative link with an empty fragment keeps its `#`, as `System.Uri` writes it: `href="#"` on
  `https://example.com/a?b=1#c` gives `https://example.com/a?b=1#` (it gave the page URL with its own fragment).

### Fixed

- `htmlToText()` (and `text()` of a tag with markup in it) took quadratic time on long text with many tags: it read
  the last char of the text it was building, which makes JavaScript copy that string each time. 25,000 paragraphs
  took minutes; now milliseconds. The output is the same.
