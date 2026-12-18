# Changelog

Releases before this file are described in the GitHub releases and tags of the repository.

## Unreleased

Bringing the port up to z3l.FastHtmlParser 1.9 (to be released as 1.10.0 with the .NET version and the other ports).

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
- Conformance with the .NET version for these features (`test/features.test.ts`) on 613 pages. The conformance tool in
  `tools/conformance` is the new canonical copy from z3l.FastHtmlParser, and `testdata/features` holds the .NET data
  of all features (JSON-LD and Article too, for the next stages); it is not in the npm package.

### Changed

- `href()` and `src()` resolve links as `System.Uri` does where they did not before: `( ) ! ' * [ ]` and the escapes
  written in a path stay as they are when the path is escaped again (`/a b/c(d)` gave `c%28d%29`), and a link with
  control chars or with a `:` in its first segment and no valid scheme before it (`jav&#9;ascript:x`, `java script:x`,
  `x y:z`) is resolved as a relative link instead of being returned as written.
- A relative link with an empty fragment keeps its `#`, as `System.Uri` writes it: `href="#"` on
  `https://example.com/a?b=1#c` gives `https://example.com/a?b=1#` (it gave the page URL with its own fragment).
