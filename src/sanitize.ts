// Sanitize(): untrusted HTML made safe to put in a page. A port of SanitizerWriter / SanitizerPolicy /
// SanitizeOptions of z3l.FastHtmlParser (.NET), with the same output, byte for byte.
//
// The result is written anew in one pass over the tag list, never copied: a kept tag is written by its lower-case
// name with its kept attributes in double quotes (their values decoded, checked and escaped), every text is decoded
// and escaped, comments and what is left of markup in the text (end tags, a tag cut off) are dropped, and every
// element that is opened is closed where the parser ended it. A browser therefore reads the result as it was
// written, whatever the parser made of the input.

import { isUnicodeSpace, lowerAscii, trimSpace } from './chars.ts';
import { decode, decodeReference, needsDecoding } from './decode.ts';
import { resolveRelative } from './links.ts';
import { Tag, tagCount, tagNames } from './names.ts';
import { closesP, impliedEndRules, isMarkupStart, lookupTag, pRule, voidTags, type ImpliedEndRule } from './parse.ts';
import type { HtmlDocument, HtmlNode } from './document.ts';

/** The default tags of `SanitizeOptions.allowedTags`. */
export const defaultSanitizeTags: readonly string[] = Object.freeze([
  'a', 'abbr', 'acronym', 'address', 'area', 'article', 'aside', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br',
  'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'dd', 'del', 'details', 'dfn', 'dir', 'div',
  'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'hgroup', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'map', 'mark', 'menu', 'nav', 'ol', 'p', 'picture',
  'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section', 'small', 'source', 'span', 'strike', 'strong', 'sub',
  'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'tt', 'u', 'ul', 'var', 'wbr',
]);

/** The default attributes of `SanitizeOptions.allowedAttributes`. */
export const defaultSanitizeAttributes: readonly string[] = Object.freeze([
  'abbr', 'align', 'alt', 'axis', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'cite', 'class', 'clear',
  'color', 'cols', 'colspan', 'compact', 'coords', 'datetime', 'dir', 'face', 'headers', 'height', 'href',
  'hreflang', 'hspace', 'id', 'lang', 'nowrap', 'open', 'rel', 'rev', 'reversed', 'rowspan', 'rules', 'scope',
  'shape', 'size', 'sizes', 'span', 'src', 'srcset', 'start', 'style', 'summary', 'target', 'title', 'type',
  'usemap', 'valign', 'value', 'vspace', 'width',
]);

/** The default attributes of `SanitizeOptions.urlAttributes`. */
export const defaultSanitizeUrlAttributes: readonly string[] = Object.freeze([
  'action', 'background', 'cite', 'data', 'formaction', 'href', 'icon', 'longdesc', 'manifest', 'ping',
  'poster', 'profile', 'src', 'srcset', 'usemap', 'xlink:href',
]);

/** The default schemes of `SanitizeOptions.allowedSchemes`. */
export const defaultSanitizeSchemes: readonly string[] = Object.freeze(['http', 'https', 'mailto', 'tel']);

/** The default properties of `SanitizeOptions.allowedCssProperties`. */
export const defaultSanitizeCssProperties: readonly string[] = Object.freeze([
  'background-color', 'border', 'border-bottom', 'border-bottom-color', 'border-bottom-style',
  'border-bottom-width', 'border-collapse', 'border-color', 'border-left', 'border-left-color',
  'border-left-style', 'border-left-width', 'border-radius', 'border-right', 'border-right-color',
  'border-right-style', 'border-right-width', 'border-spacing', 'border-style', 'border-top', 'border-top-color',
  'border-top-style', 'border-top-width', 'border-width', 'caption-side', 'clear', 'color', 'direction',
  'display', 'float', 'font', 'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight', 'height',
  'letter-spacing', 'line-height', 'list-style-position', 'list-style-type', 'margin', 'margin-bottom',
  'margin-left', 'margin-right', 'margin-top', 'max-height', 'max-width', 'min-height', 'min-width', 'padding',
  'padding-bottom', 'padding-left', 'padding-right', 'padding-top', 'table-layout', 'text-align',
  'text-decoration', 'text-indent', 'text-transform', 'unicode-bidi', 'vertical-align', 'white-space', 'width',
  'word-break', 'word-spacing', 'word-wrap',
]);

/** The default tags of `SanitizeOptions.removedWithContent`. */
export const defaultSanitizeRemovedWithContent: readonly string[] = Object.freeze([
  'applet', 'audio', 'button', 'canvas', 'datalist', 'embed', 'frame', 'frameset', 'iframe', 'math',
  'noembed', 'noframes', 'noscript', 'object', 'plaintext', 'script', 'select', 'style', 'svg', 'template',
  'textarea', 'title', 'video', 'xmp',
]);

/** What `new SanitizeOptions(init)` takes: any set left out keeps its defaults. */
export interface SanitizeOptionsInit {
  allowedTags?: Iterable<string>;
  allowedAttributes?: Iterable<string>;
  urlAttributes?: Iterable<string>;
  allowedSchemes?: Iterable<string>;
  allowedCssProperties?: Iterable<string>;
  removedWithContent?: Iterable<string>;
  allowDataAttributes?: boolean;
  allowDataImages?: boolean;
  absoluteUrls?: boolean;
  linkRel?: string | null;
}

/**
 * What `sanitize()` keeps of untrusted HTML: the tags, attributes, URL schemes and CSS properties that are allowed.
 * Every set starts with the defaults and can be changed in place; names are compared ignoring case.
 *
 * Whatever is in the sets, these are never written: attributes whose name starts with `on` (event handlers),
 * `srcdoc`, and the tags `script`, `style`, `template`, `noscript`, `noembed`, `noframes`, `xmp`, `plaintext`,
 * `base`, `meta`, `link`, `frame`, `frameset`, `svg`, `math` and `listing`: in a browser their content is not read
 * as HTML, so escaping it does not make it safe.
 *
 * @example
 * const options = new SanitizeOptions({ linkRel: 'nofollow noopener' });
 * options.allowedTags.add('iframe');            // video embeds
 * options.allowedAttributes.add('allowfullscreen');
 * options.allowedAttributes.delete('style');
 * const safe = sanitizeHtml(comment, options);
 */
export class SanitizeOptions {
  /**
   * Tags that are kept. A tag that is not in the set is left out, its content stays (unless the tag is in
   * `removedWithContent`). Default: the tags of text, lists, tables, links, images and the page sections
   * (`p`, `b`, `a`, `img`, `table`, `article`, ...); no forms, frames or media.
   */
  allowedTags: Set<string>;
  /**
   * Attributes that are kept on every allowed tag. Default: `href`, `src`, `alt`, `title`, `class`, `id`, `style`,
   * the table and list attributes, and the old presentation attributes (`align`, `width`, `color`, ...).
   */
  allowedAttributes: Set<string>;
  /**
   * Attributes that hold a URL: a value whose scheme is not in `allowedSchemes` is left out with its attribute
   * (`javascript:`, `data:`, `vbscript:`). `srcset` is checked URL by URL.
   */
  urlAttributes: Set<string>;
  /** URL schemes that are kept. Default: `http`, `https`, `mailto`, `tel`. A relative URL has none and is kept. */
  allowedSchemes: Set<string>;
  /**
   * CSS properties kept in a `style` attribute (when `style` is allowed): colors, fonts, text alignment, margins,
   * padding, borders, sizes. A value with `url(`, `expression`, a backslash, a comment or `<` is left out with its
   * property.
   */
  allowedCssProperties: Set<string>;
  /**
   * Tags that are left out together with their content: script, style, forms controls with their options, frames,
   * objects, media players with their fallback text, `title`, `svg`, `math`. Removing a tag from this set keeps its
   * content as text; an allowed tag is kept whether it is here or not.
   */
  removedWithContent: Set<string>;
  /** Keeps `data-*` attributes. Default: false. */
  allowDataAttributes: boolean;
  /**
   * Keeps images inlined in the page: a `data:image/...` URL (png, gif, jpeg, webp, avif, bmp, ico; not svg) in
   * `src` of `img`. Default: false.
   */
  allowDataImages: boolean;
  /** Relative URLs are made absolute when the document has a page URL (`parse(html, url)`). Default: true. */
  absoluteUrls: boolean;
  /**
   * When set, every kept link (`a` with `href`) gets this `rel`, in place of its own: `"nofollow noopener"` for
   * links in comments. Default: null (the link's own `rel`, if allowed).
   */
  linkRel: string | null;

  constructor(init: SanitizeOptionsInit = {}) {
    this.allowedTags = new Set(init.allowedTags ?? defaultSanitizeTags);
    this.allowedAttributes = new Set(init.allowedAttributes ?? defaultSanitizeAttributes);
    this.urlAttributes = new Set(init.urlAttributes ?? defaultSanitizeUrlAttributes);
    this.allowedSchemes = new Set(init.allowedSchemes ?? defaultSanitizeSchemes);
    this.allowedCssProperties = new Set(init.allowedCssProperties ?? defaultSanitizeCssProperties);
    this.removedWithContent = new Set(init.removedWithContent ?? defaultSanitizeRemovedWithContent);
    this.allowDataAttributes = init.allowDataAttributes ?? false;
    this.allowDataImages = init.allowDataImages ?? false;
    this.absoluteUrls = init.absoluteUrls ?? true;
    this.linkRel = init.linkRel ?? null;
  }
}

// ----- ignoring case as .NET StringComparer.OrdinalIgnoreCase does -----

/**
 * A char folded so that two chars are equal ignoring case (OrdinalIgnoreCase: the simple upper-case mapping) when
 * their folds are equal: ASCII letters in lower case, other chars by their upper case when it is one char
 * ('ſ' and 's' fold alike, 'ß' stays).
 */
function foldChar(c: number): number {
  if (c < 0x80) return c >= 65 && c <= 90 ? c + 32 : c;
  if (c >= 0xd800 && c <= 0xdfff) return c;
  const upper = String.fromCharCode(c).toUpperCase();
  if (upper.length !== 1) return c;
  const u = upper.charCodeAt(0);
  return u >= 65 && u <= 90 ? u + 32 : u;
}

/** The key of a name in a set that ignores case. */
function fold(s: string): string {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 0x80) {
      let out = '';
      for (let k = 0; k < s.length; k++) out += String.fromCharCode(foldChar(s.charCodeAt(k)));
      return out;
    }
  }
  return lowerAscii(s);
}

function foldSet(set: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const s of set) out.add(fold(s));
  return out;
}

/** Whether s[at..] starts with prefix (ASCII, lower case), ignoring case. */
function startsWithFold(s: string, at: number, prefix: string): boolean {
  if (s.length - at < prefix.length) return false;
  for (let k = 0; k < prefix.length; k++) {
    if (foldChar(s.charCodeAt(at + k)) !== prefix.charCodeAt(k)) return false;
  }
  return true;
}

// ----- the policy -----

// Never written, whatever the options say: a browser does not read their content as HTML (raw text, foreign
// content, a template), or they change how the rest of the page is read (base, meta, link).
const forbidden = [
  Tag.Script, Tag.Style, Tag.Template, Tag.Noscript, Tag.Noembed, Tag.Noframes,
  Tag.Xmp, Tag.Plaintext, Tag.Base, Tag.Meta, Tag.Link, Tag.Frame, Tag.Frameset,
  Tag.Svg, Tag.Math, Tag.Comment, Tag.Doctype, Tag.XmlDeclaration, Tag.Listing,
];

/** @internal The options read once per call: the known tags as flags, the sets by their folded names. */
export class SanitizerPolicy {
  readonly allowed = new Uint8Array(tagCount);
  readonly removed = new Uint8Array(tagCount);
  readonly allowedTags: Set<string>;
  readonly removedTags: Set<string>;
  readonly attributes: Set<string>;
  readonly urlAttributes: Set<string>;
  readonly schemes: Set<string>;
  readonly cssProperties: Set<string>;
  readonly dataAttributes: boolean;
  readonly dataImages: boolean;
  readonly absoluteUrls: boolean;
  readonly linkRel: string | null;
  /** Used by the article extractor: lazy images get their real address, see SanitizerWriter.lazySource. */
  lazyImages = false;

  constructor(options: SanitizeOptions) {
    this.allowedTags = foldSet(options.allowedTags);
    this.removedTags = foldSet(options.removedWithContent);
    this.attributes = foldSet(options.allowedAttributes);
    this.urlAttributes = foldSet(options.urlAttributes);
    this.schemes = foldSet(options.allowedSchemes);
    this.cssProperties = foldSet(options.allowedCssProperties);
    this.dataAttributes = options.allowDataAttributes;
    this.dataImages = options.allowDataImages;
    this.absoluteUrls = options.absoluteUrls;
    const rel = options.linkRel;
    this.linkRel = rel === null || rel === undefined || trimSpace(rel) === '' ? null : trimSpace(rel);

    for (const name of this.allowedTags) {
      const t = lookupTag(name);
      if (t >= 0) this.allowed[t] = 1;
    }
    for (const name of this.removedTags) {
      const t = lookupTag(name);
      if (t >= 0) this.removed[t] = 1;
    }
    for (const t of forbidden) this.allowed[t] = 0;
  }

  /** Whether a custom tag (a name not in Tag) is kept: it is in the set and is a plain name. */
  allowsCustom(name: string): boolean {
    if (!this.allowedTags.has(fold(name))) return false;
    for (let i = 0; i < name.length; i++) {
      const c = name.charCodeAt(i);
      if (!(isAsciiLetterOrDigit(c) || c === 45)) return false;
    }
    return name.length > 0 && isAsciiLetter(name.charCodeAt(0));
  }
}

let defaultPolicy: SanitizerPolicy | null = null;

/** @internal The policy of the options: the default one is made once. */
export function sanitizerPolicy(options?: SanitizeOptions | SanitizeOptionsInit | null): SanitizerPolicy {
  if (options === undefined || options === null) return (defaultPolicy ??= new SanitizerPolicy(new SanitizeOptions()));
  return new SanitizerPolicy(options instanceof SanitizeOptions ? options : new SanitizeOptions(options));
}

// ----- chars -----

function isAsciiLetter(c: number): boolean {
  const l = c | 0x20;
  return l >= 97 && l <= 122;
}

function isAsciiLetterOrDigit(c: number): boolean {
  return isAsciiLetter(c) || (c >= 48 && c <= 57);
}

const letter = /\p{L}/u;

function isLetter(c: number): boolean {
  return c >= 0xd800 && c <= 0xdfff ? false : letter.test(String.fromCharCode(c));
}

function isElement(n: HtmlNode): boolean {
  if (n.key >= 0) return n.key !== Tag.Comment && n.key !== Tag.Doctype && n.key !== Tag.XmlDeclaration;
  const c = n.custom;
  return c !== '' && c[0] !== '!' && c[0] !== '?';
}

/**
 * A part of a table: outside a table a browser drops these tags (and keeps their text), so they are written only
 * inside a table that is written.
 */
const tableParts = (() => {
  const set = new Uint8Array(tagCount);
  for (const t of [Tag.Tr, Tag.Td, Tag.Th, Tag.Tbody, Tag.Thead, Tag.Tfoot, Tag.Caption, Tag.Col, Tag.Colgroup]) set[t] = 1;
  return set;
})();

function isTablePart(key: number): boolean {
  return key >= 0 && tableParts[key] === 1;
}

/** An escaped char of a text or an attribute value, or "" for one written as it is. */
function escaped(c: number): string {
  switch (c) {
    case 38: return '&amp;';
    case 60: return '&lt;';
    case 62: return '&gt;';
    case 34: return '&quot;';
    case 0xa0: return '&nbsp;';
    case 0: return '�';
    default: return '';
  }
}

function isAttributeName(name: string): boolean {
  if (name === '' || !isAsciiLetter(name.charCodeAt(0))) return false;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (!(isAsciiLetterOrDigit(c) || c === 45 || c === 95 || c === 58 || c === 46)) return false;
  }
  return true;
}

function decodeAttribute(raw: string): string {
  return needsDecoding(raw) ? decode(raw, true) : raw;
}

// ----- the attributes of an opening tag, as the .NET AttributeScanner reads them (Unicode whitespace) -----

let scanNameStart = 0;
let scanNameEnd = 0;
let scanValueStart = 0; // -1: no value
let scanValueEnd = 0;

/** The position after the name of the tag that starts at tagStart. */
function attributesStart(s: string, tagStart: number, end: number): number {
  let i = tagStart + 1;
  while (i < end) {
    const c = s.charCodeAt(i);
    if (isUnicodeSpace(c) || c === 47 || c === 62) break;
    i++;
  }
  return i;
}

/** Reads the attribute at pos (before end) into scan*; returns the position after it, or -1 at the end of the tag. */
function nextAttribute(s: string, pos: number, end: number): number {
  for (;;) {
    while (pos < end && (isUnicodeSpace(s.charCodeAt(pos)) || s.charCodeAt(pos) === 47)) pos++;
    if (pos >= end) return -1;
    const nameStart = pos;
    while (pos < end) {
      const c = s.charCodeAt(pos);
      if (isUnicodeSpace(c) || c === 61 || c === 47 || c === 62) break;
      pos++;
    }
    if (pos === nameStart) {
      pos++; // a stray '=': skip it
      continue;
    }
    scanNameStart = nameStart;
    scanNameEnd = pos;

    let p = pos;
    while (p < end && isUnicodeSpace(s.charCodeAt(p))) p++;
    if (p >= end || s.charCodeAt(p) !== 61) {
      scanValueStart = -1;
      scanValueEnd = -1;
      return pos;
    }
    p++;
    while (p < end && isUnicodeSpace(s.charCodeAt(p))) p++;
    const q = s.charCodeAt(p);
    if (p < end && (q === 34 || q === 39)) {
      scanValueStart = p + 1;
      const close = s.indexOf(String.fromCharCode(q), p + 1);
      if (close < 0 || close >= end) {
        scanValueEnd = end;
        return end;
      }
      scanValueEnd = close;
      return close + 1;
    }
    scanValueStart = p;
    while (p < end && !isUnicodeSpace(s.charCodeAt(p))) p++;
    scanValueEnd = p;
    return p;
  }
}

/**
 * @internal The attributes of an opening tag as the .NET AttributeScanner reads them (Unicode whitespace), for the
 * article extractor: positions in the source; valueStart is -1 for an attribute without a value.
 */
export class SourceAttributeScanner {
  nameStart = 0;
  nameEnd = 0;
  valueStart = -1;
  valueEnd = -1;
  private pos: number;
  private readonly s: string;
  private readonly end: number;

  /** s[tagStart..openEnd): the opening tag without its '>'. */
  constructor(s: string, tagStart: number, openEnd: number) {
    this.s = s;
    this.end = openEnd;
    this.pos = attributesStart(s, tagStart, openEnd);
  }

  next(): boolean {
    const p = nextAttribute(this.s, this.pos, this.end);
    if (p < 0) return false;
    this.pos = p;
    this.nameStart = scanNameStart;
    this.nameEnd = scanNameEnd;
    this.valueStart = scanValueStart;
    this.valueEnd = scanValueEnd;
    return true;
  }
}

// How many open elements endImplied looks through for the one to end. The parser nests at most 512 deep; the
// bound keeps markup nested deeper than that, or open elements that are not nested (thousands of unclosed <font>),
// from making the pass quadratic.
const maxImpliedScan = 1024;

const textSpecial = /[<&>\r\u00a0]/g;

const attributeSpecial = /[&<>"\u00a0\0]/;

const dataImageTypes = ['image/png', 'image/gif', 'image/jpeg', 'image/jpg', 'image/webp', 'image/avif', 'image/bmp',
  'image/x-icon', 'image/vnd.microsoft.icon'];

const forbiddenCss = ['url', 'image', 'expression', 'element(', 'paint(', 'binding', 'behavior', 'javascript',
  'vbscript', 'src('];

const lazyNames = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url', 'data-hi-res-src'];
const placeholderWords = ['blank', 'placeholder', 'loading', 'lazy', 'spacer', 'pixel'];

const relative = 0;
const present = 1;
const invalid = 2;
let schemeColon = -1;

/**
 * A scheme is letters, digits, '+', '-' and '.' after a letter, up to a ':' that comes before any '/', '?' or '#'.
 * A ':' there after anything else makes the URL invalid here (left out), so no browser can read a scheme in it.
 */
function scheme(url: string): number {
  schemeColon = -1;
  let plain = isAsciiLetter(url.charCodeAt(0));
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c === 58) {
      schemeColon = i;
      return plain && i > 0 ? present : invalid;
    }
    if (c === 47 || c === 63 || c === 35) return relative;
    if (!(isAsciiLetterOrDigit(c) || c === 43 || c === 45 || c === 46)) plain = false;
  }
  return relative;
}

function isDataImage(url: string): boolean {
  for (const type of dataImageTypes) {
    if (startsWithFold(url, 5, type) && url.length > 5 + type.length) {
      const c = url.charCodeAt(5 + type.length);
      if (c === 59 || c === 44) return true;
    }
  }
  return false;
}

function isCssName(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (!(isAsciiLetter(c) || c === 45)) return false;
  }
  return true;
}

function isPlainCssValue(value: string): boolean {
  let singles = 0;
  let doubles = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (isAsciiLetterOrDigit(c) || c === 32 || c === 35 || c === 37 || c === 46 || c === 44 || c === 40 || c === 41
      || c === 45 || c === 43 || c === 33 || c === 47 || c === 95) {
      continue;
    }
    if (c === 39) { singles++; continue; }
    if (c === 34) { doubles++; continue; }
    if (c > 127 && isLetter(c)) continue; // a font name in another script
    return false;
  }
  if ((singles & 1) !== 0 || (doubles & 1) !== 0) return false;
  if (value.indexOf('/*') >= 0) return false;
  const folded = fold(value);
  for (const f of forbiddenCss) if (folded.indexOf(f) >= 0) return false;
  return true;
}

/** The text with its leading and trailing C0 controls and spaces trimmed. */
function trimControls(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 32) start++;
  while (end > start && s.charCodeAt(end - 1) <= 32) end--;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}

/**
 * Writes the allowed part of a document anew, in one pass over the tag list.
 * @internal also used by the article extractor (write with excluded tags and renames, appendRaw).
 */
export class SanitizerWriter {
  private readonly document: HtmlDocument;
  private readonly nodes: readonly HtmlNode[];
  private readonly src: string;
  private readonly policy: SanitizerPolicy;

  // the result, in pieces joined at the end
  private out = '';

  // the open elements that are written: where they end, their name and key, whether their end tag is written
  private fEnd: number[] = [];
  private fInnerEnd: number[] = [];
  private fKey: number[] = [];
  private fName: string[] = [];
  private fClosed: boolean[] = [];
  private frameCount = 0;
  private openTables = 0; // written <table> elements that are open: the parts of a table are kept only in one
  private readonly openByKey = new Int32Array(tagCount); // per Tag, the written elements that are open and not ended early

  // the names of the attributes written in the current tag (at most 32, as in .NET)
  private readonly written: string[] = [];

  constructor(document: HtmlDocument, policy: SanitizerPolicy) {
    this.document = document;
    this.nodes = document.nodes;
    this.src = document.source;
    this.policy = policy;
  }

  /** The result. */
  toString(): string {
    return this.out;
  }

  get length(): number {
    return this.out.length;
  }

  // ----- the result -----

  private put(text: string): void {
    this.out += text;
  }

  private putChar(c: number): void {
    this.out += String.fromCharCode(c);
  }

  /** s[from..to) as it is. */
  private putRange(s: string, from: number, to: number): void {
    this.out += s.slice(from, to);
  }

  /** The end tag of name. */
  private putEndTag(name: string): void {
    this.out += '</' + name + '>';
  }

  /** The whole document. */
  writeDocument(): void {
    this.write(0, 0, Number.MAX_SAFE_INTEGER, null, null);
  }

  /** One tag with its content. */
  writeTag(index: number): void {
    const n = this.nodes[index];
    this.write(index, n.start, n.end, null, null);
  }

  /** Writes raw markup the caller made (used by the article extractor for its wrapper). */
  appendRaw(markup: string): void {
    this.put(markup);
  }

  /**
   * `source[start..end]`: first is the first tag that starts in it. Tags marked in excluded are left out with their
   * content; a kept tag with a name in renames is written by that name (it must be an allowed one).
   */
  write(first: number, start: number, end: number, excluded: ArrayLike<boolean | number> | null,
    renames: ArrayLike<string | null | undefined> | null): void {
    const nodes = this.nodes;
    const count = nodes.length;
    const policy = this.policy;
    if (end >= this.src.length) end = this.src.length - 1;
    if (start > end) return;

    const baseFrames = this.frameCount;
    let pos = start;

    for (let i = first; i < count; i++) {
      const node = nodes[i];
      const tagStart = node.start;
      if (tagStart > end) break;

      while (this.frameCount > baseFrames && this.fEnd[this.frameCount - 1] < tagStart) pos = this.close(pos);
      this.text(pos, tagStart);

      const container = node.innerStart > 0 && node.innerEnd > 0;
      pos = container ? node.innerStart : node.end + 1;

      const key = node.key;
      let skip: boolean;
      if ((excluded !== null && excluded[i]) || !isElement(node)) {
        skip = true;
      } else if ((key >= 0 ? policy.allowed[key] === 1 : policy.allowsCustom(node.custom)) && (this.openTables > 0 || !isTablePart(key))) {
        const renamed = renames !== null ? renames[i] ?? null : null;
        const name = renamed ?? (key >= 0 ? tagNames[key] : node.custom);
        let nameKey = key;
        if (key >= 0 && renamed !== null) {
          const t = lookupTag(renamed);
          if (t >= 0) nameKey = t;
        }
        this.endImplied(nameKey, baseFrames);
        this.openTag(name, key, node);

        if (key >= 0 && voidTags[key] === 1) {
          skip = true; // nothing is written inside a void element
        } else if (container) {
          this.push(node.end, node.innerEnd, name, nameKey);
          if (nameKey === Tag.Table) this.openTables++;
          skip = false;
        } else {
          // not closed and with no content (<p> at the end of the page, <div/>): closed right away
          this.putEndTag(name);
          skip = true;
        }
      } else {
        // left out; its content stays unless it is one of the tags removed with it
        skip = key >= 0 ? policy.removed[key] === 1 : policy.removedTags.has(fold(node.custom));
      }

      if (skip) {
        const nodeEnd = node.end;
        pos = Math.max(pos, nodeEnd + 1);
        while (i + 1 < count && nodes[i + 1].start <= nodeEnd) i++;
      }
    }

    while (this.frameCount > baseFrames) pos = this.close(pos);
    this.text(pos, end + 1);
  }

  /**
   * Writes the end tags that a browser puts before a tag of key: a block ends an open <p>, an <li> the open <li>,
   * with the elements inside them. The parser ended them already, unless a tag between them that stops the rule
   * (a <td> out of a table, a <button>) is left out of the result: then they are ended here, as a browser that
   * reads the result will end them.
   */
  private endImplied(key: number, baseFrames: number): void {
    if (key < 0) return;
    if (closesP[key] === 1 && pRule.anyOpen(this.openByKey)) this.endImpliedRule(pRule, baseFrames);
    const rule = impliedEndRules[key];
    if (rule !== undefined && rule.anyOpen(this.openByKey)) this.endImpliedRule(rule, baseFrames);
  }

  private endImpliedRule(rule: ImpliedEndRule, baseFrames: number): void {
    const last = Math.max(baseFrames, this.frameCount - maxImpliedScan);
    for (let j = this.frameCount - 1; j >= last; j--) {
      const fk = this.fKey[j];
      if (this.fClosed[j] || fk < 0) continue;
      if (rule.targets[fk] === 1) {
        for (let k = this.frameCount - 1; k >= j; k--) {
          if (this.fClosed[k]) continue;
          this.fClosed[k] = true;
          const ik = this.fKey[k];
          if (ik >= 0) this.openByKey[ik]--;
          if (ik === Tag.Table) this.openTables--;
          this.putEndTag(this.fName[k]);
        }
        return;
      }
      if (rule.stops[fk] === 1) return;
    }
  }

  private push(end: number, innerEnd: number, name: string, key: number): void {
    const n = this.frameCount++;
    this.fEnd[n] = end;
    this.fInnerEnd[n] = innerEnd;
    this.fName[n] = name;
    this.fKey[n] = key;
    this.fClosed[n] = false;
    if (key >= 0) this.openByKey[key]++;
  }

  private close(pos: number): number {
    const n = --this.frameCount;
    this.text(pos, this.fInnerEnd[n] + 1);
    if (!this.fClosed[n]) {
      const key = this.fKey[n];
      if (key >= 0) this.openByKey[key]--;
      if (key === Tag.Table) this.openTables--;
      this.putEndTag(this.fName[n]);
    }
    return Math.max(pos, this.fEnd[n] + 1);
  }

  // ----- text -----

  /**
   * `source[from..to)` as text: what is left of markup in it (end tags, a tag the parser did not record, a tag cut
   * off at the end) is dropped, character references are decoded, and '&', '<', '>' and U+00A0 are written as
   * references.
   */
  private text(from: number, to: number): void {
    const s = this.src;
    if (to > s.length) to = s.length;
    if (to <= from) return;

    let run = from;
    let i = from;
    while (i < to) {
      // the next special char: found by the regex engine, which is much faster than a loop here. Every range of
      // text but the last ends right before a '<', so the search does not run far past the range.
      textSpecial.lastIndex = i;
      i = textSpecial.test(s) ? textSpecial.lastIndex - 1 : s.length;
      if (i >= to) break;
      const c = s.charCodeAt(i);
      if (i > run) this.putRange(s, run, i);

      if (c === 60) {
        if (isMarkupStart(s, i, to)) {
          const close = s.indexOf('>', i + 1);
          if (close < 0 || close >= to) return; // an unfinished tag: the rest is markup
          i = close + 1;
          run = i;
          continue;
        }
        this.put('&lt;');
      } else if (c === 38) {
        let [consumed, decoded] = decodeReference(s, i + 1);
        if (consumed > 0 && i + 1 + consumed > to) [consumed, decoded] = decodeReference(s.slice(i + 1, to), 0);
        if (consumed > 0) {
          for (let k = 0; k < decoded.length; k++) this.putEscaped(decoded.charCodeAt(k));
          i += consumed + 1;
          run = i;
          continue;
        }
        this.put('&amp;');
      } else if (c === 62) {
        this.put('&gt;');
      } else if (c === 13) {
        // a browser reads CR LF and a lone CR as LF
        if (i + 1 >= to || s.charCodeAt(i + 1) !== 10) this.out += '\n';
      } else {
        this.put('&nbsp;');
      }
      i++;
      run = i;
    }
    if (to > run) this.putRange(s, run, to);
  }

  private putEscaped(c: number): void {
    const e = escaped(c);
    if (e === '') this.putChar(c);
    else this.put(e);
  }

  // ----- tags and attributes -----

  private openTag(name: string, key: number, node: HtmlNode): void {
    const s = this.src;
    const policy = this.policy;
    this.out += '<' + name;

    const openEnd = Math.min(node.innerStart > 0 && node.innerEnd > 0 ? node.innerStart - 1 : node.end, s.length);
    const isLink = key === Tag.A;
    const isImage = key === Tag.Img;
    let hasHref = false;

    // The names written, to write each one once: a browser keeps the first of the same name.
    const written = this.written;
    written.length = 0;

    const lazySource = isImage && policy.lazyImages ? this.lazySource(node.start, openEnd) : null;

    let pos = attributesStart(s, node.start, openEnd);
    while ((pos = nextAttribute(s, pos, openEnd)) >= 0) {
      const rawName = s.slice(scanNameStart, scanNameEnd);
      if (!isAttributeName(rawName)) continue;
      if (rawName.length >= 2 && (rawName.charCodeAt(0) | 0x20) === 111 && (rawName.charCodeAt(1) | 0x20) === 110) continue; // event handlers
      const lower = lowerAscii(rawName); // an attribute name is ASCII here
      if (lower === 'srcdoc') continue;
      if (isLink && policy.linkRel !== null && lower === 'rel') continue;

      const data = lower.length > 5 && lower.startsWith('data-');
      if (!(data && policy.dataAttributes) && !policy.attributes.has(lower)) continue;

      if (written.indexOf(lower) >= 0) continue;

      const hasValue = scanValueStart >= 0;
      const rawValue = hasValue ? s.slice(scanValueStart, scanValueEnd) : '';
      let value: string | null;
      if (isImage && lazySource !== null && lower === 'src') {
        value = this.checkUrl(lazySource, true);
        if (value === null) continue;
      } else if (lower === 'style') {
        value = hasValue ? this.sanitizeStyle(decodeAttribute(rawValue)) : null;
        if (value === null || value === '') continue;
      } else if (policy.urlAttributes.has(lower)) {
        if (!hasValue) continue;
        value = lower === 'srcset'
          ? this.checkSrcset(decodeAttribute(rawValue))
          : this.checkUrl(decodeAttribute(rawValue), isImage && lower === 'src');
        if (value === null) continue;
        if (isLink && lower === 'href') hasHref = true;
      } else {
        value = hasValue ? decodeAttribute(rawValue) : null;
      }

      if (written.length < 32) written.push(lower);
      this.writeAttribute(lower, value);
    }

    if (lazySource !== null && written.indexOf('src') < 0) {
      const lazy = this.checkUrl(lazySource, true);
      if (lazy !== null) this.writeAttribute('src', lazy);
    }

    if (isLink && hasHref && policy.linkRel !== null) this.writeAttribute('rel', policy.linkRel);

    this.out += '>';
  }

  /** name is in lower case. */
  private writeAttribute(name: string, value: string | null): void {
    if (value === null) {
      this.out += ' ' + name;
    } else if (!attributeSpecial.test(value)) {
      this.out += ' ' + name + '="' + value + '"';
    } else {
      this.out += ' ' + name + '="';
      for (let i = 0; i < value.length; i++) this.putEscaped(value.charCodeAt(i));
      this.out += '"';
    }
  }

  /**
   * The address of a lazy image (data-src, data-original, ...) when its src is missing or a placeholder (a data:
   * URL, a "blank" or "loading" picture). Null when the image has its own.
   */
  private lazySource(tagStart: number, openEnd: number): string | null {
    const s = this.src;
    let src: string | null = null;
    let lazy: string | null = null;
    let pos = attributesStart(s, tagStart, openEnd);
    while ((pos = nextAttribute(s, pos, openEnd)) >= 0) {
      if (scanValueStart < 0 || scanValueEnd === scanValueStart) continue;
      const name = fold(s.slice(scanNameStart, scanNameEnd));
      const value = s.slice(scanValueStart, scanValueEnd);
      if (name === 'src') {
        src ??= decodeAttribute(value);
      } else if (lazy === null && lazyNames.indexOf(name) >= 0) {
        const decoded = trimSpace(decodeAttribute(value));
        if (decoded.length > 0 && !startsWithFold(decoded, 0, 'data:')) lazy = decoded;
      }
    }

    if (lazy === null) return null;
    if (src === null || trimSpace(src) === '') return lazy;

    const t = trimSpace(src);
    if (startsWithFold(t, 0, 'data:')) return lazy;
    const folded = fold(t);
    for (const w of placeholderWords) if (folded.indexOf(w) >= 0) return lazy;
    return null;
  }

  // ----- URLs -----

  /**
   * The URL to write, or null to leave the attribute out: a URL with a scheme must have an allowed one; a relative
   * URL is kept, made absolute when the options ask for it and the page has an address.
   */
  private checkUrl(decoded: string, imageSource: boolean): string | null {
    // As a browser reads a URL: no leading and trailing C0 controls and spaces, no tabs and line breaks anywhere.
    let value = trimControls(decoded);
    if (/[\t\n\r]/.test(value)) value = value.replace(/[\t\n\r]/g, '');
    if (value.length === 0) return value;

    switch (scheme(value)) {
      case invalid:
        return null;
      case present: {
        const sch = fold(value.slice(0, schemeColon));
        if (this.policy.schemes.has(sch)) return value;
        if (imageSource && this.policy.dataImages && sch === 'data' && isDataImage(value)) return value;
        return null;
      }
      default:
        return this.policy.absoluteUrls ? this.absolute(value) : value;
    }
  }

  private absolute(rel: string): string {
    const base = this.document.base;
    if (base === null) return rel;
    const absolute = resolveRelative(base, rel);
    if (absolute === null) return rel;
    // made from the page's own address, so its scheme is the page's: still checked, as every other one is
    return scheme(absolute) === present && this.policy.schemes.has(fold(absolute.slice(0, schemeColon))) ? absolute : rel;
  }

  /** The candidates of a srcset with an allowed URL, joined with ", "; null when none is left. */
  private checkSrcset(s: string): string | null {
    const parts: string[] = [];
    let i = 0;
    while (i < s.length) {
      while (i < s.length && (isUnicodeSpace(s.charCodeAt(i)) || s.charCodeAt(i) === 44)) i++;
      if (i >= s.length) break;

      const urlStart = i;
      while (i < s.length && !isUnicodeSpace(s.charCodeAt(i))) i++;
      let urlEnd = i;
      let descriptor = '';
      if (s.charCodeAt(urlEnd - 1) === 44) {
        while (urlEnd > urlStart && s.charCodeAt(urlEnd - 1) === 44) urlEnd--;
      } else {
        const descriptorStart = i;
        while (i < s.length && s.charCodeAt(i) !== 44) i++;
        descriptor = trimSpace(s.slice(descriptorStart, i));
      }

      if (urlEnd === urlStart) continue;
      const url = s.slice(urlStart, urlEnd);
      // a data: URL holds commas: its candidate cannot be split from the next one safely
      if (startsWithFold(url, 0, 'data:')) return parts.length > 0 ? parts.join(', ') : null;

      const checked = this.checkUrl(url, false);
      if (checked !== null && checked.length > 0) parts.push(descriptor === '' ? checked : checked + ' ' + descriptor);
    }
    return parts.length > 0 ? parts.join(', ') : null;
  }

  // ----- CSS -----

  /**
   * The declarations of a style attribute with an allowed property and a plain value, as "name: value; ...". A value
   * is plain when it has no backslash (no CSS escapes), no comment, no '<', no ';' in quotes, its quotes are paired,
   * and it calls no function that loads or runs something (url, image, expression, ...).
   */
  private sanitizeStyle(css: string): string | null {
    if (css.length === 0) return null;

    let result: string | null = null;
    for (const declaration of css.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon <= 0) continue;

      const name = trimSpace(declaration.slice(0, colon));
      const value = trimSpace(declaration.slice(colon + 1));
      if (name === '' || value === '' || !isCssName(name) || !this.policy.cssProperties.has(lowerAscii(name)) || !isPlainCssValue(value)) continue;

      const entry = lowerAscii(name) + ': ' + value;
      result = result === null ? entry : result + '; ' + entry;
    }
    return result;
  }
}

/** @internal The document sanitized (see HtmlDocument.sanitize). */
export function documentSanitize(document: HtmlDocument, options: SanitizeOptions | SanitizeOptionsInit | null | undefined,
  reparse: (html: string, url: string) => HtmlDocument): string {
  // A page that starts with "<?xml" is parsed as XML, without the rules by which HTML closes tags (a <p> before a
  // <div>). A browser reads the result as HTML, and there "<?xml ...>" is a comment: so is "<!xml ...>", which keeps
  // the parser in HTML.
  const source = document.source;
  let start = 0;
  while (start < source.length && (isUnicodeSpace(source.charCodeAt(start)) || source.charCodeAt(start) === 0xfeff)) start++;
  if (startsWithFold(source, start, '<?xml')) {
    const html = source.slice(0, start + 1) + '!' + source.slice(start + 2);
    return documentSanitize(reparse(html, document.url), options, reparse);
  }

  const writer = new SanitizerWriter(document, sanitizerPolicy(options));
  writer.writeDocument();
  return writer.toString();
}

/** @internal The tag with its content sanitized (see HtmlNode.sanitize). */
export function nodeSanitize(node: HtmlNode, options?: SanitizeOptions | SanitizeOptionsInit | null): string {
  const writer = new SanitizerWriter(node.document, sanitizerPolicy(options));
  writer.writeTag(node.index);
  return writer.toString();
}
