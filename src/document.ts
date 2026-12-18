// A document is a flat list of tags in document order; each tag holds only positions in the source.
// Text, attributes and entities are read lazily, when they are asked for. Documents are read-only.

import { equalFold, trimSpace } from './chars.ts';
import { Attr } from './attributes.ts';
import { AttrScanner, attrEquals, attrRaw, attrStartsWith, attrValue, hasClass } from './attr.ts';
import { decode } from './decode.ts';
import { Tag, tagNames } from './names.ts';
import { lookupTag, parseTags, rawTextEnds } from './parse.ts';
import { clearTags, hasPreTag, isText, needsCollapse } from './text.ts';
import { clearTagsLineBreaks } from './textlines.ts';
import { absoluteUrl, afterScheme, correctLink, type Url } from './links.ts';
import { cachedCss, type CssTree } from './css.ts';
import { cachedXPath } from './xpath.ts';
import { HtmlForm, TagAttribute, attributes, formOwner } from './forms.ts';
import { documentMarkdown, nodeMarkdown, type MarkdownOptions } from './markdown.ts';
import { documentSanitize, nodeSanitize, type SanitizeOptions, type SanitizeOptionsInit } from './sanitize.ts';
import { documentJsonLd, StructuredData } from './jsonld.ts';
import { documentArticle, documentIsProbablyReadable, type ReadableArticle } from './readability.ts';

/** A tag name for the shortcuts: a `Tag` value or any name. */
export type TagName = Tag | string;

/**
 * Parses an HTML or XML page. The document keeps the source and returns substrings of it.
 * With a page URL, relative links (`href()`, `src()`) are resolved against it.
 * Bytes are read as UTF-8.
 */
export function parse(source: string | Uint8Array, url?: string): HtmlDocument {
  const text = typeof source === 'string' ? source : new TextDecoder('utf-8').decode(source);
  return new HtmlDocument(text, url ?? '');
}

/** A parsed page. */
export class HtmlDocument {
  /** The page source. */
  readonly source: string;
  /** The page URL given to `parse`, or "". */
  readonly url: string;
  /** Every tag (comments included) in document order. */
  readonly nodes: readonly HtmlNode[];
  /** @internal the page URL parsed once, for resolving relative links */
  readonly base: Url | null;
  /** @internal sibling links and positions, built by the first selector that needs them */
  cssTree: CssTree | null = null;
  /** @internal 0: not looked up, 1: no pre, listing or plaintext in the page, 2: there is one (see hasPre) */
  preState = 0;

  /**
   * @internal Whether the page has a pre, listing or plaintext, looked up once: most pages have none, and then
   * text() does not look for one around each tag.
   */
  hasPre(): boolean {
    if (this.preState === 0) {
      this.preState = this.nodes.some(n => n.key === Tag.Pre || n.key === Tag.Listing || n.key === Tag.Plaintext) ? 2 : 1;
    }
    return this.preState === 2;
  }

  constructor(source: string, url = '') {
    this.source = source;
    this.url = url;
    this.base = url === '' ? null : absoluteUrl(url);
    this.nodes = parseTags(this, source);
  }

  /** The number of tags (comments included). */
  get length(): number {
    return this.nodes.length;
  }

  /** The tag at index i in document order. */
  node(i: number): HtmlNode | null {
    return this.nodes[i] ?? null;
  }

  [Symbol.iterator](): IterableIterator<HtmlNode> {
    return this.nodes[Symbol.iterator]();
  }

  // ----- search -----

  /** The first tag in the document that matches the query, or null. */
  find(q: Query): HtmlNode | null {
    return find(this.nodes, 0, this.source.length, q);
  }

  /** All tags in the document that match the query. */
  findAll(q: Query): HtmlNode[] {
    return findAll(this.nodes, 0, this.source.length, q);
  }

  /** The tags that match a CSS selector (as querySelectorAll). Throws on an invalid selector. */
  css(selector: string): HtmlNode[] {
    return cachedCss(selector).all(this);
  }

  /** The first tag that matches a CSS selector, or null. */
  cssFirst(selector: string): HtmlNode | null {
    return cachedCss(selector).first(this);
  }

  /** The tags an XPath expression selects. Throws on an invalid expression or one that gives no node-set. */
  xpath(expression: string): HtmlNode[] {
    return cachedXPath(expression).nodes(this);
  }

  /** The first tag an XPath expression selects, or null. */
  xpathFirst(expression: string): HtmlNode | null {
    return this.xpath(expression)[0] ?? null;
  }

  /** The values an XPath expression selects: decoded attributes, text(), visible text of tags, or the result of count(), string(), ... */
  xpathValues(expression: string): string[] {
    return cachedXPath(expression).values(this);
  }

  /** The first value an XPath expression selects, or "". */
  xpathValue(expression: string): string {
    return cachedXPath(expression).value(this) ?? '';
  }

  /**
   * The whole page as Markdown: headings, lists, links, images, tables, code blocks, quotes and emphasis
   * (CommonMark with the GitHub tables, strikethrough and task lists). Links and images are absolute when the
   * document has a page URL. See `MarkdownOptions` and the README.
   */
  markdown(options?: MarkdownOptions): string {
    return documentMarkdown(this, options);
  }

  /**
   * The whole page made safe to put in a page: only the allowed tags, attributes, URL schemes and CSS properties are
   * kept, written anew (lower-case tags, attributes in double quotes, text escaped, every element closed). Relative
   * links and images are made absolute when the document has a page URL. See `SanitizeOptions` and the README.
   */
  sanitize(options?: SanitizeOptions | SanitizeOptionsInit): string {
    return documentSanitize(this, options, (html, url) => new HtmlDocument(html, url));
  }

  /**
   * The structured data of the page: the `<script type="application/ld+json">` blocks (schema.org products, offers,
   * breadcrumbs, articles, organizations) read into items. Arrays and `"@graph"` are opened; blocks with the usual
   * mistakes of sites are read after they are put right, and those that still fail are in `errors`. Addresses from
   * `getUrl` are absolute when the document has a page URL. See `StructuredData` and the README.
   */
  jsonLd(): StructuredData {
    return documentJsonLd(this);
  }

  /**
   * The main content of the page, by the method of Mozilla's Readability (the reader view of Firefox): the article
   * without the menus, sidebars, comments, ads and footers around it, with its title, author, date, excerpt, site
   * and image. Null for a page in which no text was found. The page is not changed: the parts that are not the
   * article are marked in the tag list, and the article is written as clean HTML by the sanitizer. Parse the page
   * with its URL to get absolute links and images. See `ReadableArticle` and the README.
   */
  article(): ReadableArticle | null {
    return documentArticle(this, reparse);
  }

  /**
   * A quick test of whether the page has an article to take: enough paragraphs of text that are shown and are not in
   * parts that look like sidebars or comments (Readability's isProbablyReaderable). Much faster than `article()`: use
   * it to pass over lists, search results and other pages without an article.
   * @param minContentLength a paragraph counts when it has at least this many chars of text (default 140)
   * @param minScore the page is readable when the paragraphs give more than this (default 20); each one gives the
   *   square root of its length less minContentLength
   */
  isProbablyReadable(minContentLength = 140, minScore = 20): boolean {
    return documentIsProbablyReadable(this, minContentLength, minScore);
  }

  /** All forms of the document, in document order. */
  forms(): HtmlForm[] {
    return this.findAll(by(Tag.Form)).map((f) => new HtmlForm(f));
  }

  // <shortcuts document>
  // Generated by tools/gen-shortcuts.mjs; do not edit by hand.

  /** Returns the first tag with the id in the document, or null. */
  findById(id: string): HtmlNode | null {
    if (id === '') return null;
    return this.find(any().id(id));
  }

  /** Returns the first tag with the name in the document, or null. */
  findByName(name: TagName): HtmlNode | null {
    return this.find(by(name));
  }

  /** Returns the first tag with the name and the inner HTML in the document, or null. */
  findByNameBody(name: TagName, body: string): HtmlNode | null {
    return this.find(by(name).body(body));
  }

  /** Returns the first tag with the name and the decoded attribute value in the document, or null. */
  findByNameAttribute(name: TagName, attribute: string, value: string): HtmlNode | null {
    return this.find(by(name).attr(attribute, value));
  }

  /** Returns the first tag with the name and the class in the document, or null. */
  findByNameClass(name: TagName, cls: string): HtmlNode | null {
    return this.find(by(name).class(cls));
  }

  /** Returns the first tag with the name, the class and the inner HTML in the document, or null. */
  findByNameClassBody(name: TagName, cls: string, body: string): HtmlNode | null {
    return this.find(by(name).class(cls).body(body));
  }

  /** Returns the first tag with the name, and the class and visible text when they are not empty in the document, or null. */
  findByNameClassText(name: TagName, cls: string, text: string): HtmlNode | null {
    return this.find(optText(optClass(by(name), cls), text));
  }

  /** Returns the first tag with the name, and the id and visible text when they are not empty in the document, or null. */
  findByNameIdText(name: TagName, id: string, text: string): HtmlNode | null {
    return this.find(optText(optId(by(name), id), text));
  }

  /** Returns the first tag with the name and the visible text in the document, or null. */
  findByNameText(name: TagName, text: string): HtmlNode | null {
    return this.find(by(name).text(text));
  }

  /** Returns the first tag with the name and the id in the document, or null. */
  findByNameId(name: TagName, id: string): HtmlNode | null {
    return this.find(by(name).id(id));
  }

  /** Returns the first tag with the name whose id starts with the prefix in the document, or null. */
  findByNameIdStartsWith(name: TagName, idPrefix: string): HtmlNode | null {
    return this.find(by(name).idStartsWith(idPrefix));
  }

  /** Returns the first tag with the name whose inner HTML starts with the prefix in the document, or null. */
  findByNameBodyStartsWith(name: TagName, bodyPrefix: string): HtmlNode | null {
    return this.find(by(name).bodyStartsWith(bodyPrefix));
  }

  /** Returns the first tag with the name whose visible text starts with the prefix in the document, or null. */
  findByNameTextStartsWith(name: TagName, textPrefix: string): HtmlNode | null {
    if (textPrefix === '') return null;
    return this.find(by(name).textStartsWith(textPrefix));
  }

  /** Returns the first tag with the name and the class whose visible text starts with the prefix in the document, or null. */
  findByNameClassTextStartsWith(name: TagName, cls: string, textPrefix: string): HtmlNode | null {
    if (textPrefix === '') return null;
    return this.find(by(name).class(cls).textStartsWith(textPrefix));
  }

  /** Returns the first tag with the name and the itemprop in the document, or null. */
  findByNameItemprop(name: TagName, itemprop: string): HtmlNode | null {
    return this.find(by(name).attr(Attr.Itemprop, itemprop));
  }

  /** Returns all tags with the name in the document. */
  findAllByName(name: TagName): HtmlNode[] {
    return this.findAll(by(name));
  }

  /** Returns all tags with the name and the decoded attribute value in the document. */
  findAllByNameAttribute(name: TagName, attribute: string, value: string): HtmlNode[] {
    return this.findAll(by(name).attr(attribute, value));
  }

  /** Returns all tags with the name and the class in the document. */
  findAllByNameClass(name: TagName, cls: string): HtmlNode[] {
    return this.findAll(by(name).class(cls));
  }

  /** Returns all tags with the name and the id in the document. */
  findAllByNameId(name: TagName, id: string): HtmlNode[] {
    return this.findAll(by(name).id(id));
  }

  /** Returns all tags with the name whose id starts with the prefix in the document. */
  findAllByNameIdStartsWith(name: TagName, idPrefix: string): HtmlNode[] {
    return this.findAll(by(name).idStartsWith(idPrefix));
  }

  /** Returns all tags with the name and the itemprop in the document. */
  findAllByNameItemprop(name: TagName, itemprop: string): HtmlNode[] {
    return this.findAll(by(name).attr(Attr.Itemprop, itemprop));
  }

  /** Returns all tags with the name whose inner HTML starts with the prefix in the document. */
  findAllByNameBodyStartsWith(name: TagName, bodyPrefix: string): HtmlNode[] {
    return this.findAll(by(name).bodyStartsWith(bodyPrefix));
  }
  // </shortcuts document>
}

/** One tag of a document. Positions are UTF-16 indexes into the document source. */
export class HtmlNode {
  /** The document the tag belongs to. */
  readonly document: HtmlDocument;
  /** The position of the tag in the document. */
  readonly index: number;
  /** @internal index of the enclosing tag, -1 at the top level */
  readonly parentIndex: number;
  /** @internal Tag, or -1 */
  readonly key: number;
  /** @internal lower-case name for tags that are not in Tag */
  readonly custom: string;
  /** The position of the opening '<'. */
  readonly start: number;
  /** The position of the last '>': of the end tag when there is one, otherwise of the opening tag. */
  end: number;
  /** @internal right after the opening tag; 0 when the tag is not closed */
  innerStart: number;
  /** @internal the last char before the end tag; 0 when the tag is not closed */
  innerEnd: number;
  /** The nesting depth: 0 for top-level tags. */
  readonly depth: number;

  /** @internal */
  constructor(document: HtmlDocument, index: number, parentIndex: number, key: number, custom: string,
    start: number, end: number, innerStart: number, depth: number) {
    this.document = document;
    this.index = index;
    this.parentIndex = parentIndex;
    this.key = key;
    this.custom = custom;
    this.start = start;
    this.end = end;
    this.innerStart = innerStart;
    this.innerEnd = 0;
    this.depth = depth;
  }

  // ----- reading a tag -----

  /** The tag as a `Tag`, or undefined for a name that is not one of the known tags. */
  get tag(): Tag | undefined {
    return this.key >= 0 ? (this.key as Tag) : undefined;
  }

  /** The lower-case tag name ("div", "!--" for comments, "custom-tag", ...). */
  get name(): string {
    return this.key >= 0 ? tagNames[this.key] : this.custom;
  }

  /** The inner HTML (trimmed); "" for tags that are not closed. */
  body(): string {
    if (this.innerStart < 0 || this.innerEnd <= 0) return '';
    return trimSpace(this.document.source.slice(this.innerStart, this.innerEnd + 1));
  }

  /** The source of the whole element; "" for tags that are not closed. */
  outerHtml(): string {
    if (this.innerStart <= 0 || this.innerEnd <= 0) return '';
    return trimSpace(this.document.source.slice(this.start, this.end + 1));
  }

  /**
   * The visible text in one line with entities decoded, as jsoup's `text()`: tags, comments and the content of script,
   * style, noscript, template, noframes, noembed removed; `<br>`, block elements and table cells separate words
   * ("a<br>b": "a b"), inline tags do not ("a<b>b</b>": "ab"); whitespace, line breaks included, collapsed to one
   * space and trimmed. Inside `<pre>` whitespace is kept; script, style, textarea, title, ... are their content as
   * written.
   */
  text(): string {
    const body = this.body();
    const leaf = !this.hasChildren();
    // script, style, textarea, title, ... without child tags: their content is text as written
    if (leaf && this.key >= 0 && rawTextEnds[this.key] !== '') return decode(body, false);
    // no child tags, no '<' and no whitespace to collapse: the body is the text
    const plain = leaf && body.indexOf('<') < 0;
    if (plain && !needsCollapse(body)) return decode(body, false);
    // <pre> and what is in it keep their whitespace (looked up only when there is whitespace to keep)
    const inPre = this.inPre();
    if (plain && inPre) return decode(body, false);
    return clearTags(body, inPre);
  }

  /** @internal Whether the tag is pre, listing or plaintext, or inside one. */
  inPre(): boolean {
    if (!this.document.hasPre()) return false;
    for (let t: HtmlNode | null = this; t !== null; t = t.parent()) {
      if (t.key === Tag.Pre || t.key === Tag.Listing || t.key === Tag.Plaintext) return true;
    }
    return false;
  }

  /** @internal Whether text() equals expected, without building the text when it can be compared on the fly. */
  isTextValue(expected: string): boolean {
    const body = this.body();
    // <pre> keeps its whitespace in text(), raw text is as written: compare with text() itself (rare, the slow way)
    if ((this.key >= 0 && rawTextEnds[this.key] !== '') || (this.document.hasPre() && (hasPreTag(body) || this.inPre()))) {
      return body !== '' && expected !== '' && this.text() === expected;
    }
    return isText(body, expected, () => this.text());
  }

  /**
   * The tag as Markdown: the tag itself with its content, so a heading gives `## Title`, a link `[text](address)`,
   * a table a table. "" when nothing in it is shown. See `HtmlDocument.markdown()`.
   */
  markdown(options?: MarkdownOptions): string {
    return nodeMarkdown(this, options);
  }

  /**
   * The tag with its content, sanitized as `HtmlDocument.sanitize()` does. The tag itself is kept only when it is
   * allowed (a `body` gives its content).
   */
  sanitize(options?: SanitizeOptions | SanitizeOptionsInit): string {
    return nodeSanitize(this, options);
  }

  /**
   * The text with the visible line structure kept: `<br>` and block elements give new lines, p and headings
   * a blank line, td / th a space; lines are trimmed and joined with "\n".
   */
  textLineBreaks(): string {
    if (this.innerStart < 0 || this.innerEnd <= 0) return '';
    return clearTagsLineBreaks(this.body());
  }

  /** Whether another tag starts inside this one. */
  hasChildren(): boolean {
    const next = this.document.nodes[this.index + 1];
    return next !== undefined && next.start < this.end;
  }

  /** The opening tag without '<' and '>': the name and the attributes. */
  source(): string {
    const src = this.document.source;
    let length: number;
    if (this.innerStart > 0 && this.innerEnd > 0) length = this.innerStart - this.start - 2;
    else if (this.end > 0 && src.charCodeAt(this.end - 1) === 47) length = this.end - this.start - 2;
    else length = this.end - this.start - 1;
    return trimSpace(src.slice(this.start + 1, this.start + 1 + length));
  }

  // ----- attributes -----

  /** The decoded value of the first attribute with the name (case-insensitive); "" when it is missing or has no value. */
  attr(name: string): string {
    return attrValue(this, name);
  }

  /** The value of the attribute as written in the source. */
  attrRaw(name: string): string {
    return attrRaw(this, name);
  }

  /** Whether one of the space-separated classes equals cls (case-insensitive). */
  hasClass(cls: string): boolean {
    return hasClass(this, cls);
  }

  /**
   * All attributes of the tag in source order, as a browser reads them: names in lower case, values decoded, and of
   * attributes with the same name only the first one (`<a id=1 ID=2>` has one id, `1`). Empty for a comment, a
   * doctype or an XML declaration. `attrs()` gives the names and values as written.
   */
  attributes(): TagAttribute[] {
    return attributes(this);
  }

  /** Every attribute of the opening tag: [name, raw value] pairs in source order. */
  attrs(): [string, string][] {
    const out: [string, string][] = [];
    if (this.key === Tag.Comment) return out;
    const s = new AttrScanner(this);
    while (s.next()) out.push([s.name, s.rawValue]);
    return out;
  }

  /** The link a browser follows: href decoded and made absolute against the page URL; an empty or missing href gives the page URL. */
  href(): string {
    return correctLink(attrRaw(this, Attr.Href), this.document.url, this.document.base);
  }

  /** `href()` resolved against baseUrl instead of the page URL. */
  hrefFrom(baseUrl: string): string {
    return correctLink(attrRaw(this, Attr.Href), baseUrl, absoluteUrl(baseUrl));
  }

  /** The src attribute decoded and made absolute against the page URL. */
  src(): string {
    return correctLink(attrRaw(this, Attr.Src), this.document.url, this.document.base);
  }

  /** `src()` resolved against baseUrl instead of the page URL. */
  srcFrom(baseUrl: string): string {
    return correctLink(attrRaw(this, Attr.Src), baseUrl, absoluteUrl(baseUrl));
  }

  /** The address of a mailto: link (everything after the first ':'), or "". */
  hrefMailTo(): string {
    return afterScheme(attrRaw(this, Attr.Href), 'mailto');
  }

  /** The number of a tel: link (everything after the first ':'), or "". */
  hrefTelephone(): string {
    return afterScheme(attrRaw(this, Attr.Href), 'tel');
  }

  // ----- forms -----

  /**
   * The form of the tag: the tag itself when it is a `<form>`; for a control with `form="id"` the form with that id;
   * otherwise the nearest enclosing `<form>`. Null when there is none.
   */
  form(): HtmlForm | null {
    if (this.key === Tag.Form) return new HtmlForm(this);
    const owner = formOwner(this);
    return owner === null ? null : new HtmlForm(owner);
  }

  /** The forms inside this tag, in document order. */
  forms(): HtmlForm[] {
    return this.findAll(by(Tag.Form)).map((f) => new HtmlForm(f));
  }

  // ----- navigation -----

  /** The enclosing tag, or null. */
  parent(): HtmlNode | null {
    return this.parentIndex >= 0 ? this.document.nodes[this.parentIndex] : null;
  }

  /** The direct children: the tags inside this one, one level deeper. */
  children(): HtmlNode[] {
    const out: HtmlNode[] = [];
    const nodes = this.document.nodes;
    for (let i = this.index + 1; i < nodes.length && nodes[i].end <= this.end; i++) {
      if (nodes[i].depth === this.depth + 1) out.push(nodes[i]);
    }
    return out;
  }

  /** The tag that follows in document order (the first child, if there is one), or null. */
  next(): HtmlNode | null {
    return this.document.nodes[this.index + 1] ?? null;
  }

  /** The tag before this one in document order, or null. */
  previous(): HtmlNode | null {
    return this.index > 0 ? this.document.nodes[this.index - 1] : null;
  }

  /** The first tag after the end of this one that matches the query (tags inside it are skipped), or null. */
  nextMatching(q: Query): HtmlNode | null {
    const nodes = this.document.nodes;
    for (let i = this.index + 1; i < nodes.length; i++) {
      if (nodes[i].start > this.end && q.matches(nodes[i])) return nodes[i];
    }
    return null;
  }

  /** The next tag at the same level inside the same parent, or null. */
  nextSibling(): HtmlNode | null {
    return this.nextSiblingMatching(anyQuery);
  }

  /** The next sibling that matches the query, or null. */
  nextSiblingMatching(q: Query): HtmlNode | null {
    // deeper tags are inside the following siblings; a shallower one ends the parent
    const nodes = this.document.nodes;
    for (let i = this.index + 1; i < nodes.length && nodes[i].depth >= this.depth; i++) {
      if (nodes[i].depth === this.depth && q.matches(nodes[i])) return nodes[i];
    }
    return null;
  }

  /** The previous tag at the same level inside the same parent, or null. */
  previousSibling(): HtmlNode | null {
    return this.previousSiblingMatching(anyQuery);
  }

  /** The nearest previous sibling that matches the query, or null. */
  previousSiblingMatching(q: Query): HtmlNode | null {
    // deeper tags are inside the previous siblings; a shallower one is the parent
    const nodes = this.document.nodes;
    for (let i = this.index - 1; i >= 0 && nodes[i].depth >= this.depth; i--) {
      if (nodes[i].depth === this.depth && q.matches(nodes[i])) return nodes[i];
    }
    return null;
  }

  /** The nearest enclosing tag that matches the query, or null. */
  parentMatching(q: Query): HtmlNode | null {
    for (let p = this.parent(); p !== null; p = p.parent()) if (q.matches(p)) return p;
    return null;
  }

  /** The source text right after the tag up to the next '<' (or the end of the page). */
  textAfterTagUntilNextOne(): string {
    const src = this.document.source;
    const from = this.end + 1;
    if (from >= src.length) return '';
    const next = src.indexOf('<', from);
    return next >= 0 ? src.slice(from, next) : src.slice(from);
  }

  /** `textAfterTagUntilNextOne()` as visible text: entities decoded, whitespace collapsed. */
  textNoTagsAfterTagUntilNextOne(): string {
    return clearTags(this.textAfterTagUntilNextOne());
  }

  /** The source between the end of the tag and the next tag that matches the query; "" when there is none. */
  textAfterUntil(q: Query): string {
    const until = this.nextMatching(q);
    return until === null ? '' : this.document.source.slice(this.end + 1, until.start);
  }

  // ----- search -----

  /** The first tag inside this one (a descendant) that matches the query, or null. */
  find(q: Query): HtmlNode | null {
    return find(this.document.nodes, this.index + 1, this.end, q);
  }

  /** All tags inside this one (descendants) that match the query. */
  findAll(q: Query): HtmlNode[] {
    return findAll(this.document.nodes, this.index + 1, this.end, q);
  }

  /** Whether the tag matches the query. */
  is(q: Query): boolean {
    return q.matches(this);
  }

  /** The tags inside this one that match a CSS selector (as querySelectorAll); `:scope` is this tag, "> li" its children. */
  css(selector: string): HtmlNode[] {
    return cachedCss(selector).allIn(this);
  }

  /** The first tag inside this one that matches a CSS selector, or null. */
  cssFirst(selector: string): HtmlNode | null {
    return cachedCss(selector).firstIn(this);
  }

  /** Whether the tag matches a CSS selector (as element.matches()). */
  isCss(selector: string): boolean {
    return cachedCss(selector).matches(this);
  }

  /** The tags an XPath expression selects; relative paths start at this tag, '/' and '//' search the whole document. */
  xpath(expression: string): HtmlNode[] {
    return cachedXPath(expression).nodesFrom(this);
  }

  /** The first tag an XPath expression selects from this tag, or null. */
  xpathFirst(expression: string): HtmlNode | null {
    return this.xpath(expression)[0] ?? null;
  }

  /** The values an XPath expression selects from this tag. */
  xpathValues(expression: string): string[] {
    return cachedXPath(expression).valuesFrom(this);
  }

  /** The first value an XPath expression selects from this tag, or "". */
  xpathValue(expression: string): string {
    return cachedXPath(expression).valueFrom(this) ?? '';
  }

  // <shortcuts node>
  // Generated by tools/gen-shortcuts.mjs; do not edit by hand.

  /** Returns the first tag with the id inside the tag, or null. */
  findById(id: string): HtmlNode | null {
    if (id === '') return null;
    return this.find(any().id(id));
  }

  /** Returns the first tag with the name inside the tag, or null. */
  findByName(name: TagName): HtmlNode | null {
    return this.find(by(name));
  }

  /** Returns the first tag with the name and the inner HTML inside the tag, or null. */
  findByNameBody(name: TagName, body: string): HtmlNode | null {
    return this.find(by(name).body(body));
  }

  /** Returns the first tag with the name and the decoded attribute value inside the tag, or null. */
  findByNameAttribute(name: TagName, attribute: string, value: string): HtmlNode | null {
    return this.find(by(name).attr(attribute, value));
  }

  /** Returns the first tag with the name and the class inside the tag, or null. */
  findByNameClass(name: TagName, cls: string): HtmlNode | null {
    return this.find(by(name).class(cls));
  }

  /** Returns the first tag with the name, the class and the inner HTML inside the tag, or null. */
  findByNameClassBody(name: TagName, cls: string, body: string): HtmlNode | null {
    return this.find(by(name).class(cls).body(body));
  }

  /** Returns the first tag with the name, and the class and visible text when they are not empty inside the tag, or null. */
  findByNameClassText(name: TagName, cls: string, text: string): HtmlNode | null {
    return this.find(optText(optClass(by(name), cls), text));
  }

  /** Returns the first tag with the name, and the id and visible text when they are not empty inside the tag, or null. */
  findByNameIdText(name: TagName, id: string, text: string): HtmlNode | null {
    return this.find(optText(optId(by(name), id), text));
  }

  /** Returns the first tag with the name and the visible text inside the tag, or null. */
  findByNameText(name: TagName, text: string): HtmlNode | null {
    return this.find(by(name).text(text));
  }

  /** Returns the first tag with the name and the id inside the tag, or null. */
  findByNameId(name: TagName, id: string): HtmlNode | null {
    return this.find(by(name).id(id));
  }

  /** Returns the first tag with the name whose id starts with the prefix inside the tag, or null. */
  findByNameIdStartsWith(name: TagName, idPrefix: string): HtmlNode | null {
    return this.find(by(name).idStartsWith(idPrefix));
  }

  /** Returns the first tag with the name whose inner HTML starts with the prefix inside the tag, or null. */
  findByNameBodyStartsWith(name: TagName, bodyPrefix: string): HtmlNode | null {
    return this.find(by(name).bodyStartsWith(bodyPrefix));
  }

  /** Returns the first tag with the name whose visible text starts with the prefix inside the tag, or null. */
  findByNameTextStartsWith(name: TagName, textPrefix: string): HtmlNode | null {
    if (textPrefix === '') return null;
    return this.find(by(name).textStartsWith(textPrefix));
  }

  /** Returns the first tag with the name and the class whose visible text starts with the prefix inside the tag, or null. */
  findByNameClassTextStartsWith(name: TagName, cls: string, textPrefix: string): HtmlNode | null {
    if (textPrefix === '') return null;
    return this.find(by(name).class(cls).textStartsWith(textPrefix));
  }

  /** Returns the first tag with the name and the itemprop inside the tag, or null. */
  findByNameItemprop(name: TagName, itemprop: string): HtmlNode | null {
    return this.find(by(name).attr(Attr.Itemprop, itemprop));
  }

  /** Returns all tags with the name inside the tag. */
  findAllByName(name: TagName): HtmlNode[] {
    return this.findAll(by(name));
  }

  /** Returns all tags with the name and the decoded attribute value inside the tag. */
  findAllByNameAttribute(name: TagName, attribute: string, value: string): HtmlNode[] {
    return this.findAll(by(name).attr(attribute, value));
  }

  /** Returns all tags with the name and the class inside the tag. */
  findAllByNameClass(name: TagName, cls: string): HtmlNode[] {
    return this.findAll(by(name).class(cls));
  }

  /** Returns all tags with the name and the id inside the tag. */
  findAllByNameId(name: TagName, id: string): HtmlNode[] {
    return this.findAll(by(name).id(id));
  }

  /** Returns all tags with the name whose id starts with the prefix inside the tag. */
  findAllByNameIdStartsWith(name: TagName, idPrefix: string): HtmlNode[] {
    return this.findAll(by(name).idStartsWith(idPrefix));
  }

  /** Returns all tags with the name and the itemprop inside the tag. */
  findAllByNameItemprop(name: TagName, itemprop: string): HtmlNode[] {
    return this.findAll(by(name).attr(Attr.Itemprop, itemprop));
  }

  /** Returns all tags with the name whose inner HTML starts with the prefix inside the tag. */
  findAllByNameBodyStartsWith(name: TagName, bodyPrefix: string): HtmlNode[] {
    return this.findAll(by(name).bodyStartsWith(bodyPrefix));
  }

  /** Whether the tag has the name and the decoded attribute value. */
  isNameAttribute(name: TagName, attribute: string, value: string): boolean {
    return this.is(by(name).attr(attribute, value));
  }

  /** Whether the tag has the name and the inner HTML. */
  isNameBody(name: TagName, body: string): boolean {
    return this.is(by(name).body(body));
  }

  /** Whether the tag has the name and the visible text. */
  isNameText(name: TagName, text: string): boolean {
    return this.is(by(name).text(text));
  }

  /** Whether the tag has the name and the class. */
  isNameClass(name: TagName, cls: string): boolean {
    return this.is(by(name).class(cls));
  }

  /** Whether the tag has the name, the class and the inner HTML. */
  isNameClassBody(name: TagName, cls: string, body: string): boolean {
    return this.is(by(name).class(cls).body(body));
  }

  /** Whether the tag has the name, and the class, id and inner HTML when they are not empty. */
  isNameClassIdBody(name: TagName, cls: string, id: string, body: string): boolean {
    return this.is(optBody(optId(optClass(by(name), cls), id), body));
  }

  /** Whether the tag has the name, and the class and visible text when they are not empty. */
  isNameClassText(name: TagName, cls: string, text: string): boolean {
    return this.is(optText(optClass(by(name), cls), text));
  }

  /** Whether the tag has the name, and the id and visible text when they are not empty. */
  isNameIdText(name: TagName, id: string, text: string): boolean {
    return this.is(optText(optId(by(name), id), text));
  }

  /** Whether the tag has the name and the id. */
  isNameId(name: TagName, id: string): boolean {
    return this.is(by(name).id(id));
  }

  /** Whether the tag has the name and its visible text starts with the prefix. */
  isNameTextStartsWith(name: TagName, textPrefix: string): boolean {
    return this.is(by(name).textStartsWith(textPrefix));
  }

  /** Whether the tag has the name and its inner HTML starts with the prefix. */
  isNameBodyStartsWith(name: TagName, bodyPrefix: string): boolean {
    return this.is(by(name).bodyStartsWith(bodyPrefix));
  }

  /** Whether the tag has the name and the class and its visible text starts with the prefix. */
  isNameClassTextStartsWith(name: TagName, cls: string, textPrefix: string): boolean {
    return this.is(by(name).class(cls).textStartsWith(textPrefix));
  }

  /** Whether the tag has the name and its id starts with the prefix. */
  isNameIdStartsWith(name: TagName, idPrefix: string): boolean {
    return this.is(by(name).idStartsWith(idPrefix));
  }

  /** Whether the tag has the name and the itemprop. */
  isNameItemprop(name: TagName, itemprop: string): boolean {
    return this.is(by(name).attr(Attr.Itemprop, itemprop));
  }

  /** Whether the tag has the name and its opening tag (without '<' and '>') equals source. */
  isNameSource(name: TagName, source: string): boolean {
    return this.is(by(name).source(source));
  }

  /** Returns the nearest enclosing tag with the name. */
  parentByName(name: TagName): HtmlNode | null {
    return this.parentMatching(by(name));
  }

  /** Returns the nearest enclosing tag with the name and the class. */
  parentByNameClass(name: TagName, cls: string): HtmlNode | null {
    return this.parentMatching(by(name).class(cls));
  }

  /** Returns the first tag with the name after the end of this one. */
  nextByName(name: TagName): HtmlNode | null {
    return this.nextMatching(by(name));
  }

  /** Returns the first tag with the name and the class after the end of this one. */
  nextByNameClass(name: TagName, cls: string): HtmlNode | null {
    return this.nextMatching(by(name).class(cls));
  }

  /** Returns the next sibling with the name. */
  nextSiblingByName(name: TagName): HtmlNode | null {
    return this.nextSiblingMatching(by(name));
  }

  /** Returns the next sibling with the name and the class. */
  nextSiblingByNameClass(name: TagName, cls: string): HtmlNode | null {
    return this.nextSiblingMatching(by(name).class(cls));
  }

  /** Returns the nearest previous sibling with the name. */
  previousSiblingByName(name: TagName): HtmlNode | null {
    return this.previousSiblingMatching(by(name));
  }

  /** Returns the source between the end of this tag and the next tag with the name. */
  textAfterUntilTagByName(name: TagName): string {
    return this.textAfterUntil(by(name));
  }

  /** Returns the source between the end of this tag and the next tag with the name and the class. */
  textAfterUntilTagByNameClass(name: TagName, cls: string): string {
    return this.textAfterUntil(by(name).class(cls));
  }

  /** The decoded value of the alt attribute. */
  attributeAlt(): string {
    return this.attr(Attr.Alt);
  }

  /** The decoded value of the class attribute. */
  attributeClass(): string {
    return this.attr(Attr.Class);
  }

  /** The decoded value of the content attribute. */
  attributeContent(): string {
    return this.attr(Attr.Content);
  }

  /** The decoded value of the id attribute. */
  attributeId(): string {
    return this.attr(Attr.Id);
  }

  /** The decoded value of the itemprop attribute. */
  attributeItemProp(): string {
    return this.attr(Attr.Itemprop);
  }

  /** The decoded value of the name attribute. */
  attributeName(): string {
    return this.attr(Attr.Name);
  }

  /** The decoded value of the style attribute. */
  attributeStyle(): string {
    return this.attr(Attr.Style);
  }

  /** The decoded value of the title attribute. */
  attributeTitle(): string {
    return this.attr(Attr.Title);
  }

  /** The decoded value of the value attribute. */
  attributeValue(): string {
    return this.attr(Attr.Value);
  }
  // </shortcuts node>
}

function find(nodes: readonly HtmlNode[], first: number, end: number, q: Query): HtmlNode | null {
  for (let i = first; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.end > end) break;
    if (q.matches(n)) return n;
  }
  return null;
}

function findAll(nodes: readonly HtmlNode[], first: number, end: number, q: Query): HtmlNode[] {
  const out: HtmlNode[] = [];
  for (let i = first; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.end > end) break;
    if (q.matches(n)) out.push(n);
  }
  return out;
}

// ----- queries -----

const hasClassBit = 1;
const hasIdBit = 2;
const hasAttrBit = 4;
const hasTextBit = 8;
const hasIdStartsWith = 16;
const hasTextStartsWith = 32;
const hasBody = 64;
const hasBodyStartsWith = 128;
const hasSource = 256;

/**
 * Selects tags by name and, optionally, class, id, attribute value, visible text, inner HTML and the source of the
 * opening tag. Queries are immutable: every method returns a new one. Start with `by(Tag.Div)`, `by("my-widget")`
 * or `any()`.
 */
export class Query {
  /** @internal Tag+1, 0: by name or any */
  private readonly key: number;
  /** @internal */
  private readonly tagName: string;
  /** @internal */
  private readonly has: number;
  /** @internal */
  private readonly values: readonly string[];

  /** @internal use by(), byName() or any() */
  constructor(key: number, tagName: string, has = 0, values: readonly string[] = emptyValues) {
    this.key = key;
    this.tagName = tagName;
    this.has = has;
    this.values = values;
  }

  private with(bit: number, slot: number, value: string, slot2 = -1, value2 = ''): Query {
    const values = this.values.length ? this.values.slice() : new Array<string>(valueSlots).fill('');
    values[slot] = value;
    if (slot2 >= 0) values[slot2] = value2;
    return new Query(this.key, this.tagName, this.has | bit, values);
  }

  /** Adds a class criterion: one of the space-separated classes, case-insensitive. */
  class(cls: string): Query {
    return this.with(hasClassBit, slotClass, cls);
  }

  /** Adds an id criterion. */
  id(id: string): Query {
    return this.with(hasIdBit, slotId, id);
  }

  /** Adds an attribute criterion: the decoded value equals value. */
  attr(name: string, value: string): Query {
    return this.with(hasAttrBit, slotAttr, name, slotAttrValue, value);
  }

  /** Adds a visible-text criterion (see `HtmlNode.text()`). */
  text(text: string): Query {
    return this.with(hasTextBit, slotText, text);
  }

  /** Adds a criterion: the decoded id starts with prefix. */
  idStartsWith(prefix: string): Query {
    return this.with(hasIdStartsWith, slotIdStartsWith, prefix);
  }

  /** Adds a criterion: the visible text starts with prefix. */
  textStartsWith(prefix: string): Query {
    return this.with(hasTextStartsWith, slotTextStartsWith, prefix);
  }

  /** Adds a criterion: the inner HTML (trimmed) equals body. */
  body(body: string): Query {
    return this.with(hasBody, slotBody, body);
  }

  /** Adds a criterion: the inner HTML (trimmed) starts with prefix. */
  bodyStartsWith(prefix: string): Query {
    return this.with(hasBodyStartsWith, slotBodyStartsWith, prefix);
  }

  /** Adds a criterion: the opening tag without '<' and '>' (see `HtmlNode.source()`) equals source. */
  source(source: string): Query {
    return this.with(hasSource, slotSource, source);
  }

  /** Whether the tag matches every criterion. */
  matches(n: HtmlNode | null | undefined): boolean {
    if (n == null) return false;
    if (this.key !== 0) {
      if (n.key !== this.key - 1 && (n.key >= 0 || this.tagName === '' || !equalFold(n.custom, this.tagName))) return false;
    } else if (this.tagName !== '' && !equalFold(n.name, this.tagName)) {
      return false;
    }
    const has = this.has;
    if (has === 0) return true;
    const v = this.values;
    if (has & hasIdBit && (v[slotId] === '' || !attrEquals(attrRaw(n, 'id'), v[slotId]))) return false;
    if (has & hasAttrBit && !attrEquals(attrRaw(n, v[slotAttr]), v[slotAttrValue])) return false;
    if (has & hasClassBit && !hasClass(n, v[slotClass])) return false;
    if (has & hasIdStartsWith && !attrStartsWith(attrRaw(n, Attr.Id), v[slotIdStartsWith])) return false;
    if (has & hasSource && n.source() !== v[slotSource]) return false;
    if (has & hasBody && n.body() !== v[slotBody]) return false;
    if (has & hasBodyStartsWith && !n.body().startsWith(v[slotBodyStartsWith])) return false;
    // the text last: it is the most expensive check
    if (has & hasTextBit && !n.isTextValue(v[slotText]!)) return false;
    if (has & hasTextStartsWith && !n.text().startsWith(v[slotTextStartsWith])) return false;
    return true;
  }
}

const slotClass = 0;
const slotId = 1;
const slotAttr = 2;
const slotAttrValue = 3;
const slotText = 4;
const slotIdStartsWith = 5;
const slotTextStartsWith = 6;
const slotBody = 7;
const slotBodyStartsWith = 8;
const slotSource = 9;
const valueSlots = 10;
const emptyValues: readonly string[] = [];

/** Selects tags with a known name (`Tag.Div`) or any name ("my-widget"), case-insensitively. */
export function by(name: TagName): Query {
  return typeof name === 'number' ? new Query(name + 1, '') : byName(name);
}

/** Selects tags by name, case-insensitively; it works for names that are not in `Tag`. */
export function byName(name: string): Query {
  const t = lookupTag(name);
  return t >= 0 ? new Query(t + 1, name) : new Query(0, name);
}

const anyQuery = new Query(0, '');

/** Selects every tag. */
export function any(): Query {
  return anyQuery;
}

// The older "optional" shortcuts skip an empty criterion.
function optClass(q: Query, cls: string): Query {
  return cls === '' ? q : q.class(cls);
}
function optId(q: Query, id: string): Query {
  return id === '' ? q : q.id(id);
}
function optText(q: Query, text: string): Query {
  return text === '' ? q : q.text(text);
}
function optBody(q: Query, body: string): Query {
  return body === '' ? q : q.body(body);
}

/** The tags of the list at the level of the first one (the outermost tags of a findAll result). */
export function firstLevel(nodes: readonly HtmlNode[]): HtmlNode[] {
  return level(nodes, null);
}

/** The tags of the list with the name, at the level of the first tag of the list. */
export function firstLevelByName(nodes: readonly HtmlNode[], name: TagName): HtmlNode[] {
  return level(nodes, by(name));
}

/** The tags of the list with the name and the class, at the level of the first tag of the list. */
export function firstLevelByNameClass(nodes: readonly HtmlNode[], name: TagName, cls: string): HtmlNode[] {
  return level(nodes, by(name).class(cls));
}

function level(nodes: readonly HtmlNode[], q: Query | null): HtmlNode[] {
  if (nodes.length === 0) return [];
  const depth = nodes[0].depth;
  return nodes.filter((n) => n.depth === depth && (q === null || q.matches(n)));
}

/** The visible text of an HTML fragment, as `HtmlNode.text()` gives it for a tag's content. */
export function htmlToText(html: string): string {
  return clearTags(html);
}

/** The text of an HTML fragment with the visible line structure kept, as `HtmlNode.textLineBreaks()`. */
export function htmlToTextLineBreaks(html: string): string {
  return clearTagsLineBreaks(html);
}

/**
 * Converts an HTML fragment or page to Markdown, as `parse(html).markdown()`; "" for empty input.
 * To make the links absolute, parse the page with its URL: `parse(html, url).markdown()`.
 */
export function htmlToMarkdown(html: string, options?: MarkdownOptions): string {
  return html === '' ? '' : new HtmlDocument(html).markdown(options);
}

/**
 * Untrusted HTML made safe to put in a page, as `parse(html).sanitize(options)`; "" for empty input.
 * To make relative links absolute, parse the page with its URL: `parse(html, url).sanitize()`.
 */
export function sanitizeHtml(html: string, options?: SanitizeOptions | SanitizeOptionsInit): string {
  return html === '' ? '' : new HtmlDocument(html).sanitize(options);
}

/**
 * The JSON-LD of an HTML page, as `parse(html, url).jsonLd()`; no items for empty input. With the page URL,
 * `getUrl` makes relative addresses absolute.
 */
export function readJsonLd(html: string, url?: string): StructuredData {
  return html === '' ? StructuredData.empty : new HtmlDocument(html, url ?? '').jsonLd();
}

const reparse = (html: string, url: string): HtmlDocument => new HtmlDocument(html, url);

/**
 * The article of an HTML page, as `parse(html, url).article()`: null for empty input and for a page in which no text
 * was found. With the page URL the links and images of the article are absolute.
 */
export function readArticle(html: string, url?: string): ReadableArticle | null {
  return html === '' ? null : new HtmlDocument(html, url ?? '').article();
}

/**
 * Whether an HTML page probably has an article, as `parse(html).isProbablyReadable(...)`; false for empty input.
 */
export function isProbablyReadable(html: string, minContentLength = 140, minScore = 20): boolean {
  return html !== '' && new HtmlDocument(html).isProbablyReadable(minContentLength, minScore);
}
