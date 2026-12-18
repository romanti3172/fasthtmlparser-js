// The main content of a page by the method of Mozilla's Readability (the reader view of Firefox), on the tag list
// as the parser recorded it: nothing is removed or moved, what Readability removes is marked.
// A line-by-line port of ArticleExtractor (z3l.FastHtmlParser/Core/Readability).
//
// 1. Scripts, styles, forms controls, menus, hidden elements and, by their class and id, the parts that are unlikely
//    to be content (sidebars, comments, footers, ads) are marked as left out.
// 2. The text of every element is counted once, in one pass: its length, commas and the text of its links.
// 3. Each paragraph (p, pre, td, a div with no blocks in it, the loose text of a div) of 25 chars and more gives
//    points to its parent, half of them to the grandparent and less to the next three ancestors; an ancestor starts
//    with points for its tag and its class and id. The points of an element are lowered by the share of link text.
// 4. The element with most points, moved up the tree where its ancestors are as good, is the article, together with
//    those of its siblings that are good enough.
// 5. In the article, the parts that look like lists of links, forms, share buttons or ads are left out, and the rest
//    is written by the sanitizer with the attributes of content only.
// 6. When the article has less than 500 chars of text, it is looked for again with fewer rules, and the longest one
//    is taken.

import { equalFold, indexFold, isUnicodeSpace, trimSpace } from './chars.ts';
import { decode, decodeReference, needsDecoding } from './decode.ts';
import { isSystemUriHttp, resolveUriString } from './links.ts';
import { Tag, tagCount } from './names.ts';
import { isMarkupStart, voidTags } from './parse.ts';
import { SanitizeOptions, SanitizerPolicy, SanitizerWriter, SourceAttributeScanner, defaultSanitizeRemovedWithContent } from './sanitize.ts';
import { clearTags } from './text.ts';
import { clearTagsLineBreaks } from './textlines.ts';
import { documentJsonLd } from './jsonld.ts';
import { JsonObject, type JsonValue } from './json.ts';
import type { HtmlDocument, HtmlNode } from './document.ts';

/** Parses HTML into a document (given by document.ts, which this module cannot import at load time). */
type Reparse = (html: string, url: string) => HtmlDocument;

/**
 * The main content of a page, as `article()` found it: the text of the article without the menus, sidebars,
 * comments, ads and footers around it, and what the page says about it (title, author, date, site, image).
 *
 * @example
 * const article = parse(html, url).article();
 * if (article !== null) {
 *   console.log(article.title);
 *   console.log(article.markdown); // the article for a language model
 * }
 */
export class ReadableArticle {
  /**
   * The title: from the page's metadata (JSON-LD, Open Graph, Twitter, Dublin Core), otherwise its `<title>` without
   * the site name, or its only `<h1>`. Null when the page has none.
   */
  readonly title: string | null;
  /** The author: from the metadata, otherwise from a byline in the page ("By John Smith"). Null when not found. */
  readonly byline: string | null;
  /** A short description: from the metadata, otherwise the first paragraph of the article. */
  readonly excerpt: string | null;
  /** The name of the site (`og:site_name`, the publisher in JSON-LD). Null when not found. */
  readonly siteName: string | null;
  /**
   * The publication time as the page gives it (`datePublished`, `article:published_time`), usually ISO 8601:
   * `new Date(publishedTime)` reads it. Null when not found.
   */
  readonly publishedTime: string | null;
  /** The main image (`og:image`, `twitter:image`, the image in JSON-LD), absolute when the page has a URL. Null when not found. */
  readonly image: string | null;
  /** The language of the page (`<html lang>`). Null when not given. */
  readonly language: string | null;
  /**
   * The article as clean HTML: paragraphs, headings, lists, tables, links, images, quotes and code, without scripts,
   * styles, classes, ids, forms and the parts that are not the article. Links and images are absolute when the page
   * has a URL. It is safe to show: it is written by the sanitizer (`sanitize()`).
   */
  readonly content: string;

  private readonly pageUrl: string;
  private readonly reparse: Reparse;
  private text: string | null = null;
  private md: string | null = null;

  /** @internal */
  constructor(content: string, pageUrl: string, reparse: Reparse, fields: ArticleFields) {
    this.content = content;
    this.pageUrl = pageUrl;
    this.reparse = reparse;
    this.title = fields.title;
    this.byline = fields.byline;
    this.excerpt = fields.excerpt;
    this.siteName = fields.siteName;
    this.publishedTime = fields.publishedTime;
    this.image = fields.image;
    this.language = fields.language;
  }

  /** The text of the article, with its paragraphs and lines (joined with "\n"). */
  get textContent(): string {
    return (this.text ??= clearTagsLineBreaks(this.content));
  }

  /** The article as Markdown: headings, lists, links, images, tables, code blocks and quotes. */
  get markdown(): string {
    return (this.md ??= this.content === '' ? '' : this.reparse(this.content, this.pageUrl).markdown());
  }

  /** The length of `textContent` (UTF-16 code units). */
  get length(): number {
    return this.textContent.length;
  }
}

interface ArticleFields {
  title: string | null;
  byline: string | null;
  excerpt: string | null;
  siteName: string | null;
  publishedTime: string | null;
  image: string | null;
  language: string | null;
}

/** What the page says about its article: JSON-LD first, then the meta tags. */
interface ArticleMetadata {
  title: string | null;
  byline: string | null;
  excerpt: string | null;
  siteName: string | null;
  publishedTime: string | null;
  image: string | null;
}

const emptyMetadata = (): ArticleMetadata => ({ title: null, byline: null, excerpt: null, siteName: null, publishedTime: null, image: null });

const flagStripUnlikelys = 1;
const flagWeightClasses = 2;
const flagCleanConditionally = 4;
const charThreshold = 500;
const topCandidates = 5;

// A byline, a title heading, an ad label are short: an element with more markup than this is none of them, and its
// text is not read (on deeply nested markup reading it for every element would take quadratic time).
const shortElementChars = 4096;

// _attributes
const hidden = 1;
const unlikelyRole = 2;
const authorMark = 4;
const hashLink = 8;
const presentation = 16;
const itempropName = 32;
const modalDialog = 64;
// _tableHints
const notDataTable = 1;
const hasSummary = 2;
// _ancestors: the tag of an element is in a <table>, in <code> / <pre>, in a <figure>
const inTable = 1;
const inCode = 2;
const inFigure = 4;

/** @internal The article of the document (see HtmlDocument.article). */
export function documentArticle(document: HtmlDocument, reparse: Reparse): ReadableArticle | null {
  if (document.nodes.length === 0) return null;
  return new ArticleExtractor(document, reparse).run();
}

/** @internal Readability's isProbablyReaderable: enough shown paragraphs of text outside the parts that look like sidebars. */
export function documentIsProbablyReadable(document: HtmlDocument, minContentLength: number, minScore: number): boolean {
  const re = patterns();
  const data = document.nodes;
  const count = data.length;
  const withBr = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const node = data[i];
    if (node.key === Tag.Br && node.parentIndex >= 0 && data[node.parentIndex].key === Tag.Div) withBr[node.parentIndex] = 1;
  }

  let score = 0;
  // The text of each candidate is read from its own markup: paragraphs nested in each other would read the same
  // text again and again. Past this many chars read the page counts as not readable.
  let budget = 4 * document.source.length + 65536;
  for (let i = 0; i < count; i++) {
    const node = data[i];
    const key = node.key;
    if (!(key === Tag.P || key === Tag.Pre || key === Tag.Article || withBr[i] === 1)) continue;

    if (hasAttributeNamed(document, node, 'hidden')) continue;
    if (equalFold(trimSpace(node.attr('aria-hidden')), 'true') && node.attr('class').indexOf('fallback-image') < 0) continue;
    if (re.hiddenStyle.test(node.attr('style'))) continue;

    const match = node.attr('class') + ' ' + node.attr('id');
    if (re.unlikely.test(match) && !re.maybeCandidate.test(match)) continue;

    if (key === Tag.P) {
      let inItem = false;
      for (let a = node.parentIndex; a >= 0 && !inItem; a = data[a].parentIndex) inItem = data[a].key === Tag.Li;
      if (inItem) continue;
    }

    // textContent.trim(): the whitespace inside counts
    budget -= node.end - node.start;
    if (budget < 0) return false;
    const length = rawTextLength(document, i);
    if (length < minContentLength) continue;

    score += Math.sqrt(length - minContentLength);
    if (score > minScore) return true;
  }
  return false;
}

function openEndOf(node: HtmlNode): number {
  return node.innerStart > 0 && node.innerEnd > 0 ? node.innerStart - 1 : node.end;
}

function hasAttributeNamed(document: HtmlDocument, node: HtmlNode, name: string): boolean {
  const source = document.source;
  const scanner = new SourceAttributeScanner(source, node.start, openEndOf(node));
  while (scanner.next()) {
    if (equalsAsciiFold(source, scanner.nameStart, scanner.nameEnd, name)) return true;
  }
  return false;
}

/** Whether s[start..end) equals name (lower-case ASCII), ignoring case as OrdinalIgnoreCase does. */
function equalsAsciiFold(s: string, start: number, end: number, name: string): boolean {
  if (end - start !== name.length) return false;
  for (let k = 0; k < name.length; k++) {
    let c = s.charCodeAt(start + k);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== name.charCodeAt(k)) return false;
  }
  return true;
}

function isElement(n: HtmlNode): boolean {
  if (n.key >= 0) return n.key !== Tag.Comment && n.key !== Tag.Doctype && n.key !== Tag.XmlDeclaration;
  const c = n.custom;
  return c !== '' && c[0] !== '!' && c[0] !== '?';
}

function decodeValue(raw: string): string {
  return needsDecoding(raw) ? decode(raw, true) : raw;
}

/** char.IsWhiteSpace for a string: empty or only whitespace. */
function isNullOrWhiteSpace(s: string | null | undefined): boolean {
  if (s === null || s === undefined) return true;
  for (let i = 0; i < s.length; i++) if (!isUnicodeSpace(s.charCodeAt(i))) return false;
  return true;
}

/** ToLowerInvariant: the simple lower case of each UTF-16 char (no context, one char for one). */
function lowerInvariant(s: string): string {
  let ascii = true;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) return s.toLowerCase();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const l = c.toLowerCase();
    out += l.length === 1 ? l : c;
  }
  return out;
}

/** The char of the character reference at s[i] ('&') in s[..to), and the position of its last char; '&' when there is none. */
let decodedEnd = 0;
function decodeAt(s: string, i: number, to: number): number {
  const [consumed, decoded] = decodeReference(to === s.length ? s : s.slice(0, to), i + 1);
  if (consumed === 0) {
    decodedEnd = i;
    return 38;
  }
  decodedEnd = i + consumed;
  return decoded.charCodeAt(0);
}

/**
 * The length of the text of an element as the DOM's textContent.trim() gives it: every char counts, whitespace too,
 * a character reference as one; scripts, styles and comments give nothing.
 */
function rawTextLength(document: HtmlDocument, index: number): number {
  const data = document.nodes;
  const count = data.length;
  const node = data[index];
  if (node.innerStart <= 0 || node.innerEnd <= 0) return 0;

  const source = document.source;
  const end = Math.min(node.innerEnd + 1, source.length);
  let n = 0;
  let first = -1;
  let last = 0;
  let pos = node.innerStart;

  const countText = (from: number, to: number): void => {
    for (let i = from; i < to; i++) {
      let c = source.charCodeAt(i);
      if (c === 60 && isMarkupStart(source, i, to)) {
        const close = source.indexOf('>', i + 1);
        if (close < 0 || close >= to) return;
        i = close;
        continue;
      }
      if (c === 38) {
        c = decodeAt(source, i, to);
        i = decodedEnd;
      }
      if (!isUnicodeSpace(c)) {
        if (first < 0) first = n;
        last = n + 1;
      }
      n++;
    }
  };

  for (let k = index + 1; k < count; k++) {
    const child = data[k];
    if (child.start >= end) break;
    if (child.start > pos) countText(pos, child.start);

    const hiddenChild = !isElement(child) || child.key === Tag.Script || child.key === Tag.Style || child.key === Tag.Noscript || child.key === Tag.Template;
    if (hiddenChild) {
      pos = Math.max(pos, child.end + 1);
      const childEnd = child.end;
      while (k + 1 < count && data[k + 1].start <= childEnd) k++;
    } else {
      pos = Math.max(pos, child.innerStart > 0 && child.innerEnd > 0 ? child.innerStart : child.end + 1);
    }
  }
  if (end > pos) countText(pos, end);
  return first < 0 ? 0 : last - first;
}

// ----- the counts of one attempt, per tag -----

class Stats {
  own: Int32Array; text: Int32Array; commas: Int32Array; link: Int32Array; // link: the text of links, a "#" link counted at 0.3
  inlineText: Int32Array; inlineCommas: Int32Array; inlineLink: Int32Array; // the text that no block inside the element holds
  p: Int32Array; img: Int32Array; li: Int32Array; input: Int32Array; embed: Int32Array;
  tr: Int32Array; td: Int32Array; th: Int32Array; tables: Int32Array;
  headingText: Int32Array; listText: Int32Array; textishText: Int32Array;
  words: Int32Array; // non-whitespace chars of the element's own text
  allWords: Int32Array; // the same of all its text
  elements: Int32Array; // child elements that are not left out
  maxCells: Int32Array; // the most cells of a row in it
  blockInside: Uint8Array; anyBlock: Uint8Array; dataHints: Uint8Array; video: Uint8Array; dataTableInside: Uint8Array;
  reached: Uint8Array; // an element the pass went through (not inside a left-out one)

  constructor(n: number) {
    this.own = new Int32Array(n); this.text = new Int32Array(n); this.commas = new Int32Array(n); this.link = new Int32Array(n);
    this.inlineText = new Int32Array(n); this.inlineCommas = new Int32Array(n); this.inlineLink = new Int32Array(n);
    this.p = new Int32Array(n); this.img = new Int32Array(n); this.li = new Int32Array(n); this.input = new Int32Array(n);
    this.embed = new Int32Array(n); this.tr = new Int32Array(n); this.td = new Int32Array(n); this.th = new Int32Array(n);
    this.tables = new Int32Array(n); this.headingText = new Int32Array(n); this.listText = new Int32Array(n);
    this.textishText = new Int32Array(n); this.words = new Int32Array(n); this.allWords = new Int32Array(n);
    this.elements = new Int32Array(n); this.maxCells = new Int32Array(n);
    this.blockInside = new Uint8Array(n); this.anyBlock = new Uint8Array(n); this.dataHints = new Uint8Array(n);
    this.video = new Uint8Array(n); this.dataTableInside = new Uint8Array(n); this.reached = new Uint8Array(n);
  }

  linkDensity(i: number): number {
    const text = this.text[i];
    return text === 0 ? 0 : this.link[i] / text;
  }
}

interface Attempt {
  content: string;
  textLength: number;
  byline: string | null;
}

function tagFlags(...tags: number[]): Uint8Array {
  const flags = new Uint8Array(tagCount);
  for (const t of tags) flags[t] = 1;
  return flags;
}

const removedTags = tagFlags(
  Tag.Script, Tag.Style, Tag.Noscript, Tag.Template, Tag.Title, Tag.Meta, Tag.Link,
  Tag.Base, Tag.Svg, Tag.Iframe, Tag.Object, Tag.Embed, Tag.Applet,
  Tag.Canvas, Tag.Audio, Tag.Video, Tag.Button, Tag.Select, Tag.Textarea, Tag.Input,
  Tag.Option, Tag.Optgroup, Tag.Datalist, Tag.Dialog,
  Tag.Frameset, Tag.Frame, Tag.Noembed, Tag.Noframes, Tag.Param, Tag.Source,
  Tag.Track, Tag.Map, Tag.Area);

// The tags whose presence makes a div a container rather than a paragraph (Readability's DIV_TO_P_ELEMS).
const divToPTags = tagFlags(Tag.Blockquote, Tag.Dl, Tag.Div, Tag.Img, Tag.Ol, Tag.P, Tag.Pre, Tag.Table, Tag.Ul);

// The tags that end a run of loose text in a div.
const blockTags = tagFlags(
  Tag.Address, Tag.Article, Tag.Aside, Tag.Blockquote, Tag.Details, Tag.Dialog, Tag.Dd,
  Tag.Div, Tag.Dl, Tag.Dt, Tag.Fieldset, Tag.Figcaption, Tag.Figure, Tag.Footer,
  Tag.Form, Tag.H1, Tag.H2, Tag.H3, Tag.H4, Tag.H5, Tag.H6, Tag.Header,
  Tag.Hgroup, Tag.Hr, Tag.Li, Tag.Main, Tag.Nav, Tag.Ol, Tag.P, Tag.Pre,
  Tag.Section, Tag.Table, Tag.Ul, Tag.Tr, Tag.Td, Tag.Th, Tag.Tbody, Tag.Thead,
  Tag.Tfoot, Tag.Caption, Tag.Img, Tag.Body, Tag.Html);

// Readability's "textish" tags of _getTextDensity: span, li, td and DIV_TO_P_ELEMS.
const textishTags = tagFlags(
  Tag.Span, Tag.Li, Tag.Td, Tag.Blockquote, Tag.Dl, Tag.Div, Tag.Img, Tag.Ol, Tag.P, Tag.Pre, Tag.Table, Tag.Ul);

// the parts of an article that are kept under their own name (others are written as a div)
const commonTags = tagFlags(
  Tag.Div, Tag.Article, Tag.Section, Tag.P, Tag.Ol, Tag.Ul, Tag.Pre, Tag.Blockquote, Tag.Table, Tag.Figure, Tag.Main,
  Tag.H1, Tag.H2, Tag.H3, Tag.H4, Tag.H5, Tag.H6, Tag.Body, Tag.Html);

const unlikelyRoles = ['menu', 'menubar', 'complementary', 'navigation', 'alert', 'alertdialog', 'dialog'];

const commaChars = ',،﹐︐︑⹁⸴⸲，';

const articleTypes = new Set([
  'Article', 'AdvertiserContentArticle', 'NewsArticle', 'AnalysisNewsArticle', 'AskPublicNewsArticle',
  'BackgroundNewsArticle', 'OpinionNewsArticle', 'ReportageNewsArticle', 'ReviewNewsArticle', 'Report',
  'SatiricalArticle', 'ScholarlyArticle', 'MedicalScholarlyArticle', 'SocialMediaPosting', 'BlogPosting',
  'LiveBlogPosting', 'DiscussionForumPosting', 'TechArticle', 'APIReference', 'Recipe', 'HowTo',
]);

/** What the article keeps: the tags and attributes of content, no classes, ids or styles. */
let contentPolicy: SanitizerPolicy | null = null;

function articlePolicy(): SanitizerPolicy {
  if (contentPolicy !== null) return contentPolicy;
  const options = new SanitizeOptions({
    // the text of a formula stays, as text
    removedWithContent: defaultSanitizeRemovedWithContent.filter((t) => t !== 'math'),
    allowedTags: [
      'a', 'abbr', 'address', 'article', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br', 'caption', 'center', 'cite',
      'code', 'col', 'colgroup', 'data', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption',
      'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark',
      'ol', 'p', 'picture', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section', 'small', 'source', 'span',
      'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr',
      'tt', 'u', 'ul', 'var', 'wbr',
    ],
    allowedAttributes: [
      'abbr', 'alt', 'cite', 'colspan', 'datetime', 'dir', 'headers', 'height', 'href', 'lang', 'open', 'reversed',
      'rowspan', 'scope', 'sizes', 'span', 'src', 'srcset', 'start', 'title', 'type', 'value', 'width',
    ],
  });
  const policy = new SanitizerPolicy(options);
  policy.lazyImages = true;
  return (contentPolicy = policy);
}

// ----- Readability's patterns, as .NET reads them (RegexOptions.IgnoreCase | CultureInvariant) -----
//
// JavaScript is told the .NET classes: \s is char.IsWhiteSpace, \w the letters, non-spacing marks, decimal digits
// and connector punctuation of each UTF-16 char (a surrogate is none), '.' any char but \n, '$' the end or before a
// final \n. Without the 'u' flag a JavaScript 'i' takes no non-ASCII char for an ASCII letter, as .NET, but for the
// Kelvin sign, which .NET takes for 'k' (written out where a 'k' is).

const spaceClass = '\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';

/** The UTF-16 chars of \w in .NET, as a class body: [\p{L}\p{Mn}\p{Nd}\p{Pc}] of the BMP. */
function wordClass(): string {
  const word = /[\p{L}\p{Mn}\p{Nd}\p{Pc}]/u;
  let out = '';
  const hex = (c: number) => '\\u' + c.toString(16).padStart(4, '0');
  for (let c = 0; c < 0x10000; ) {
    if (c >= 0xd800 && c <= 0xdfff) {
      c = 0xe000;
      continue;
    }
    if (!word.test(String.fromCharCode(c))) {
      c++;
      continue;
    }
    let e = c;
    while (e + 1 < 0x10000 && !(e + 1 >= 0xd800 && e + 1 <= 0xdfff) && word.test(String.fromCharCode(e + 1))) e++;
    out += e === c ? hex(c) : hex(c) + '-' + hex(e);
    c = e + 1;
  }
  return out;
}

interface Patterns {
  unlikely: RegExp; maybeCandidate: RegExp; positive: RegExp; negative: RegExp; byline: RegExp; share: RegExp;
  hiddenStyle: RegExp; videos: RegExp; adWords: RegExp; loadingWords: RegExp; words: RegExp;
  metaProperty: RegExp; metaName: RegExp; spaces: RegExp; separator: RegExp; hierarchical: RegExp;
  beforeLastSeparator: RegExp; afterFirstSeparator: RegExp; separatorChars: RegExp;
}

let compiled: Patterns | null = null;

function patterns(): Patterns {
  if (compiled !== null) return compiled;
  const s = spaceClass;
  const w = wordClass();
  const end = '(?=\\n?$)';
  const sep = '\\|\\-–—\\\\\\/>»';
  compiled = {
    unlikely: /-ad-|ai2html|banner|breadcrumbs|combx|comment|community|cover-wrap|disqus|extra|footer|gdpr|header|legends|menu|related|remark|replies|rss|shoutbox|sidebar|s[kK]yscraper|social|sponsor|supplemental|ad-break|agegate|pagination|pager|popup|yom-remote/i,
    maybeCandidate: /and|article|body|column|content|main|mathjax|shadow/i,
    positive: /article|body|content|entry|hentry|h-entry|main|page|pagination|post|text|blog|story/i,
    negative: new RegExp('-ad-|hidden|^hid' + end + '| hid' + end + '| hid |^hid |banner|combx|comment|com-|contact|footer|gdpr|masthead|media|meta|outbrain|promo|related|scroll|share|shoutbox|sidebar|s[k\\u212a]yscraper|sponsor|shopping|tags|widget', 'i'),
    byline: /byline|author|dateline|writtenby|p-author/i,
    share: new RegExp('(?:(?<![' + w + '\\u200c\\u200d])|_)(?:share|sharedaddy)(?:(?![' + w + '\\u200c\\u200d])|_)', 'i'),
    hiddenStyle: new RegExp('display[' + s + ']*:[' + s + ']*none|visibility[' + s + ']*:[' + s + ']*hidden', 'i'),
    videos: /\/\/(www\.)?((dailymotion|youtube|youtube-nocookie|player\.vimeo|v\.qq|bilibili|live[^\n]bilibili)\.com|(archive|upload\.wikimedia)\.org|player\.twitch\.tv)/i,
    adWords: new RegExp('^(ad(vertising|vertisement)?|pub(licité)?|werb(ung)?|广告|Реклама|Anuncio)' + end, 'i'),
    loadingWords: new RegExp('^((loading|正在加载|Загрузка|chargement|cargando)(…|\\.\\.\\.)?)' + end, 'i'),
    words: new RegExp('[^' + w + ']+', 'g'),
    metaProperty: new RegExp('[' + s + ']*(article|dc|dcterm|og|twitter)[' + s + ']*:[' + s + ']*(author|creator|description|published_time|title|site_name|image|image:src|image:url|image:secure_url)(?![' + w + ':.\\-])[' + s + ']*', 'gi'),
    metaName: new RegExp('^[' + s + ']*(?:(dc|dcterm|og|twitter|parsely|weibo:(article|webpage))[' + s + ']*[\\-\\.:][' + s + ']*)?(author|creator|pub-date|description|title|site_name|date|image|image:src)[' + s + ']*' + end, 'i'),
    spaces: new RegExp('[' + s + ']+', 'g'),
    separator: new RegExp(' [' + sep + '] '),
    hierarchical: / [\\\/>»] /,
    beforeLastSeparator: new RegExp('([^\\n]*)[' + sep + '] [^\\n]*', 'g'),
    afterFirstSeparator: new RegExp('[^' + sep + ']*[' + sep + ']([^\\n]*)', 'g'),
    separatorChars: new RegExp('[' + sep + ']+', 'g'),
  };
  return compiled;
}

/** Regex.Split(text, @"\W+") without the empty parts. */
function wordsOf(re: Patterns, text: string): string[] {
  return text.split(re.words).filter((t) => t.length > 0);
}

/** How much of b is in a, by words: 1 when every word of b is in a. */
function textSimilarity(re: Patterns, a: string, b: string): number {
  const tokensA = new Set(wordsOf(re, lowerInvariant(a)));
  const tokensB = wordsOf(re, lowerInvariant(b));
  if (tokensA.size === 0 || tokensB.length === 0) return 0;
  const unique = tokensB.filter((t) => !tokensA.has(t));
  const distance = unique.join(' ').length / tokensB.join(' ').length;
  return 1 - distance;
}

function wordCount(re: Patterns, text: string): number {
  return trimSpace(text).split(re.spaces).filter((w) => w.length > 0).length;
}

function nullIfEmpty(value: string | null): string | null {
  if (value === null) return null;
  value = trimSpace(value);
  return value.length === 0 ? null : value;
}

class ArticleExtractor {
  private readonly document: HtmlDocument;
  private readonly reparse: Reparse;
  private readonly data: readonly HtmlNode[];
  private readonly count: number;
  private readonly source: string;
  private readonly re: Patterns;

  // read once from the attributes
  private readonly cls: (string | null)[];
  private readonly id: (string | null)[];
  private readonly attributes: Uint8Array;
  private readonly tableHints: Uint8Array;
  private readonly ancestors: Uint8Array;

  private metadata: ArticleMetadata = emptyMetadata();
  private dataTables: Uint8Array | null = null; // of the current attempt
  private pageByline: string | null = null; // the byline found in the page by the first attempt that found one

  constructor(document: HtmlDocument, reparse: Reparse) {
    this.document = document;
    this.reparse = reparse;
    this.data = document.nodes;
    this.count = this.data.length;
    this.source = document.source;
    this.re = patterns();
    this.cls = new Array<string | null>(this.count).fill(null);
    this.id = new Array<string | null>(this.count).fill(null);
    this.attributes = new Uint8Array(this.count);
    this.ancestors = new Uint8Array(this.count);
    this.tableHints = new Uint8Array(this.count);
    this.readAttributes();
  }

  run(): ReadableArticle | null {
    this.metadata = this.readMetadata();
    const title = this.metadata.title ?? this.articleTitle();

    let best: Attempt | null = null;
    let flags = flagStripUnlikelys | flagWeightClasses | flagCleanConditionally;
    for (;;) {
      const attempt = this.grab(flags, title);
      if (best === null || attempt.textLength > best.textLength) best = attempt;
      if (attempt.textLength >= charThreshold) break;

      if ((flags & flagStripUnlikelys) !== 0) flags &= ~flagStripUnlikelys;
      else if ((flags & flagWeightClasses) !== 0) flags &= ~flagWeightClasses;
      else if ((flags & flagCleanConditionally) !== 0) flags &= ~flagCleanConditionally;
      else break;
    }

    if (best.textLength === 0) return null;

    let excerpt = this.metadata.excerpt;
    if (isNullOrWhiteSpace(excerpt)) {
      excerpt = null;
      const doc = this.reparse(best.content, '');
      for (const n of doc.nodes) {
        if (n.key === Tag.P) {
          excerpt = n.text();
          break;
        }
      }
    }

    return new ReadableArticle(best.content, this.document.url, this.reparse, {
      title: nullIfEmpty(title),
      byline: nullIfEmpty(this.metadata.byline ?? this.pageByline),
      excerpt: nullIfEmpty(excerpt),
      siteName: nullIfEmpty(this.metadata.siteName),
      publishedTime: nullIfEmpty(this.metadata.publishedTime),
      image: nullIfEmpty(this.metadata.image),
      language: nullIfEmpty(this.language()),
    });
  }

  private grab(flags: number, title: string | null): Attempt {
    const attempt: Attempt = { content: '', textLength: 0, byline: null };
    const excluded = this.exclude(flags, title, attempt);
    const stats = this.countText(excluded);

    const top = this.topCandidate(flags, stats);
    const siblings = top >= 0 ? this.siblings(top, stats) : this.fallback(stats);

    const clean = this.clean(flags, excluded, stats);

    // Readability's renames: a div with no blocks in it is a paragraph, an h1 in the article an h2, and a part of the
    // article that is not a common block (a td, a form, a span) a div.
    const renames = new Array<string | null>(this.count).fill(null);
    for (let i = 0; i < this.count; i++) {
      if (stats.reached[i] === 0) continue;
      const key = this.data[i].key;
      if (key === Tag.Div && stats.anyBlock[i] === 0) renames[i] = 'p';
      else if (key === Tag.H1) renames[i] = 'h2';
    }
    for (const s of siblings) {
      const key = this.data[s].key;
      if (!(key >= 0 && commonTags[key] === 1)) renames[s] = 'div';
    }

    const writer = new SanitizerWriter(this.document, articlePolicy());
    for (const s of siblings) {
      if (clean[s] === 1) continue;
      const node = this.data[s];
      writer.write(s, node.start, node.end, clean, renames);
    }
    attempt.content = writer.toString();
    attempt.textLength = clearTags(attempt.content).length;
    return attempt;
  }

  // ----- the attributes -----

  private readAttributes(): void {
    const source = this.source;
    const data = this.data;
    for (let i = 0; i < this.count; i++) {
      const node = data[i];
      const parent = node.parentIndex;
      let inherited = parent >= 0 ? this.ancestors[parent] : 0;
      const pk = parent >= 0 ? data[parent].key : -1;
      if (pk === Tag.Table) inherited |= inTable;
      if (pk === Tag.Code || pk === Tag.Pre) inherited |= inCode;
      if (pk === Tag.Figure) inherited |= inFigure;
      this.ancestors[i] = inherited;

      if (!isElement(node)) continue;

      const scanner = new SourceAttributeScanner(source, node.start, openEndOf(node));
      let flags = 0;
      let modal = false;
      let dialog = false;
      while (scanner.next()) {
        const ns = scanner.nameStart;
        const ne = scanner.nameEnd;
        const len = ne - ns;
        // the name, by its length first: most attributes are none of these
        let name = -1;
        switch (len) {
          case 2: if (equalsAsciiFold(source, ns, ne, 'id')) name = 1; break;
          case 3: if (equalsAsciiFold(source, ns, ne, 'rel')) name = 9; break;
          case 4:
            if (equalsAsciiFold(source, ns, ne, 'href')) name = 11;
            else if (equalsAsciiFold(source, ns, ne, 'role')) name = 5;
            break;
          case 5:
            if (equalsAsciiFold(source, ns, ne, 'class')) name = 0;
            else if (equalsAsciiFold(source, ns, ne, 'style')) name = 4;
            break;
          case 6: if (equalsAsciiFold(source, ns, ne, 'hidden')) name = 2; break;
          case 7: if (equalsAsciiFold(source, ns, ne, 'summary')) name = 7; break;
          case 8: if (equalsAsciiFold(source, ns, ne, 'itemprop')) name = 10; break;
          case 9: if (equalsAsciiFold(source, ns, ne, 'datatable')) name = 8; break;
          case 10: if (equalsAsciiFold(source, ns, ne, 'aria-modal')) name = 6; break;
          case 11: if (equalsAsciiFold(source, ns, ne, 'aria-hidden')) name = 3; break;
        }
        if (name < 0) continue;
        const value = scanner.valueStart >= 0 ? source.slice(scanner.valueStart, scanner.valueEnd) : '';
        switch (name) {
          case 0:
            if (this.cls[i] === null) this.cls[i] = decodeValue(value);
            break;
          case 1:
            if (this.id[i] === null) this.id[i] = decodeValue(value);
            break;
          case 2:
            flags |= hidden;
            break;
          case 3:
            if (equalFold(trimSpace(value), 'true')) flags |= hidden;
            break;
          case 4:
            if (this.re.hiddenStyle.test(decodeValue(value))) flags |= hidden;
            break;
          case 5: {
            const role = trimSpace(value);
            for (const unlikely of unlikelyRoles) {
              if (equalFold(role, unlikely)) flags |= unlikelyRole;
            }
            if (equalFold(role, 'presentation')) flags |= presentation;
            if (equalFold(role, 'dialog')) dialog = true;
            break;
          }
          case 6:
            modal = equalFold(trimSpace(value), 'true');
            break;
          case 7:
            if (trimSpace(value) !== '') this.tableHints[i] |= hasSummary;
            break;
          case 8:
            if (trimSpace(value) === '0') this.tableHints[i] |= notDataTable;
            break;
          case 9:
            if (equalFold(trimSpace(value), 'author')) flags |= authorMark;
            break;
          case 10:
            if (indexFold(value, 'author') >= 0) flags |= authorMark;
            if (indexFold(value, 'name') >= 0) flags |= itempropName;
            break;
          case 11: {
            let k = 0;
            while (k < value.length && isUnicodeSpace(value.charCodeAt(k))) k++;
            if (value.charCodeAt(k) === 35) flags |= hashLink;
            break;
          }
        }
      }
      if (modal && dialog) flags |= modalDialog;
      this.attributes[i] = flags;
    }
  }

  private matchString(i: number): string {
    const c = this.cls[i];
    const id = this.id[i];
    return c === null ? id ?? '' : id === null ? c : c + ' ' + id;
  }

  private classWeight(i: number, flags: number): number {
    if ((flags & flagWeightClasses) === 0) return 0;

    let weight = 0;
    const c = this.cls[i];
    if (c !== null && c.length > 0) {
      if (this.re.negative.test(c)) weight -= 25;
      if (this.re.positive.test(c)) weight += 25;
    }
    const id = this.id[i];
    if (id !== null && id.length > 0) {
      if (this.re.negative.test(id)) weight -= 25;
      if (this.re.positive.test(id)) weight += 25;
    }
    return weight;
  }

  // ----- what is left out -----

  /** The tags left out of this attempt, with what is inside them; the byline found in the page, if it is used. */
  private exclude(flags: number, title: string | null, attempt: Attempt): Uint8Array {
    const data = this.data;
    const count = this.count;
    const excluded = new Uint8Array(count);
    const strip = (flags & flagStripUnlikelys) !== 0;
    let lookForByline = this.metadata.byline === null && this.pageByline === null;
    let lookForTitle = title !== null && title !== '';
    attempt.byline = null;

    for (let i = 0; i < count; i++) {
      const node = data[i];
      const parent = node.parentIndex;
      if ((parent >= 0 && excluded[parent] === 1) || !isElement(node)) {
        excluded[i] = 1;
        continue;
      }

      const key = node.key;
      const attributes = this.attributes[i];
      if ((key >= 0 && removedTags[key] === 1) || (attributes & hidden) !== 0) {
        excluded[i] = 1;
        continue;
      }
      if ((attributes & modalDialog) !== 0) {
        excluded[i] = 1;
        continue;
      }
      if (key === Tag.Html || key === Tag.Head) continue;

      if (lookForByline && node.end - node.start <= shortElementChars
        && ((attributes & authorMark) !== 0 || ((this.cls[i] !== null || this.id[i] !== null) && this.re.byline.test(this.matchString(i))))) {
        // Readability measures textContent with its whitespace, only trimmed: a block laid out over many indented
        // lines is no byline
        const rawLength = rawTextLength(this.document, i);
        let text = rawLength > 0 && rawLength < 100 ? node.text() : null;
        if (text !== null && text !== '') {
          // a part of it marked as the name is the more exact byline
          const end = node.end;
          for (let k = i + 1; k < count && data[k].start <= end; k++) {
            if ((this.attributes[k] & itempropName) !== 0) {
              const itemName = data[k].text();
              if (itemName.length > 0) {
                text = itemName;
                break;
              }
            }
          }
          attempt.byline = text;
          this.pageByline = text; // found once: Readability keeps it for the next attempts
          lookForByline = false;
          excluded[i] = 1;
          continue;
        }
      }

      if (lookForTitle && (key === Tag.H1 || key === Tag.H2) && node.end - node.start <= shortElementChars) {
        const heading = node.text();
        if (heading !== '' && textSimilarity(this.re, title!, heading) > 0.75) {
          lookForTitle = false;
          excluded[i] = 1;
          continue;
        }
      }

      if (strip && key !== Tag.Body) {
        if ((attributes & unlikelyRole) !== 0) {
          excluded[i] = 1;
          continue;
        }

        if (key !== Tag.A && (this.ancestors[i] & (inTable | inCode)) === 0 && (this.cls[i] !== null || this.id[i] !== null)) {
          const match = this.matchString(i);
          if (this.re.unlikely.test(match) && !this.re.maybeCandidate.test(match)) {
            excluded[i] = 1;
            continue;
          }
        }
      }
    }
    return excluded;
  }

  // ----- the text -----

  /**
   * The text of every element that is not left out, counted in one pass: each piece of text between two tags
   * belongs to the innermost element open there, and then to all its ancestors.
   */
  private countText(excluded: Uint8Array): Stats {
    const data = this.data;
    const count = this.count;
    const stats = new Stats(count);
    let stack = new Int32Array(64);
    let top = 0;
    let pos = 0;

    for (let i = 0; i < count; i++) {
      const node = data[i];
      const tagStart = node.start;

      while (top > 0 && data[stack[top - 1]].end < tagStart) {
        const open = stack[--top];
        const openNode = data[open];
        this.gap(pos, openNode.innerEnd + 1, stats, open);
        pos = Math.max(pos, openNode.end + 1);
      }
      if (top > 0) this.gap(pos, tagStart, stats, stack[top - 1]);

      const container = node.innerStart > 0 && node.innerEnd > 0;
      pos = container ? node.innerStart : node.end + 1;

      if (excluded[i] === 1) {
        const key = node.key;
        if (top > 0 && isElement(node) && key >= 0) {
          const owner = stack[top - 1];
          if (key === Tag.Input || key === Tag.Select || key === Tag.Textarea || key === Tag.Button) stats.input[owner]++;
          else if (key === Tag.Iframe || key === Tag.Object || key === Tag.Embed) {
            if (this.isVideo(node)) stats.video[owner] = 1;
            else stats.embed[owner]++;
          }
        }

        const nodeEnd = node.end;
        pos = Math.max(pos, nodeEnd + 1);
        while (i + 1 < count && data[i + 1].start <= nodeEnd) i++;
        continue;
      }

      stats.reached[i] = 1;
      if (container && !(node.key >= 0 && voidTags[node.key] === 1)) {
        if (top === stack.length) {
          const bigger = new Int32Array(top * 2);
          bigger.set(stack);
          stack = bigger;
        }
        stack[top++] = i;
      }
    }

    while (top > 0) {
      const open = stack[--top];
      const openNode = data[open];
      this.gap(pos, openNode.innerEnd + 1, stats, open);
      pos = Math.max(pos, openNode.end + 1);
    }

    // From the last tag to the first: every element is done before its parent.
    const s = stats;
    for (let i = count - 1; i >= 0; i--) {
      if (s.reached[i] === 0) continue;

      const node = data[i];
      const key = node.key;
      s.text[i] += s.own[i];
      s.inlineText[i] += s.own[i];
      s.allWords[i] += s.words[i];
      if (key === Tag.A) s.link[i] = (this.attributes[i] & hashLink) !== 0 ? Math.trunc(s.text[i] * 0.3) : s.text[i];

      const p = node.parentIndex;
      if (p < 0 || s.reached[p] === 0) continue;

      s.text[p] += s.text[i];
      s.allWords[p] += s.allWords[i];
      s.commas[p] += s.commas[i];
      s.link[p] += s.link[i];
      s.p[p] += s.p[i] + (key === Tag.P ? 1 : 0);
      s.img[p] += s.img[i] + (key === Tag.Img ? 1 : 0);
      s.li[p] += s.li[i] + (key === Tag.Li ? 1 : 0);
      s.input[p] += s.input[i];
      s.embed[p] += s.embed[i];
      s.tr[p] += s.tr[i] + (key === Tag.Tr ? 1 : 0);
      s.td[p] += s.td[i] + (key === Tag.Td ? 1 : 0);
      s.th[p] += s.th[i] + (key === Tag.Th ? 1 : 0);
      s.tables[p] += s.tables[i] + (key === Tag.Table ? 1 : 0);
      if (s.dataHints[i] === 1 || key === Tag.Thead || key === Tag.Tfoot || key === Tag.Colgroup || key === Tag.Col || key === Tag.Th
        || (key === Tag.Caption && s.text[i] > 0)) s.dataHints[p] = 1;
      s.headingText[p] += s.headingText[i] + (key >= Tag.H1 && key <= Tag.H6 ? s.text[i] : 0);
      s.listText[p] += key === Tag.Ul || key === Tag.Ol ? s.text[i] : s.listText[i];
      s.textishText[p] += s.textishText[i] + (key >= 0 && textishTags[key] === 1 ? s.text[i] : 0);
      if (s.video[i] === 1) s.video[p] = 1;
      s.elements[p]++;
      s.maxCells[p] = Math.max(s.maxCells[p], key === Tag.Tr ? s.td[i] + s.th[i] : s.maxCells[i]);
      if (s.dataTableInside[i] === 1 || (key === Tag.Table && this.isDataTable(i, s))) s.dataTableInside[p] = 1;

      const block = key >= 0 && blockTags[key] === 1;
      if (s.blockInside[i] === 1 || (key >= 0 && divToPTags[key] === 1)) s.blockInside[p] = 1;
      if (s.anyBlock[i] === 1 || (key >= 0 && (blockTags[key] === 1 || divToPTags[key] === 1))) s.anyBlock[p] = 1;
      if (!block) {
        s.inlineText[p] += s.inlineText[i];
        s.inlineCommas[p] += s.inlineCommas[i];
        s.inlineLink[p] += key === Tag.A ? s.link[i] : s.inlineLink[i];
      }
    }
    return stats;
  }

  /** Counts the text of source[from..to): whitespace runs as one char, a character reference as one. */
  private gap(from: number, to: number, stats: Stats, owner: number): void {
    const source = this.source;
    if (to > source.length) to = source.length;
    if (to <= from) return;

    let length = 0;
    let commas = 0;
    let words = 0;
    let space = false;
    for (let i = from; i < to; i++) {
      let c = source.charCodeAt(i);
      if (c === 60 && isMarkupStart(source, i, to)) {
        const close = source.indexOf('>', i + 1);
        if (close < 0 || close >= to) break;
        i = close;
        continue;
      }
      if (c === 38) {
        c = decodeAt(source, i, to);
        i = decodedEnd;
      }
      if (c <= 32 ? c === 32 || (c >= 9 && c <= 13) : isUnicodeSpace(c)) {
        if (!space) length++;
        space = true;
        continue;
      }
      space = false;
      length++;
      words++;
      if (c === 44 || (c >= 0x60c && commaChars.indexOf(String.fromCharCode(c)) >= 0)) commas++;
    }
    stats.own[owner] += length;
    stats.words[owner] += words;
    stats.commas[owner] += commas;
    stats.inlineCommas[owner] += commas;
  }

  private isVideo(node: HtmlNode): boolean {
    const source = this.source;
    const scanner = new SourceAttributeScanner(source, node.start, openEndOf(node));
    while (scanner.next()) {
      if (scanner.valueStart >= 0 && this.re.videos.test(source.slice(scanner.valueStart, scanner.valueEnd))) return true;
    }
    if (node.key === Tag.Object && node.innerStart > 0 && node.innerEnd >= node.innerStart) {
      return this.re.videos.test(source.slice(node.innerStart, node.innerEnd + 1));
    }
    return false;
  }

  // ----- the candidates -----

  private score = new Float64Array(0);
  private initialized = new Uint8Array(0);

  private topCandidate(flags: number, stats: Stats): number {
    const data = this.data;
    const count = this.count;
    const score = (this.score = new Float64Array(count));
    const initialized = (this.initialized = new Uint8Array(count));
    const merged = new Uint8Array(count);

    for (let i = 0; i < count; i++) {
      if (stats.reached[i] === 0) continue;

      const node = data[i];
      const key = node.key;
      if (merged[i] === 1) continue;
      let paragraph = key === Tag.P || key === Tag.Pre || key === Tag.Td || key === Tag.Section
        || key === Tag.H2 || key === Tag.H3 || key === Tag.H4 || key === Tag.H5 || key === Tag.H6
        || (key === Tag.Div && stats.blockInside[i] === 0);

      // A div with only a <p> in it and no text of its own is that paragraph (Readability puts the p in its place).
      if (key === Tag.Div && stats.elements[i] === 1 && stats.words[i] === 0 && stats.linkDensity(i) < 0.25) {
        const only = this.onlyChild(i, stats);
        if (only >= 0 && data[only].key === Tag.P) {
          merged[only] = 1;
          paragraph = true;
        }
      }

      if (paragraph) {
        const text = stats.text[i];
        if (text >= 25 && node.parentIndex >= 0) {
          this.addScore(node.parentIndex, 1 + stats.commas[i] + 1 + Math.min(Math.trunc(text / 100), 3), flags);
        }
      } else if (key === Tag.Div && stats.inlineText[i] >= 25) {
        // the loose text of a div with blocks in it: Readability puts it in a <p> of its own
        this.addScore(i, 1 + stats.inlineCommas[i] + 1 + Math.min(Math.trunc(stats.inlineText[i] / 100), 3), flags);
      }
    }

    // the points of an element are lowered by the share of the text of its links
    const candidates: number[] = [];
    for (let i = 0; i < count; i++) {
      if (initialized[i] === 0) continue;
      score[i] *= 1 - stats.linkDensity(i);
      candidates.push(i);
    }
    if (candidates.length === 0) return -1;

    candidates.sort((a, b) => (score[b] > score[a] ? 1 : score[b] < score[a] ? -1 : a - b));
    let top = candidates[0];
    const topKey = data[top].key;
    if (topKey === Tag.Body || topKey === Tag.Html) return -1;

    // When three of the other good candidates are inside one ancestor of the best one, that ancestor is the article.
    const alternatives: number[] = [];
    for (let k = 1; k < Math.min(topCandidates, candidates.length); k++) {
      if (score[candidates[k]] / score[top] >= 0.75) alternatives.push(candidates[k]);
    }
    if (alternatives.length >= 3) {
      for (let ancestor = this.parent(top); ancestor >= 0 && !this.isBody(ancestor); ancestor = this.parent(ancestor)) {
        let inside = 0;
        for (const a of alternatives) {
          if (this.isAncestor(ancestor, a)) inside++;
        }
        if (inside >= 3) {
          top = ancestor;
          break;
        }
      }
    }
    if (initialized[top] === 0) this.initialize(top, flags);

    // Up the tree while the parent has more points; an ancestor with much less ends the search.
    let parentOfTop = this.parent(top);
    let lastScore = score[top];
    const threshold = lastScore / 3;
    while (parentOfTop >= 0 && !this.isBody(parentOfTop)) {
      if (initialized[parentOfTop] === 0) {
        parentOfTop = this.parent(parentOfTop);
        continue;
      }
      const parentScore = score[parentOfTop];
      if (parentScore < threshold) break;
      if (parentScore > lastScore) {
        top = parentOfTop;
        break;
      }
      lastScore = parentScore;
      parentOfTop = this.parent(parentOfTop);
    }

    // An only child is its parent's content.
    for (let parent = this.parent(top); parent >= 0 && !this.isBody(parent) && stats.elements[parent] === 1; parent = this.parent(top)) {
      top = parent;
    }
    if (initialized[top] === 0) this.initialize(top, flags);
    return top;
  }

  private addScore(start: number, points: number, flags: number): void {
    let ancestor = start;
    for (let level = 0; level < 5 && ancestor >= 0; level++, ancestor = this.parent(ancestor)) {
      // Readability skips the root element: its parent is the document
      if (this.data[ancestor].key === Tag.Html) continue;

      if (this.initialized[ancestor] === 0) this.initialize(ancestor, flags);
      const divider = level === 0 ? 1 : level === 1 ? 2 : level * 3;
      this.score[ancestor] += points / divider;
    }
  }

  private initialize(i: number, flags: number): void {
    this.initialized[i] = 1;
    let points: number;
    switch (this.data[i].key) {
      case Tag.Div:
        points = 5;
        break;
      case Tag.Pre: case Tag.Td: case Tag.Blockquote:
        points = 3;
        break;
      case Tag.Address: case Tag.Ol: case Tag.Ul: case Tag.Dl: case Tag.Dd: case Tag.Dt: case Tag.Li: case Tag.Form:
        points = -3;
        break;
      case Tag.H1: case Tag.H2: case Tag.H3: case Tag.H4: case Tag.H5: case Tag.H6: case Tag.Th:
        points = -5;
        break;
      default:
        points = 0;
    }
    this.score[i] = points + this.classWeight(i, flags);
  }

  private parent(i: number): number {
    return this.data[i].parentIndex;
  }

  private isBody(i: number): boolean {
    const key = this.data[i].key;
    return key === Tag.Body || key === Tag.Html;
  }

  private isAncestor(ancestor: number, i: number): boolean {
    for (let p = this.parent(i); p >= 0; p = this.parent(p)) {
      if (p === ancestor) return true;
    }
    return false;
  }

  private onlyChild(parent: number, stats: Stats): number {
    const end = this.data[parent].end;
    for (let i = parent + 1; i < this.count && this.data[i].start <= end; i++) {
      if (this.data[i].parentIndex === parent && stats.reached[i] === 1) return i;
    }
    return -1;
  }

  /** The elements of an element, in order, that are not left out. */
  private children(parent: number, stats: Stats): number[] {
    const children: number[] = [];
    const end = parent >= 0 ? this.data[parent].end : Number.MAX_SAFE_INTEGER;
    for (let i = parent + 1; i < this.count; i++) {
      const node = this.data[i];
      if (node.start > end) break;
      if (node.parentIndex === parent && stats.reached[i] === 1) children.push(i);
    }
    return children;
  }

  /** The best one and those of its siblings that are good enough. */
  private siblings(top: number, stats: Stats): number[] {
    const parent = this.parent(top);
    if (parent < 0) return [top];

    const score = this.score;
    const result: number[] = [];
    const threshold = Math.max(10, score[top] * 0.2);
    const topClass = this.cls[top];

    for (const sibling of this.children(parent, stats)) {
      if (sibling === top) {
        result.push(sibling);
        continue;
      }

      let bonus = 0;
      if (topClass !== null && topClass !== '' && topClass === this.cls[sibling]) bonus += score[top] * 0.2;

      if (this.initialized[sibling] === 1 && score[sibling] + bonus >= threshold) {
        result.push(sibling);
      } else if (this.data[sibling].key === Tag.P) {
        const text = stats.text[sibling];
        const density = stats.linkDensity(sibling);
        if (text > 80 && density < 0.25) {
          result.push(sibling);
        } else if (text < 80 && text > 0 && density === 0) {
          const t = this.data[sibling].text();
          if (t.indexOf('. ') >= 0 || t.endsWith('.')) result.push(sibling);
        }
      }
    }
    return result;
  }

  /** No candidate: the body is the article (or the whole page, when it has no body). */
  private fallback(stats: Stats): number[] {
    for (let i = 0; i < this.count; i++) {
      if (this.data[i].key === Tag.Body && stats.reached[i] === 1) return [i];
    }
    return this.children(-1, stats);
  }

  // ----- cleaning the article -----

  /** The parts of the article that are left out of it: lists of links, forms, share buttons and the like. */
  private clean(flags: number, excluded: Uint8Array, stats: Stats): Uint8Array {
    const data = this.data;
    const count = this.count;
    const clean = excluded.slice();
    const conditionally = (flags & flagCleanConditionally) !== 0;

    const dataTables = (this.dataTables = new Uint8Array(count));
    for (let i = 0; i < count; i++) {
      if (stats.reached[i] === 1 && data[i].key === Tag.Table && this.isDataTable(i, stats)) dataTables[i] = 1;
    }

    for (let i = 0; i < count; i++) {
      if (stats.reached[i] === 0 || clean[i] === 1) continue;

      const parent = this.parent(i);
      if (parent >= 0 && clean[parent] === 1) {
        clean[i] = 1;
        continue;
      }

      const key = data[i].key;

      // headings that look like the parts of a page around the article
      if ((key === Tag.H1 || key === Tag.H2) && this.classWeight(i, flags) < 0) {
        clean[i] = 1;
        continue;
      }

      if ((this.cls[i] !== null || this.id[i] !== null) && stats.text[i] < 500 && this.re.share.test(this.matchString(i))) {
        clean[i] = 1;
        continue;
      }

      // what Readability's _clean removes from the article
      if (key === Tag.Aside || key === Tag.Footer) {
        clean[i] = 1;
        continue;
      }

      // an empty paragraph
      if ((key === Tag.P || (key === Tag.Div && stats.anyBlock[i] === 0)) && stats.allWords[i] === 0 && stats.img[i] === 0
        && stats.embed[i] === 0 && stats.video[i] === 0) {
        clean[i] = 1;
        continue;
      }

      if (conditionally && (key === Tag.Form || key === Tag.Fieldset || key === Tag.Table || key === Tag.Ul || key === Tag.Div)) {
        clean[i] = this.shouldClean(i, key, flags, stats) ? 1 : 0;
      }
    }
    return clean;
  }

  /** Readability's _cleanConditionally: whether an element of the article is more likely not a part of it. */
  private shouldClean(i: number, key: number, flags: number, stats: Stats): boolean {
    const text = stats.text[i];
    const isList = key === Tag.Ul || key === Tag.Ol || (text > 0 && stats.listText[i] / text > 0.9);

    if (key === Tag.Table && this.dataTables![i] === 1) return false;
    if ((this.ancestors[i] & inTable) !== 0 && this.inDataTable(i)) return false;
    if ((this.ancestors[i] & inCode) !== 0) return false;
    if (stats.dataTableInside[i] === 1) return false;

    const weight = this.classWeight(i, flags);
    if (weight < 0) return true;
    if (stats.commas[i] >= 10) return false;
    if (stats.video[i] === 1) return false;

    const node = this.data[i];
    if (text < 40 && node.end - node.start <= shortElementChars) {
      const t = node.text();
      if (this.re.adWords.test(t) || this.re.loadingWords.test(t)) return true;
    }

    const p = stats.p[i];
    const img = stats.img[i];
    const li = stats.li[i] - 100;
    const input = stats.input[i];
    const embed = stats.embed[i];
    const linkDensity = stats.linkDensity(i);
    const headingDensity = text === 0 ? 0 : stats.headingText[i] / text;
    const textDensity = text === 0 ? 0 : stats.textishText[i] / text;
    const figure = (this.ancestors[i] & inFigure) !== 0;

    const remove = (!figure && img > 1 && p / img < 0.5)
      || (!isList && li > p)
      || (input > Math.trunc(p / 3))
      || (!isList && !figure && headingDensity < 0.9 && text < 25 && (img === 0 || img > 2) && linkDensity > 0)
      || (!isList && weight < 25 && linkDensity > 0.2)
      || (weight >= 25 && linkDensity > 0.5)
      || ((embed === 1 && text < 75) || embed > 1)
      || (img === 0 && textDensity === 0);

    // a list of images stays: every item holds one image
    if (remove && isList && stats.li[i] === img && img > 0) return false;
    return remove;
  }

  /** Readability's _markDataTables: a table of data, not of the layout of the page. */
  private isDataTable(i: number, s: Stats): boolean {
    if ((this.attributes[i] & presentation) !== 0 || (this.tableHints[i] & notDataTable) !== 0) return false;
    if ((this.tableHints[i] & hasSummary) !== 0 || s.dataHints[i] === 1) return true;
    if (s.tables[i] > 0) return false; // a table with tables in it is the layout of a page

    const rows = s.tr[i];
    const columns = s.maxCells[i];
    if (rows === 1 || columns === 1) return false;
    if (rows >= 10 || columns > 4) return true;
    return rows * columns > 10;
  }

  private inDataTable(i: number): boolean {
    for (let p = this.parent(i); p >= 0; p = this.parent(p)) {
      if (this.dataTables![p] === 1) return true;
    }
    return false;
  }

  private language(): string | null {
    for (let i = 0; i < this.count; i++) {
      if (this.data[i].key === Tag.Html) return trimSpace(this.data[i].attr('lang'));
    }
    return null;
  }

  // ----- the metadata -----

  private readMetadata(): ArticleMetadata {
    const re = this.re;
    const jsonLd = this.readJsonLd();
    const values = new Map<string, string>();
    const source = this.source;

    for (let i = 0; i < this.count; i++) {
      const node = this.data[i];
      if (node.key !== Tag.Meta) continue;

      let name: string | null = null;
      let property: string | null = null;
      let content: string | null = null;
      const scanner = new SourceAttributeScanner(source, node.start, openEndOf(node));
      while (scanner.next()) {
        if (scanner.valueStart < 0) continue;
        const ns = scanner.nameStart;
        const ne = scanner.nameEnd;
        const value = source.slice(scanner.valueStart, scanner.valueEnd);
        if (equalsAsciiFold(source, ns, ne, 'name')) name ??= decodeValue(value);
        else if (equalsAsciiFold(source, ns, ne, 'property')) property ??= decodeValue(value);
        else if (equalsAsciiFold(source, ns, ne, 'content')) content ??= decodeValue(value);
      }
      if (isNullOrWhiteSpace(content)) continue;
      content = trimSpace(content!);

      let matched = false;
      if (property !== null) {
        for (const match of property.matchAll(re.metaProperty)) {
          const key = lowerInvariant(match[0].replace(re.spaces, ''));
          values.set(key, content); // the last one counts, as in Readability
          matched = true;
        }
      }
      if (!matched && name !== null && re.metaName.test(name)) {
        const key = lowerInvariant(name.replace(re.spaces, '')).replace(/\./g, ':');
        values.set(key, content);
      }
    }

    const get = (...keys: string[]): string | null => {
      for (const key of keys) {
        const value = values.get(key);
        if (value !== undefined && !isNullOrWhiteSpace(value)) return value;
      }
      return null;
    };

    const metadata: ArticleMetadata = {
      title: jsonLd.title ?? get('dc:title', 'dcterm:title', 'og:title', 'weibo:article:title', 'weibo:webpage:title', 'title', 'twitter:title', 'parsely-title'),
      byline: jsonLd.byline ?? get('dc:creator', 'dcterm:creator', 'author', 'parsely-author'),
      excerpt: jsonLd.excerpt ?? get('dc:description', 'dcterm:description', 'og:description', 'weibo:article:description', 'weibo:webpage:description', 'description', 'twitter:description'),
      siteName: jsonLd.siteName ?? get('og:site_name'),
      publishedTime: jsonLd.publishedTime ?? get('article:published_time', 'parsely-pub-date', 'dc:date', 'dcterm:date'),
      image: jsonLd.image ?? get('og:image', 'twitter:image', 'twitter:image:src', 'og:image:url', 'og:image:secure_url'),
    };

    // article:author is often the address of the author's page, which is no name
    if (metadata.byline === null) {
      const author = get('article:author');
      if (author !== null && author.indexOf('://') < 0) metadata.byline = author;
    }

    const tidy = (value: string | null): string | null => {
      if (value === null) return null;
      // the values may hold entities written twice ("&amp;amp;") and line breaks
      value = trimSpace(decode(value, false).replace(re.spaces, ' '));
      return value.length === 0 ? null : value;
    };

    metadata.title = tidy(metadata.title);
    metadata.byline = tidy(metadata.byline);
    metadata.excerpt = tidy(metadata.excerpt);
    metadata.siteName = tidy(metadata.siteName);
    metadata.publishedTime = tidy(metadata.publishedTime);
    metadata.image = metadata.image === null ? null : webAddress(this.resolve(trimSpace(metadata.image)));
    return metadata;
  }

  /** A URL from the metadata made absolute against the page, when the page has an address. */
  private resolve(url: string): string {
    const base = this.document.base;
    return base === null ? url : resolveUriString(base, url);
  }

  // ----- JSON-LD -----

  /**
   * The metadata of the first item of an article type in the JSON-LD of the page. The blocks are read by the JSON-LD
   * reader (arrays and "@graph" opened, broken blocks put right where it can be done); the fields are taken as
   * Readability takes them. {"@id"} references are not followed on purpose: on real pages the publisher they lead
   * to is the company rather than the site, and the "primaryimage" may be any picture of the text, while
   * og:site_name and og:image, which come next, are what the site meant.
   */
  private readJsonLd(): ArticleMetadata {
    for (const item of documentJsonLd(this.document).items) {
      for (const type of item.types) {
        if (isArticleType(type)) return this.readArticle(item.value);
      }
    }
    return emptyMetadata();
  }

  private readArticle(article: JsonObject): ArticleMetadata {
    const metadata = emptyMetadata();

    // strings as written: entities are decoded once, by tidy, as for the meta tags
    const name = jsonString(article, 'name');
    const headline = jsonString(article, 'headline');
    if (name !== null && headline !== null && name !== headline) {
      // both: the name, unless only the headline is like the title of the page
      const pageTitle = this.articleTitle();
      metadata.title = pageTitle !== null && textSimilarity(this.re, headline, pageTitle) > 0.75 && textSimilarity(this.re, name, pageTitle) <= 0.75
        ? headline
        : name;
    } else {
      metadata.title = headline ?? name;
    }

    const author = article.get('author');
    if (author !== undefined) metadata.byline = names(author);

    metadata.excerpt = jsonString(article, 'description');
    const publisher = article.get('publisher');
    if (publisher instanceof JsonObject) metadata.siteName = jsonString(publisher, 'name');
    metadata.publishedTime = jsonString(article, 'datePublished');
    const image = article.get('image');
    if (image !== undefined) metadata.image = imageUrl(image);
    return metadata;
  }

  // ----- the title -----

  private pageTitle(): string | null {
    for (let i = 0; i < this.count; i++) {
      if (this.data[i].key === Tag.Title) {
        const text = this.data[i].text();
        return isNullOrWhiteSpace(text) ? null : trimSpace(text);
      }
    }
    return null;
  }

  /**
   * Readability's _getArticleTitle: the <title> without the name of the site ("Title | Site", "Site: Title"), or
   * the only <h1> when the title is too short or too long.
   */
  private articleTitle(): string | null {
    const re = this.re;
    const original = this.pageTitle();
    if (original === null) return this.heading();

    let title = original;
    let hierarchical = false;

    if (re.separator.test(title)) {
      hierarchical = re.hierarchical.test(title);
      // before the last separator; if that is too short, after the first one
      title = original.replace(re.beforeLastSeparator, '$1');
      if (wordCount(re, title) < 3) title = original.replace(re.afterFirstSeparator, '$1');
    } else if (title.indexOf(': ') >= 0) {
      let heading = false;
      const trimmed = trimSpace(title);
      for (let i = 0; i < this.count && !heading; i++) {
        const key = this.data[i].key;
        if ((key === Tag.H1 || key === Tag.H2) && trimSpace(this.data[i].text()) === trimmed) heading = true;
      }
      if (!heading) {
        title = original.slice(original.lastIndexOf(':') + 1);
        if (wordCount(re, title) < 3) {
          title = original.slice(original.indexOf(':') + 1);
        } else if (wordCount(re, original.slice(0, original.indexOf(':'))) > 5) {
          title = original;
        }
      }
    } else if (title.length > 150 || title.length < 15) {
      const h1 = this.heading();
      if (h1 !== null) title = h1;
    }

    title = trimSpace(title).replace(re.spaces, ' ');
    const words = wordCount(re, title);
    if (words <= 4 && (!hierarchical || words !== wordCount(re, original.replace(re.separatorChars, '')) - 1)) {
      title = original;
    }
    return title;
  }

  /** The text of the only <h1> of the page; null when it has none or more than one. */
  private heading(): string | null {
    let found: string | null = null;
    for (let i = 0; i < this.count; i++) {
      if (this.data[i].key !== Tag.H1) continue;
      if (found !== null) return null;
      found = this.data[i].text();
    }
    return isNullOrWhiteSpace(found) ? null : trimSpace(found!);
  }
}

function isArticleType(type: string | null): boolean {
  if (type === null || type === '') return false;
  const slash = type.lastIndexOf('/');
  if (slash >= 0) type = type.slice(slash + 1); // "http://example.org/vocab/NewsArticle"
  return articleTypes.has(type);
}

function jsonString(element: JsonObject, property: string): string | null {
  const value = element.get(property);
  return typeof value === 'string' && !isNullOrWhiteSpace(value) ? trimSpace(value) : null;
}

/** "name" of an object, the names of an array of them joined with ", ", or a plain string. */
function names(author: JsonValue): string | null {
  if (typeof author === 'string') return author;
  if (author instanceof JsonObject) return jsonString(author, 'name');
  if (Array.isArray(author)) {
    const list: string[] = [];
    for (const item of author) {
      const one = names(item);
      if (one !== null && one.length > 0) list.push(trimSpace(one));
    }
    return list.length > 0 ? list.join(', ') : null;
  }
  return null;
}

function imageUrl(image: JsonValue): string | null {
  if (typeof image === 'string') return image;
  if (image instanceof JsonObject) return jsonString(image, 'url') ?? jsonString(image, 'contentUrl');
  if (Array.isArray(image)) {
    for (const item of image) {
      const url = imageUrl(item);
      if (url !== null && url.length > 0) return url;
    }
  }
  return null;
}

/** The address when it is an http or https one (made absolute, or relative on a page without an address); null otherwise. */
function webAddress(url: string): string | null {
  if (url.length === 0) return null;
  // relative: it has no scheme of its own, unless a ':' comes before any '/', '?' or '#'
  const colon = url.indexOf(':');
  const stop = url.search(/[/?#]/);
  if (colon >= 0 && (stop < 0 || colon < stop)) return isSystemUriHttp(url) ? url : null;
  return url;
}
