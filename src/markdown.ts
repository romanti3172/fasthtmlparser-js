// HTML → Markdown (CommonMark with the GitHub tables, strikethrough and task lists) in one pass over the tag list.
// Port of Core/Markdown/MarkdownConverter*.cs from z3l.FastHtmlParser: the same output, char for char.
//
// The tags are read as the parser recorded them, in document order; the text is what the source has between them.
// Elements that end with something (a block, a list item, "**") are kept on a stack of frames, by their position
// in the source; all others (span, font, custom tags) need nothing: their end tags are skipped as markup in the text.
// What is written before a piece of content (a line break, a blank line, the indent of a list, its marker, "**")
// is only noted and written when the content comes, so empty elements give nothing and no line ends with a space.
// The time and the size of the result grow linearly with the page on any markup.
//
// The result is built in a buffer of UTF-16 code units, as .NET counts chars: positions, lengths and the
// char tests (punctuation, letters, whitespace) are per code unit, as in the original.

import { indexFold, isUnicodeSpace, startsWithFold } from './chars.ts';
import { AttrScanner, openTagEnd } from './attr.ts';
import { decode, decodeReference, needsDecoding } from './decode.ts';
import { correctLink } from './links.ts';
import { Tag, tagCount } from './names.ts';
import { isMarkupStart, rawTextEnds } from './parse.ts';
import { skipMarkup } from './text.ts';
import type { HtmlDocument, HtmlNode } from './document.ts';

/** What `markdown()` keeps of a page besides its text. */
export interface MarkdownOptions {
  /** Links are written as `[text](address)`; false keeps only their text. Default: true. */
  links?: boolean;
  /** Images are written as `![alt](address)`; false leaves them out. Default: true. */
  images?: boolean;
}

/** @internal The whole document as Markdown. */
export function documentMarkdown(document: HtmlDocument, options?: MarkdownOptions): string {
  return convert(document, 0, -1, 0, 0x7fffffff, options);
}

/** @internal A tag as Markdown: the tag itself with its content. */
export function nodeMarkdown(node: HtmlNode, options?: MarkdownOptions): string {
  return convert(node.document, node.index, node.index, node.start, node.end, options);
}

/**
 * The Markdown of `source[start..end]`; first is the first tag that starts in it, root the tag that was asked for, or -1.
 */
function convert(document: HtmlDocument, first: number, root: number, start: number, end: number, options?: MarkdownOptions): string {
  const source = document.source;
  if (end >= source.length) end = source.length - 1;
  if (start > end) return '';

  const converter = new MarkdownConverter(document, options?.links ?? true, options?.images ?? true, end - start + 1);
  converter.run(first, root, start, end);
  return converter.result();
}

// ----- what a tag is in Markdown -----

const Inline = 0; // span, font, label, custom tags, ...: only its content counts
const Skip = 1; // script, style, head, svg, select, ...: nothing of it is text of the page
const Block = 2; // div, p, section, ...: a paragraph of its own
const Heading = 3; // h1-h6
// inline pairs, in this order (see the wrappers)
const Strong = 4;
const Em = 5;
const Del = 6;
const Sub = 7;
const Sup = 8;
const Quote = 9;
const Link = 10;
const Image = 11;
const Code = 12; // code, kbd, samp, tt
const Pre = 13; // pre, listing, xmp, plaintext
const Br = 14;
const Hr = 15;
const List = 16; // ul, menu, dir
const OrderedList = 17;
const ListItem = 18;
const Blockquote = 19;
const Term = 20; // dt
const Definition = 21; // dd
const Table = 22;
const TableRow = 23;
const TableCell = 24; // td, th
const TablePart = 25; // thead, tbody, tfoot
const Caption = 26;
const Input = 27;

/** The kind of every tag, by its value. */
const kindOf: Uint8Array = (() => {
  const kinds = new Uint8Array(tagCount); // Inline
  const set = (kind: number, ...tags: number[]) => {
    for (const t of tags) kinds[t] = kind;
  };
  set(Skip,
    // not shown by a browser
    Tag.Head, Tag.Title, Tag.Script, Tag.Style, Tag.Noscript, Tag.Template,
    Tag.Noframes, Tag.Noembed, Tag.Comment, Tag.Doctype, Tag.XmlDeclaration,
    Tag.Meta, Tag.Link, Tag.Base, Tag.Basefont, Tag.Bgsound, Tag.Param,
    Tag.Source, Tag.Track, Tag.Col, Tag.Colgroup, Tag.Datalist, Tag.Wbr,
    Tag.Area, Tag.Map, Tag.Frame, Tag.Frameset, Tag.Nextid, Tag.Spacer,
    // shown, but not as text: pictures, players, form controls
    Tag.Svg, Tag.Canvas, Tag.Iframe, Tag.Embed, Tag.Object, Tag.Applet,
    Tag.Audio, Tag.Video, Tag.Select, Tag.Option, Tag.Optgroup, Tag.Textarea,
    Tag.Keygen, Tag.Isindex, Tag.Progress, Tag.Meter);
  set(Block,
    Tag.Html, Tag.Body, Tag.P, Tag.Div, Tag.Section, Tag.Article, Tag.Aside,
    Tag.Nav, Tag.Header, Tag.Footer, Tag.Main, Tag.Address, Tag.Figure,
    Tag.Figcaption, Tag.Form, Tag.Fieldset, Tag.Legend, Tag.Details, Tag.Summary,
    Tag.Dialog, Tag.Dl, Tag.Hgroup, Tag.Search, Tag.Center, Tag.Marquee,
    Tag.Multicol);
  set(Heading, Tag.H1, Tag.H2, Tag.H3, Tag.H4, Tag.H5, Tag.H6);
  set(Strong, Tag.Strong, Tag.B);
  set(Em, Tag.Em, Tag.I, Tag.Cite, Tag.Dfn, Tag.Var);
  set(Del, Tag.Del, Tag.S, Tag.Strike);
  set(Sub, Tag.Sub);
  set(Sup, Tag.Sup);
  set(Quote, Tag.Q);
  set(Link, Tag.A);
  set(Image, Tag.Img);
  set(Code, Tag.Code, Tag.Kbd, Tag.Samp, Tag.Tt);
  set(Pre, Tag.Pre, Tag.Listing, Tag.Xmp, Tag.Plaintext);
  set(Br, Tag.Br);
  set(Hr, Tag.Hr);
  set(List, Tag.Ul, Tag.Menu, Tag.Dir);
  set(OrderedList, Tag.Ol);
  set(ListItem, Tag.Li);
  set(Blockquote, Tag.Blockquote);
  set(Term, Tag.Dt);
  set(Definition, Tag.Dd);
  set(Table, Tag.Table);
  set(TableRow, Tag.Tr);
  set(TableCell, Tag.Td, Tag.Th);
  set(TablePart, Tag.Thead, Tag.Tbody, Tag.Tfoot);
  set(Caption, Tag.Caption);
  set(Input, Tag.Input);
  return kinds;
})();

// ----- chars -----

// Unicode classes of a UTF-16 code unit as .NET reads a char, looked up once per char.
const classPunctuation = 2; // char.IsPunctuation
const classSymbol = 4; // char.IsSymbol
const classLetterOrDigit = 8; // char.IsLetterOrDigit
let charClasses: Uint8Array | null = null;
const punctuationPattern = /^\p{P}$/u;
const symbolPattern = /^\p{S}$/u;
const letterOrDigitPattern = /^[\p{L}\p{Nd}]$/u;

function charClass(c: number): number {
  const classes = (charClasses ??= new Uint8Array(65536));
  let v = classes[c]!;
  if (v === 0) {
    const s = String.fromCharCode(c); // a lone surrogate matches none of them, as in .NET
    v = 1;
    if (punctuationPattern.test(s)) v |= classPunctuation;
    if (symbolPattern.test(s)) v |= classSymbol;
    if (letterOrDigitPattern.test(s)) v |= classLetterOrDigit;
    classes[c] = v;
  }
  return v;
}

/** char.IsPunctuation(c) || char.IsSymbol(c). */
function isPunctuationOrSymbol(c: number): boolean {
  if (c < 128) return asciiPunctuationOrSymbol[c] === 1;
  return (charClass(c) & (classPunctuation | classSymbol)) !== 0;
}

const asciiPunctuationOrSymbol = (() => {
  const t = new Uint8Array(128);
  for (const ch of '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~') t[ch.charCodeAt(0)] = 1;
  return t;
})();

function isLetterOrDigit(c: number): boolean {
  if (c < 128) return (c >= 48 && c <= 57) || ((c | 0x20) >= 97 && (c | 0x20) <= 122);
  return (charClass(c) & classLetterOrDigit) !== 0;
}

/** A punctuation char for the rules of emphasis: Unicode punctuation and symbols (an emoji is one). */
function isPunctuation(c: number): boolean {
  return isPunctuationOrSymbol(c) || (c >= 0xd800 && c <= 0xdfff);
}

function isSpace(c: number): boolean {
  return c <= 32 || isUnicodeSpace(c);
}

function isAsciiLetter(c: number): boolean {
  return (c | 0x20) >= 97 && (c | 0x20) <= 122;
}

function isAsciiDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isAsciiLetterOrDigit(c: number): boolean {
  return isAsciiDigit(c) || isAsciiLetter(c);
}

/** ReadOnlySpan.Trim(): char.IsWhiteSpace at both ends. */
function trim(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && isUnicodeSpace(s.charCodeAt(start))) start++;
  while (end > start && isUnicodeSpace(s.charCodeAt(end - 1))) end--;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}

function trimEnd(s: string): string {
  let end = s.length;
  while (end > 0 && isUnicodeSpace(s.charCodeAt(end - 1))) end--;
  return end === s.length ? s : s.slice(0, end);
}

/** Equals(…, StringComparison.OrdinalIgnoreCase) for an ASCII name. */
function equalsName(s: string, name: string): boolean {
  return s.length === name.length && startsWithFold(s, 0, name);
}

function decoded(raw: string): string {
  return needsDecoding(raw) ? decode(raw, true) : raw;
}

function longestRun(text: string, c: string): number {
  let longest = 0;
  for (let i = text.indexOf(c); i >= 0; ) {
    let run = 1;
    while (i + run < text.length && text[i + run] === c) run++;
    if (run > longest) longest = run;
    i = text.indexOf(c, i + run);
  }
  return longest;
}

/** Whether the tag at i is a <br>. */
function isLineBreakTag(text: string, i: number): boolean {
  if (i + 3 >= text.length) return false;
  if ((text.charCodeAt(i + 1) | 0x20) !== 98 || (text.charCodeAt(i + 2) | 0x20) !== 114) return false;
  const c = text.charCodeAt(i + 3);
  return c === 62 || c === 47 || isUnicodeSpace(c);
}

const languageChars = (() => {
  const t = new Uint8Array(128);
  for (const ch of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+-#._') t[ch.charCodeAt(0)] = 1;
  return t;
})();

const plainPathChars = (() => {
  const t = new Uint8Array(128);
  for (const ch of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~/?=&#+,;') t[ch.charCodeAt(0)] = 1;
  return t;
})();

function onlyChars(s: string, table: Uint8Array): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 128 || table[c] === 0) return false;
  }
  return true;
}

/** The language of `class="language-x"` or `lang-x`; "" when there is none. */
function languageOf(classes: string): string {
  let i = 0;
  const n = classes.length;
  while (i < n) {
    while (i < n && isUnicodeSpace(classes.charCodeAt(i))) i++;
    const start = i;
    while (i < n && !isUnicodeSpace(classes.charCodeAt(i))) i++;
    const length = i - start;
    if (length === 0) continue;

    const prefix = startsWithFold(classes, start, 'language-') ? 9 : startsWithFold(classes, start, 'lang-') ? 5 : 0;
    if (prefix === 0 || length === prefix || length > prefix + 32) continue;

    const name = classes.slice(start + prefix, i);
    if (!onlyChars(name, languageChars)) continue;
    return name;
  }
  return '';
}

/**
 * A link that is made absolute by putting it after the address of the site or of the folder of the page:
 * a path of plain chars with nothing to resolve in it (no "." or ".." names, no "//", no percent-escapes),
 * that starts with "/" or with a name.
 */
function isPlainPath(link: string): boolean {
  const first = link.charCodeAt(0);
  if (first === 47 ? link.length > 1 && link.charCodeAt(1) === 47 : !isAsciiLetterOrDigit(first)) return false;
  if (!onlyChars(link, plainPathChars)) return false;

  // a name that is or ends with a dot, an empty name, an empty query or fragment
  const last = link[link.length - 1];
  return !link.includes('/.') && !link.includes('./') && !link.includes('//') && last !== '.' && last !== '?' && last !== '#'
    && !link.includes('.?') && !link.includes('.#');
}

/** An address worth writing: not a script and not a file packed into the page. */
function isUsableUrl(url: string): boolean {
  if (url === '') return false;

  // every scheme left out has a ':' among its first chars
  const colon = url.slice(0, 12).indexOf(':');
  if (colon < 0) return true;

  const scheme = url.slice(0, colon);
  return !equalsName(scheme, 'javascript') && !equalsName(scheme, 'vbscript') && !equalsName(scheme, 'data');
}

/** How many "(" are open after url; -1 when a ")" has none. */
function countParentheses(url: string, open: number): number {
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c === 40) open++;
    else if (c === 41 && --open < 0) return -1;
  }
  return open;
}

/** Whether the text from i on has only what a rule ("---"), a heading underline ("===") or a table delimiter row is made of. */
function isRuleLine(text: string, i: number): boolean {
  for (; i < text.length; i++) {
    const c = text.charCodeAt(i);
    // - = _ * | : space tab
    if (c !== 45 && c !== 61 && c !== 95 && c !== 42 && c !== 124 && c !== 58 && c !== 32 && c !== 9) return false;
  }
  return true;
}

/** Whether the '[' at i starts "[ ]" or "[x]". */
function isTaskBox(text: string, i: number): boolean {
  let end = i + 1;
  if (end < text.length && (text.charCodeAt(end) | 0x20) === 120) {
    end++;
  } else {
    while (end < text.length && isSpace(text.charCodeAt(end))) end++; // written as one space
    if (end === i + 1) return false;
  }
  return end < text.length && text.charCodeAt(end) === 93;
}

/** Whether the '&' at i starts what looks like a character reference: "&copy;", "&#169;". */
function isReference(text: string, i: number): boolean {
  let start = i + 1;
  if (start < text.length && text.charCodeAt(start) === 35) start++;

  let end = start;
  while (end < text.length && end - start < 32 && isAsciiLetterOrDigit(text.charCodeAt(end))) end++;
  return end > start && end < text.length && text.charCodeAt(end) === 59;
}

// The chars that may need a backslash wherever they stand. '#', '-', '+', '>', '=' and digits only start
// something at the start of a block: see blockStartAt.
const special = (() => {
  const t = new Uint8Array(128);
  for (const ch of '\\`*_[]<&|~') t[ch.charCodeAt(0)] = 1;
  return t;
})();

// What separates the next content from what is written, in rising order.
const None = 0;
const Hard = 1; // <br>: a line break inside a paragraph
const Line = 2; // the next line: a list item, a table row
const Blank = 3; // a blank line: the next block

// Deeper lists and quotes are not indented any more: every line of a page starts with at most this much,
// whatever the page nests (32 lists numbered from 999,999,999 would put 352 chars before every line).
const maxPrefixDepth = 32;
const maxPrefixWidth = 64;

const markerBullet = 1;
const markerDefinition = 2;
const markerNumber = 3; // + the number

const maxListNumber = 999_999_999; // CommonMark: at most nine digits

// What makes "**" before or after it count as emphasis where the text alone would not; nothing of it is shown.
const emptyComment = '<!---->';

// A frame: the fields of an open element, in a row of frameSize numbers.
const frameSize = 6;
const fEnd = 0; // the last char of the element
const fInnerEnd = 1; // the last char of its content
const fKind = 2;
const fA = 3; // what its kind needs: a list its next number (-1: bullets), the list around it, its marker
const fB = 4;
const fC = 5;

const maxInt = 0x7fffffff;

const utf16 = (() => {
  try {
    // the buffer is read as little-endian bytes: only where the platform stores numbers that way
    return new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true }) : null;
  } catch {
    return null;
  }
})();

function charsToString(buf: Uint16Array, length: number): string {
  if (utf16 !== null && length > 64) {
    try {
      return utf16.decode(buf.subarray(0, length));
    } catch {
      // a lone surrogate: kept as it is, as in a .NET string
    }
  }
  let out = '';
  for (let i = 0; i < length; i += 8192) {
    out += String.fromCharCode.apply(null, buf.subarray(i, Math.min(length, i + 8192)) as unknown as number[]);
  }
  return out;
}

// The output buffer of the last conversion, reused by the next one (a conversion runs to its end synchronously).
let spare: Uint16Array | null = null;
const maxSpare = 1 << 20;

interface TableScan {
  rows: number;
  columns: number;
  cells: number;
  column: number;
  rowEnd: number;
  rowCells: number;
  rowOpen: boolean;
  rowInHead: boolean;
  rowAllHeadings: boolean;
  headerRow: boolean;
  blocks: boolean;
  spans: boolean;
}

class MarkdownConverter {
  // the page
  private readonly document: HtmlDocument;
  private readonly nodes: readonly HtmlNode[];
  private readonly source: string;
  private readonly links: boolean;
  private readonly images: boolean;
  private pageRead = false;
  private pageSite: string | null = null; // "https://example.com": what a link that starts with "/" is put after
  private pageFolder: string | null = null; // "https://example.com/dir/": the same for a link that starts with a name
  private resolvedPrefix: string | null = null; // the prefix of the address resolveUrl returned last

  // the result
  private buf: Uint16Array;
  private len = 0;

  // the open elements
  private frames = new Int32Array(32 * frameSize);
  private frameCount = 0;
  private listFrame = -1; // the innermost open list, or -1
  private lastListEnd = -1; // the length of the result when the last list ended: nothing is written since if it is the same
  private lastListDepth = 0; // the prefixes around that list
  private lastListOrdered = false;
  private lastListOther = false; // it had the other marker

  // what is written before the next content
  private brk = None;
  private breakDepth = maxInt; // how many of the prefixes the blank line keeps: those of the outermost block that asked for it
  private pendingSpace = false; // whitespace seen: one space before the next text
  private lineEmpty = true; // nothing is written on the line (in the table cell) yet: no space goes there
  private blockStart = true; // the next char is where Markdown looks for "#", "-", "1." and the like
  private headingPending = 0; // the level of a heading whose "## " is not written yet
  private headingStart = 0; // where the text of the heading starts in the result
  private inHeading = false;

  // the prefixes of the lines: lists and quotes
  private readonly prefixWidths = new Int32Array(maxPrefixDepth); // of a list item: its indent; 0: a quote, "> "
  private readonly prefixMarkers = new Int32Array(maxPrefixDepth); // the marker that takes the place of the indent on the first line; 0 when it is written
  private readonly prefixOther = new Uint8Array(maxPrefixDepth); // "*" and "1)" in place of "-" and "1.": the list comes right after another one of its kind
  private prefixCount = 0;
  private prefixWidth = 0; // the chars they put before every line
  private markerPending = 0; // markers not written yet
  private cellPrefixBase = 0; // the prefixes from here on are of lists inside the open table cell

  // The open inline pairs, outermost first. A pair starts with the first content inside it and ends with its element,
  // or before a block ends (then it starts again with the next content): the written ones are always the outer ones.
  private readonly wrapKinds = new Uint8Array(8);
  private readonly wrapOpened = new Uint8Array(8); // its start is written
  private wrapCount = 0;
  private wrapsOpened = 0;
  private wrapsToOpen = 0;
  private active = 0; // a bit per kind: <b><b>x</b></b> is one pair
  private lastClose = Inline; // the "**", "*" or "~~" written last, to join it with the same one starting right after
  private lastClosePosition = 0;
  private linkDepth = 0; // inside the text of a link or of an image: brackets are escaped
  private bracket = -2; // where the last plain ']' is in the result
  private closeRisk = 0; // 1: the "**", "*" or "~~" written last comes after a punctuation char, see beginContentSlow
  private closePosition = 0; // where that marker ends in the result
  private closeMarker = 0; // its char
  private linkUrl = ''; // of the open link
  private linkPrefix: string | null = null; // what its address is put after, see resolveUrl
  private titleStart = 0; // its title in the source
  private titleLength = 0;

  // One table at a time: a table with a table inside is not written as a table.
  private tEnd = 0; // the last char of the table
  private tColumns = 0; // of its widest row
  private tRows = 0; // rows written
  private tColumn = 0; // in the open row: where the next cell goes
  private tRowEnd = 0; // the last char of the open row
  private tRowOpen = false;
  private tHeaderRow = false; // the first row is the heading row
  private tSpans = false; // a cell has a colspan or a rowspan
  private inTable = false;
  private gap = false; // in a table, outside its cells: nothing there is text of the table
  private cellDepth = 0; // 1 inside a cell
  private covered = new Int32Array(0); // per column, the rows below the current one that a cell with a rowspan covers
  private coveredCount = 0;

  // The cells that may still be written without content, to make the rows of a table even. A row of 1000 columns
  // (colspan="1000") above 50,000 short rows would otherwise make megabytes of "|  |" out of a small page.
  private padBudget: number;

  constructor(document: HtmlDocument, links: boolean, images: boolean, length: number) {
    this.document = document;
    this.nodes = document.nodes;
    this.source = document.source;
    this.links = links;
    this.images = images;
    const size = Math.max(256, length >> 1);
    this.buf = spare !== null && spare.length >= size ? spare : new Uint16Array(size);
    spare = null;
    this.padBudget = 4 * length + 4096;
  }

  result(): string {
    const result = this.len === 0 ? '' : charsToString(this.buf, this.len);
    // kept for the next conversion, as .NET rents the buffer from a pool; not a big one
    if (this.buf.length <= maxSpare && (spare === null || spare.length < this.buf.length)) spare = this.buf;
    return result;
  }

  // ----- the open elements -----

  private push(node: HtmlNode, kind: number, a = 0, b = 0, c = 0): void {
    let f = this.frameCount * frameSize;
    if (f === this.frames.length) {
      const bigger = new Int32Array(this.frames.length * 2);
      bigger.set(this.frames);
      this.frames = bigger;
    }
    const frames = this.frames;
    frames[f++] = node.end;
    frames[f++] = node.innerEnd;
    frames[f++] = kind;
    frames[f++] = a;
    frames[f++] = b;
    frames[f] = c;
    this.frameCount++;
  }

  run(first: number, root: number, start: number, end: number): void {
    const nodes = this.nodes;
    const count = nodes.length;
    let pos = start; // the source is written up to here

    for (let i = first; i < count; i++) {
      const node = nodes[i]!;
      const tagStart = node.start;
      if (tagStart > end) break;

      while (this.frameCount > 0 && this.frames[(this.frameCount - 1) * frameSize + fEnd]! < tagStart) pos = this.closeFrame(pos);
      this.text(pos, tagStart);

      // a tag without an end (<br>, <img>, a comment) has no content
      const container = node.innerStart > 0 && node.innerEnd > 0;
      pos = container ? node.innerStart : node.end + 1;

      const key = node.key;
      if (key < 0) continue; // a custom tag: only its content counts

      const kind = kindOf[key]!;
      if (kind === Inline) continue;

      if (this.inTable && this.tRowOpen && this.cellDepth === 0 && tagStart > this.tRowEnd) this.endRow();

      if (this.openTag(i, node, kind, container, i === root)) {
        // written as a whole, or left out: the tags inside it are passed over
        const nodeEnd = node.end;
        pos = nodeEnd + 1;
        while (i + 1 < count && nodes[i + 1]!.start <= nodeEnd) i++;
      }
    }

    while (this.frameCount > 0) pos = this.closeFrame(pos);
    this.text(pos, end + 1);
  }

  /** Returns true when the element is done with: its content is not to be read as tags and text. */
  private openTag(index: number, node: HtmlNode, kind: number, container: boolean, isRoot: boolean): boolean {
    if (this.gap) {
      // Between the cells of a table only the parts of the table count, and what is wrapped around them (<b>, <a>).
      switch (kind) {
        case Table:
        case TableRow:
        case TableCell:
        case TablePart:
        case Caption:
        case Strong:
        case Em:
        case Del:
        case Sub:
        case Sup:
        case Quote:
        case Link:
          break;

        case Skip:
        case Code:
        case Pre:
          return true;

        default:
          return false;
      }
    }

    switch (kind) {
      case Skip:
        return !isRoot; // asked for directly (title.markdown()), it still gives its text

      case Block:
        this.break(Blank);
        if (container) this.push(node, Block);
        return false;

      case Heading:
        this.break(Blank);
        if (!container) return false;
        if (this.inHeading || this.cellDepth > 0) {
          this.push(node, Block);
          return false;
        }
        this.inHeading = true;
        this.headingPending = node.key - Tag.H1 + 1;
        this.push(node, Heading);
        return false;

      case Strong:
      case Em:
      case Del:
      case Sub:
      case Sup:
      case Quote:
        if (container && this.activate(kind)) this.push(node, kind);
        return false;

      case Link:
        // a link inside a link is its text
        if (container && this.links && (this.active & bit(Link)) === 0 && this.readLink(node) && this.activate(Link)) {
          this.push(node, Link);
        }
        return false;

      case Image:
        if (this.images) this.writeImage(node);
        return false;

      case Code:
        if (!container) return false;
        this.writeCode(node);
        return true;

      case Pre:
        if (!container) return false;
        if (this.inHeading || this.cellDepth > 0) {
          // one line there: a code span, set apart as a block is
          this.break(Blank);
          this.writeCode(node);
          this.break(Blank);
        } else {
          this.writePre(index, node);
        }
        return true;

      case Br:
        this.break(Hard);
        return false;

      case Hr:
        this.break(Blank);
        if (this.inHeading || this.cellDepth > 0) return false; // no rule in one line: what it separates is set apart
        this.startLine();
        this.write('---');
        this.lineEmpty = false;
        this.blockStart = false;
        this.break(Blank);
        return false;

      case List:
      case OrderedList: {
        // a list in a list item follows its text on the next line; any other list is a block of its own
        this.break(this.prefixCount > 0 && this.prefixWidths[this.prefixCount - 1] !== 0 ? Line : Blank);
        if (!container) return false;

        // Two lists of one kind with nothing between them would be read as one list:
        // the second one gets the other marker ("*" for "-", "1)" for "1.").
        const ordered = kind === OrderedList;
        const other = this.lastListEnd === this.len && this.lastListOrdered === ordered
          && this.lastListDepth === this.prefixCount && !this.lastListOther;

        this.push(node, List, ordered ? this.readStart(node) : -1, this.listFrame, other ? 1 : 0);
        this.listFrame = this.frameCount - 1;
        return false;
      }

      case ListItem: {
        this.break(Line);
        this.lastListEnd = -1;
        if (!container) return false;

        let marker = markerBullet;
        let width = 2;
        let other = false;
        if (this.listFrame >= 0) {
          const f = this.listFrame * frameSize;
          other = this.frames[f + fC] !== 0;
          const number = this.frames[f + fA]!;
          if (number >= 0) {
            marker = markerNumber + number;
            width = String(number).length + 2;
            if (number < maxListNumber) this.frames[f + fA] = number + 1;
          }
        }

        if (!this.canIndent(width)) {
          this.push(node, ListItem);
          return false;
        }

        this.pushPrefix(width, marker, other);
        this.push(node, ListItem, 1);
        return false;
      }

      case Blockquote:
        this.break(Blank);
        if (!container) return false;
        if (!this.canIndent(2) || this.inHeading || this.cellDepth > 0) {
          this.push(node, Block);
          return false;
        }
        this.pushPrefix(0, 0, false);
        this.push(node, Blockquote);
        return false;

      case Term:
        this.break(Blank);
        if (container) this.push(node, Term);
        return false;

      case Definition:
        this.break(Line);
        if (!container) return false;
        if (!this.canIndent(2)) {
          this.push(node, ListItem);
          return false;
        }
        this.pushPrefix(2, markerDefinition, false);
        this.push(node, ListItem, 1);
        return false;

      case Input:
        this.writeCheckbox(node);
        return false;

      case Table:
        this.openTable(index, node, container);
        return false;

      case TableRow:
        this.openRow(node, container);
        return false;

      case TableCell:
        this.openCell(node, container);
        return false;

      case Caption:
        return this.openCaption(node, container);

      default: // thead, tbody, tfoot
        return false;
    }
  }

  /** Ends the innermost open element; returns the position after it. */
  private closeFrame(pos: number): number {
    const f = --this.frameCount * frameSize;
    const frames = this.frames;
    const end = frames[f + fEnd]!;
    const kind = frames[f + fKind]!;
    const a = frames[f + fA]!;
    const b = frames[f + fB]!;
    const c = frames[f + fC]!;
    this.text(pos, frames[f + fInnerEnd]! + 1);

    switch (kind) {
      case Block:
        this.break(Blank);
        break;

      case Heading: {
        const written = this.headingPending === 0;
        this.inHeading = false;
        this.headingPending = 0;
        this.pendingSpace = false;
        this.break(Blank);
        if (written) this.escapeHeadingEnd();
        break;
      }

      case Strong:
      case Em:
      case Del:
      case Sub:
      case Sup:
      case Quote:
      case Link:
        this.deactivate(kind);
        break;

      case List:
        this.listFrame = b;
        this.lastListEnd = this.len;
        this.lastListOrdered = a >= 0;
        this.lastListOther = c !== 0;
        this.lastListDepth = this.prefixCount;
        this.break(Blank);
        break;

      case ListItem:
        // A blank line asked for at the end of an item (</p></li>, </ul></li>) is not one between the items.
        if (a !== 0 && this.popPrefix() && this.brk > Line) this.brk = Line;
        this.lastListEnd = -1; // a list in the next item is not a neighbour of the one that ended in this item
        this.break(Line);
        break;

      case Blockquote:
        this.popPrefix();
        this.break(Blank);
        break;

      case Term:
        this.break(Line);
        break;

      case Table:
        this.closeTable();
        break;

      case TableCell:
        this.closeCell(a, b);
        break;

      case Caption:
        this.break(Blank);
        this.gap = true;
        break;
    }

    return end + 1;
  }

  // ----- text -----

  /** Writes the source text [from, to): what is between two tags. */
  private text(from: number, to: number): void {
    if (to <= from || this.gap) return;

    let text = this.source.slice(from, to);
    if (text.indexOf('<') >= 0 || text.indexOf('&') >= 0) text = clean(text);
    this.writeText(text);
  }

  /**
   * The text of source[from..to): tags, comments and invisible content removed, character references decoded.
   * Whitespace is collapsed and trimmed, or with preserve kept as written (line breaks as LF, <br> as a line break).
   * raw: the content is text only, nothing in it is a tag or a character reference.
   */
  private collectText(from: number, to: number, preserve: boolean, raw: boolean): string {
    if (to <= from) return '';

    const text = this.source.slice(from, to);
    const n = text.length;
    const destination = new Uint16Array(n); // decoding never makes the text longer
    let length = 0;
    let space = false;

    for (let i = 0; i < n; i++) {
      let c = text.charCodeAt(i);
      if (c === 60 && !raw && isMarkupStart(text, i)) {
        if (preserve && isLineBreakTag(text, i)) destination[length++] = 10;

        const last = skipMarkup(text, i);
        if (last < 0) break;
        i = last;
        continue;
      }

      let second = -1;
      if (c === 38 && !raw) {
        const [consumed, value] = decodeReference(text, i + 1);
        if (consumed > 0) {
          c = value.charCodeAt(0);
          if (value.length === 2) second = value.charCodeAt(1);
          i += consumed;
        }
      }

      if (preserve) {
        if (c === 13) {
          // CR LF and a lone CR are line breaks, as a browser reads the page
          if (i + 1 < n && text.charCodeAt(i + 1) === 10) continue;
          c = 10;
        }
        destination[length++] = c;
      } else if (c <= 32 || isUnicodeSpace(c)) {
        space = length > 0;
        continue;
      } else {
        if (space) {
          destination[length++] = 32;
          space = false;
        }
        destination[length++] = c;
      }

      if (second >= 0) destination[length++] = second;
    }

    return length === 0 ? '' : charsToString(destination, length);
  }

  // ----- attributes -----

  /** The value of the first attribute with that name as written, or "". */
  private attribute(node: HtmlNode, name: string): string {
    const scanner = new AttrScanner(node);
    const source = this.source;
    while (scanner.next()) {
      if (scanner.nameLength === name.length && startsWithFold(source, scanner.nameStart, name)) {
        return scanner.valueStart < 0 ? '' : source.slice(scanner.valueStart, scanner.valueStart + scanner.valueLength);
      }
    }
    return '';
  }

  /** The number an ordered list starts with. */
  private readStart(node: HtmlNode): number {
    const value = trim(this.attribute(node, 'start'));
    if (value === '' || value.length > 9) return 1;

    let start = 0;
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      if (!isAsciiDigit(c)) return 1;
      start = start * 10 + (c - 48);
    }
    return start;
  }

  // ----- links and images -----

  /** Reads href and title of an <a>; false when it is not a link to write (no address, a script). */
  private readLink(node: HtmlNode): boolean {
    const source = this.source;
    let href = '';
    let hasHref = false;
    let hasTitle = false;
    let titleStart = 0;
    let titleLength = 0;

    const scanner = new AttrScanner(node);
    while (scanner.next()) {
      if (scanner.nameLength === 4) {
        if (hasHref || !startsWithFold(source, scanner.nameStart, 'href')) continue;
        hasHref = true;
        if (scanner.valueStart >= 0) href = source.slice(scanner.valueStart, scanner.valueStart + scanner.valueLength);
      } else if (scanner.nameLength === 5) {
        if (hasTitle || !startsWithFold(source, scanner.nameStart, 'title')) continue;
        hasTitle = true;
        if (scanner.valueStart >= 0) {
          titleStart = scanner.valueStart;
          titleLength = scanner.valueLength;
        }
      }
    }

    if (!hasHref) return false;

    const url = this.resolveUrl(href);
    if (!isUsableUrl(url)) return false;

    this.linkUrl = url;
    this.linkPrefix = this.resolvedPrefix;
    this.titleStart = titleStart;
    this.titleLength = titleLength;
    return true;
  }

  /**
   * The address as `href()` gives it: character references decoded and, when the page has a URL, made absolute:
   * resolvedPrefix, if there is one, followed by what is returned. "" for an empty address and for "#".
   */
  private resolveUrl(raw: string): string {
    this.resolvedPrefix = null;
    raw = trim(raw);
    if (raw === '' || raw === '#') return '';

    const decode_ = needsDecoding(raw);
    if (!decode_ && (startsWithFold(raw, 0, 'http://') || startsWithFold(raw, 0, 'https://'))) {
      return raw; // already what it would be resolved to
    }

    if (!this.pageRead) this.readPage();
    const base = this.document.base;
    if (base === null) return decode_ ? decode(raw, true) : raw;

    // Most links of a page are plain paths ("/catalogue/page-2.html", "item.html?id=5"): resolved, they are
    // the address of the site or of the folder of the page followed by the link as it is written.
    // Nothing is made for them; any other link is resolved as href() resolves it.
    if (!decode_ && isPlainPath(raw)) {
      const prefix = raw.charCodeAt(0) === 47 ? this.pageSite : this.pageFolder;
      if (prefix !== null) {
        this.resolvedPrefix = prefix;
        return raw;
      }
    }

    return correctLink(raw, this.document.url, base);
  }

  private readPage(): void {
    this.pageRead = true;
    const document = this.document;
    if (document.base === null) return;
    const prefix = (link: string): string | null => {
      const resolved = correctLink(link, document.url, document.base);
      return resolved.endsWith(link) ? resolved.slice(0, resolved.length - link.length) : null;
    };
    this.pageSite = prefix('/x');
    this.pageFolder = prefix('x');
  }

  private writeImage(node: HtmlNode): void {
    const source = this.source;
    let src = '';
    let lazy = '';
    let alt = '';
    let title = '';
    let lazyRank = 0;

    const scanner = new AttrScanner(node);
    while (scanner.next()) {
      if (scanner.valueStart < 0 || scanner.valueLength === 0) continue;

      const nameStart = scanner.nameStart;
      const value = (): string => source.slice(scanner.valueStart, scanner.valueStart + scanner.valueLength);
      switch (scanner.nameLength) {
        case 3:
          if (src === '' && startsWithFold(source, nameStart, 'src')) src = value();
          else if (alt === '' && startsWithFold(source, nameStart, 'alt')) alt = value();
          break;

        case 5:
          if (title === '' && startsWithFold(source, nameStart, 'title')) title = value();
          break;

        // Images loaded by a script when they scroll into view: the real address is in one of these,
        // and src, if there is one, is a placeholder.
        case 8:
          if (lazyRank < 3 && startsWithFold(source, nameStart, 'data-src')) {
            lazy = value();
            lazyRank = 3;
          }
          break;

        case 13:
          if (lazyRank < 2 && startsWithFold(source, nameStart, 'data-lazy-src')) {
            lazy = value();
            lazyRank = 2;
          } else if (lazyRank < 1 && startsWithFold(source, nameStart, 'data-original')) {
            lazy = value();
            lazyRank = 1;
          }
          break;
      }
    }

    let url = this.resolveUrl(lazy);
    if (!isUsableUrl(url)) {
      url = this.resolveUrl(src);
      if (!isUsableUrl(url)) return;
    }
    const prefix = this.resolvedPrefix;

    this.beginContent(33); // '!'
    this.write('![');
    this.lineEmpty = false;
    this.blockStart = false;

    const text = trim(decoded(alt));
    if (text !== '') {
      this.linkDepth++;
      this.writeText(text);
      this.linkDepth--;
      this.pendingSpace = false;
    }

    this.write('](');
    this.writeUrl(prefix, url);
    if (title !== '') this.writeTitle(title);
    this.writeChar(41); // ')'
  }

  /** A checkbox that starts a list item makes it a task: `- [x] done`. */
  private writeCheckbox(node: HtmlNode): void {
    if (this.prefixCount === 0) return;
    const marker = this.prefixMarkers[this.prefixCount - 1];
    if (marker === 0 || marker === markerDefinition) return;

    const source = this.source;
    let isCheckbox = false;
    let isChecked = false;
    const scanner = new AttrScanner(node);
    while (scanner.next()) {
      if (scanner.nameLength === 4 && scanner.valueStart >= 0 && startsWithFold(source, scanner.nameStart, 'type')) {
        isCheckbox = equalsName(trim(source.slice(scanner.valueStart, scanner.valueStart + scanner.valueLength)), 'checkbox');
      } else if (scanner.nameLength === 7 && startsWithFold(source, scanner.nameStart, 'checked')) {
        isChecked = true;
      }
    }

    if (!isCheckbox) return;

    this.beginContent(91); // '[': the marker of the item
    this.write(isChecked ? '[x]' : '[ ]');
    this.lineEmpty = false;
    this.blockStart = false;
    this.pendingSpace = true;
  }

  // ----- code -----

  /** <code>, <kbd>, <samp>, <tt>: a code span. */
  private writeCode(node: HtmlNode): void {
    const code = this.collectText(node.innerStart, node.innerEnd + 1, false, false);
    if (code === '') return;

    // the fence is one backtick longer than the longest run of them in the code
    const fence = longestRun(code, '`') + 1;
    const pad = code.charCodeAt(0) === 96 || code.charCodeAt(code.length - 1) === 96;

    this.beginContent(96);
    this.ensure(code.length * 2 + fence * 2 + 2);
    this.writeRepeat(96, fence);
    if (pad) this.writeChar(32);

    if (this.cellDepth > 0 && code.includes('|')) {
      // a table is split into cells before its code spans are read
      for (let i = 0; i < code.length; i++) {
        const c = code.charCodeAt(i);
        if (c === 124) this.writeChar(92);
        this.writeChar(c);
      }
    } else {
      this.write(code);
    }

    if (pad) this.writeChar(32);
    this.writeRepeat(96, fence);
    this.lineEmpty = false;
    this.blockStart = false;
  }

  /** <pre>: a fenced code block, with the language of `class="language-…"`. */
  private writePre(index: number, node: HtmlNode): void {
    // the content of <xmp> is text as written, with its tags and character references
    let code = this.collectText(node.innerStart, node.innerEnd + 1, true, rawTextEnds[node.key] !== '');

    // a line break right after <pre> is not part of its text
    if (code.charCodeAt(0) === 10) code = code.slice(1);
    code = trimEnd(code);
    if (code === '') return;

    const language = this.readLanguage(index, node);

    this.break(Blank);
    this.startLine();

    const fence = Math.max(3, longestRun(code, '`') + 1);
    this.writeRepeat(96, fence);
    this.write(language);

    let from = 0;
    for (;;) {
      const lineEnd = code.indexOf('\n', from);
      const line = lineEnd < 0 ? code.slice(from) : code.slice(from, lineEnd);

      this.newLine(line === '');
      this.write(line);

      if (lineEnd < 0) break;
      from = lineEnd + 1;
    }

    this.newLine(false);
    this.writeRepeat(96, fence);
    this.lineEmpty = false;
    this.blockStart = false;
    this.break(Blank);
  }

  /** The language of a code block: `class="language-x"` or `lang-x` on the <pre> or on its <code>. */
  private readLanguage(index: number, node: HtmlNode): string {
    const language = languageOf(this.attribute(node, 'class'));
    if (language !== '' || index + 1 >= this.nodes.length) return language;

    const child = this.nodes[index + 1]!;
    return child.start < node.end && child.key === Tag.Code ? languageOf(this.attribute(child, 'class')) : '';
  }

  // ----- output -----

  private ensure(extra: number): void {
    if (this.buf.length - this.len < extra) {
      const bigger = new Uint16Array(Math.max(this.buf.length * 2, this.len + extra));
      bigger.set(this.buf.subarray(0, this.len));
      this.buf = bigger;
    }
  }

  private writeChar(c: number): void {
    if (this.len === this.buf.length) this.ensure(1);
    this.buf[this.len++] = c;
  }

  private write(text: string): void {
    const n = text.length;
    this.ensure(n);
    const buf = this.buf;
    let len = this.len;
    for (let i = 0; i < n; i++) buf[len++] = text.charCodeAt(i);
    this.len = len;
  }

  private writeRepeat(c: number, count: number): void {
    this.ensure(count);
    this.buf.fill(c, this.len, this.len + count);
    this.len += count;
  }

  // ----- breaks -----

  /** Asks for a break before the next content. Nothing is written until that content comes. */
  private break(level: number): void {
    // Not between the cells of a table, and not before the first content of a list item: "- " and its text are one line.
    if (this.gap || this.markerPending > 0) return;

    if (this.inHeading) {
      // a heading is one line
      if (this.headingPending === 0) this.pendingSpace = true;
      return;
    }

    // "**" and "[…](…)" do not reach over blocks: they end here and start again with the next text
    if (level >= Line && this.wrapsOpened > 0) this.closeWrappers();

    // <br><br> is a paragraph; where a block starts or ends anyway, a <br> adds nothing
    if (level === Hard && this.brk !== None) level = this.brk === Hard ? Blank : this.brk;

    if (level > this.brk) this.brk = level;
    if (this.prefixCount < this.breakDepth) this.breakDepth = this.prefixCount;
    this.pendingSpace = false;
  }

  /** Before any content that is not text; next is its first char. */
  private beginContent(next: number): void {
    if ((this.brk | this.markerPending | this.headingPending | this.wrapsToOpen | this.closeRisk) !== 0 || this.pendingSpace) {
      this.beginContentSlow(next);
    }
  }

  /**
   * Writes what was put off until some content comes: the break, the prefixes, a space, the inline pairs.
   * next is the first char of that content.
   */
  private beginContentSlow(next: number): void {
    if ((this.brk | this.markerPending | this.headingPending) !== 0) {
      this.flushBlockStart();
    } else if (this.pendingSpace) {
      if (!this.lineEmpty) this.writeChar(32);
      this.pendingSpace = false;
    }

    if (this.closeRisk !== 0) {
      // "**" after a punctuation char ends the emphasis only before whitespace or punctuation ("right-flanking"):
      // in "**Note:**text" it would stay two asterisks. An empty comment after it is such punctuation.
      if (this.closePosition === this.len && !isSpace(next) && !isPunctuation(next)) this.write(emptyComment);
      this.closeRisk = 0;
    }

    if (this.wrapsToOpen !== 0) this.openWrappers(next);
  }

  /** The same for what is not inline: a rule, a code block, a table row. */
  private startLine(): void {
    if ((this.brk | this.markerPending | this.headingPending) !== 0) this.flushBlockStart();
    this.pendingSpace = false;
  }

  private flushBlockStart(): void {
    const level = this.brk;
    this.brk = None;
    this.pendingSpace = false;

    if (this.cellDepth > 0) {
      // A table cell is one line: a break in it is <br>, and of a list only the markers are left.
      if (level !== None && !this.lineEmpty) this.write('<br>');
      this.writeMarkers(this.cellPrefixBase);
      this.lineEmpty = true;
      this.breakDepth = maxInt;
      return;
    }

    if (this.len > 0) {
      switch (level) {
        case Hard:
          this.write('  \n');
          break;

        case Line:
          this.writeChar(10);
          break;

        case Blank:
          this.writeChar(10);
          this.writeBlankLine();
          this.writeChar(10);
          break;
      }
    }

    if (this.len === 0 || level !== None) {
      this.writePrefix();
      this.lineEmpty = true;
      this.blockStart = true;
    } else {
      this.writeMarkers(0); // no new line (a list in a heading)
    }

    if (this.headingPending !== 0) {
      this.writeRepeat(35, this.headingPending);
      this.writeChar(32);
      this.headingPending = 0;
      this.headingStart = this.len;
      this.blockStart = false;
    }

    this.breakDepth = maxInt;
  }

  /** A line break inside a block that is written as a whole (a code block, a table). */
  private newLine(blank: boolean): void {
    this.writeChar(10);
    const start = this.len;
    this.writePrefix();
    if (blank) {
      while (this.len > start && this.buf[this.len - 1] === 32) this.len--;
    }
  }

  /** "## C #" would lose its "#": a run of '#' at the end, after a space, closes the heading. */
  private escapeHeadingEnd(): void {
    const last = this.len - 1;
    if (last < this.headingStart || this.buf[last] !== 35) return;

    let run = last;
    while (run > this.headingStart && this.buf[run - 1] === 35) run--;
    if (run > this.headingStart && this.buf[run - 1] !== 32) return;

    this.ensure(1);
    this.buf.copyWithin(run + 1, run, this.len);
    this.buf[run] = 92;
    this.len++;
  }

  // ----- prefixes: what every line of a list item or of a quote starts with -----

  /** Whether one more prefix of that width (2 for a quote) may be put before the lines. */
  private canIndent(width: number): boolean {
    return this.prefixCount < maxPrefixDepth && this.prefixWidth + width <= maxPrefixWidth;
  }

  private pushPrefix(width: number, marker: number, other: boolean): void {
    const p = this.prefixCount++;
    this.prefixWidths[p] = width;
    this.prefixMarkers[p] = marker;
    this.prefixOther[p] = other ? 1 : 0;
    this.prefixWidth += width === 0 ? 2 : width;
    if (marker !== 0) this.markerPending++;
  }

  /** Returns false when the marker was never written: the item had no content. */
  private popPrefix(): boolean {
    const p = --this.prefixCount;
    const width = this.prefixWidths[p]!;
    this.prefixWidth -= width === 0 ? 2 : width;
    if (this.prefixMarkers[p] === 0) return true;

    this.markerPending--;
    return false;
  }

  private writePrefix(): void {
    for (let p = 0; p < this.prefixCount; p++) {
      if (this.prefixMarkers[p] !== 0) this.writeMarker(p);
      else if (this.prefixWidths[p] === 0) this.write('> ');
      else this.writeRepeat(32, this.prefixWidths[p]!);
    }
  }

  private writeMarkers(from: number): void {
    for (let p = from; p < this.prefixCount; p++) {
      if (this.prefixMarkers[p] !== 0) this.writeMarker(p);
    }
  }

  private writeMarker(p: number): void {
    const marker = this.prefixMarkers[p]!;
    const other = this.prefixOther[p] !== 0;
    switch (marker) {
      case markerBullet:
        this.write(other ? '* ' : '- ');
        break;

      case markerDefinition:
        this.write(': ');
        break;

      default:
        this.write(String(marker - markerNumber));
        this.write(other ? ') ' : '. ');
        break;
    }

    this.prefixMarkers[p] = 0;
    this.markerPending--;
  }

  /** The blank line between two blocks: a quote goes on over it (">"), an indent is not needed. */
  private writeBlankLine(): void {
    const depth = Math.min(this.breakDepth, this.prefixCount);
    const start = this.len;
    for (let p = 0; p < depth; p++) {
      if (this.prefixWidths[p] === 0) this.write('> ');
      else this.writeRepeat(32, this.prefixWidths[p]!);
    }
    while (this.len > start && this.buf[this.len - 1] === 32) this.len--;
  }

  // ----- inline pairs: ** * ~~ <sub> <sup> " and links -----

  private activate(kind: number): boolean {
    const b = bit(kind);
    if ((this.active & b) !== 0) return false;

    this.active |= b;
    this.wrapKinds[this.wrapCount] = kind;
    this.wrapOpened[this.wrapCount] = 0;
    this.wrapCount++;
    this.wrapsToOpen++;
    return true;
  }

  private deactivate(kind: number): void {
    const opened = this.wrapOpened[--this.wrapCount] !== 0;
    this.active &= ~bit(kind);

    if (opened) {
      this.wrapsOpened--;
      this.writeClose(kind); // right after the last text: a space seen since then goes after it
    } else {
      this.wrapsToOpen--;
    }
  }

  /** Starts the pairs that are not written yet; next is the first char of the content after them. */
  private openWrappers(next: number): void {
    let inRun = false; // the last thing written is "*" or "**" of this call: the next one goes on the same run

    for (let w = 0; w < this.wrapCount; w++) {
      if (this.wrapOpened[w] !== 0) continue;

      this.wrapOpened[w] = 1;
      this.wrapsOpened++;

      const kind = this.wrapKinds[w]!;
      if (kind !== Strong && kind !== Em && kind !== Del) {
        this.writeOpen(kind);
        inRun = false;
        continue;
      }

      const marker = kind === Strong ? '**' : kind === Em ? '*' : '~~';
      const star = kind !== Del;
      if (star && inRun) {
        this.write(marker);
        continue;
      }

      // the char after the run of markers that starts here: "**" and "*" in a row are one run
      let after = w + 1;
      if (star) {
        while (after < this.wrapCount && (this.wrapKinds[after] === Strong || this.wrapKinds[after] === Em)) after++;
      }

      inRun = this.openPair(kind, marker, after < this.wrapCount ? firstChar(this.wrapKinds[after]!) : next) && star;
    }

    this.wrapsToOpen = 0;
  }

  private closeWrappers(): void {
    for (let w = this.wrapCount - 1; w >= 0; w--) {
      if (this.wrapOpened[w] === 0) continue;

      this.wrapOpened[w] = 0;
      this.wrapsToOpen++;
      this.writeClose(this.wrapKinds[w]!);
    }
    this.wrapsOpened = 0;
  }

  private writeOpen(kind: number): void {
    switch (kind) {
      case Sub:
        this.write('<sub>');
        break;

      case Sup:
        this.write('<sup>');
        break;

      case Quote:
        this.writeChar(34);
        break;

      default: // a link
        // "Look!" right before a link would make an image of it
        if (this.len > 0 && this.buf[this.len - 1] === 33) {
          this.buf[this.len - 1] = 92;
          this.writeChar(33);
        }
        this.writeChar(91);
        this.linkDepth++;
        break;
    }
  }

  private writeClose(kind: number): void {
    switch (kind) {
      case Strong:
        this.closePair(kind, '**');
        break;

      case Em:
        this.closePair(kind, '*');
        break;

      case Del:
        this.closePair(kind, '~~');
        break;

      case Sub:
        this.write('</sub>');
        break;

      case Sup:
        this.write('</sup>');
        break;

      case Quote:
        this.writeChar(34);
        break;

      default: // a link
        this.linkDepth--;
        this.write('](');
        this.writeUrl(this.linkPrefix, this.linkUrl);
        if (this.titleLength > 0) this.writeTitle(this.source.slice(this.titleStart, this.titleStart + this.titleLength));
        this.writeChar(41);
        break;
    }
  }

  /**
   * Starts "**", "*" or "~~"; after is the char that follows the run of markers it starts.
   * Returns false when nothing is written: the pair goes on from the same one that has just ended.
   */
  private openPair(kind: number, marker: string, after: number): boolean {
    // <b>a</b><b>b</b>: "**a****b**" is not read as two bold words; the two are written as one, "**ab**"
    if (this.lastClose === kind && this.lastClosePosition === this.len - marker.length) {
      this.len -= marker.length;
      this.lastClose = Inline;
      return false;
    }

    // "**" before a punctuation char starts emphasis only after whitespace or punctuation ("left-flanking"):
    // in "text**(x)**" it would stay two asterisks. An empty comment before it is such punctuation.
    if (!this.lineEmpty && this.len > 0 && isPunctuation(after)) {
      const before = this.buf[this.len - 1]!;
      if (!isSpace(before) && !isPunctuationOrSymbol(before)) this.write(emptyComment);
    }

    this.write(marker);
    return true;
  }

  private closePair(kind: number, marker: string): void {
    // What decides whether the run of markers this one is part of ends the emphasis is the char before the run.
    const sameRun = this.closePosition === this.len && this.closeMarker === marker.charCodeAt(0);
    const risk = sameRun ? this.closeRisk !== 0 : this.len > 0 && isPunctuation(this.buf[this.len - 1]!);

    this.lastClose = kind;
    this.lastClosePosition = this.len;
    this.write(marker);

    this.closePosition = this.len;
    this.closeMarker = marker.charCodeAt(0);
    this.closeRisk = risk ? 1 : 0;
  }

  /** The address of a link, prefix and url in a row: without spaces, and with parentheses only when they pair up. */
  private writeUrl(prefix: string | null, url: string): void {
    // the parentheses of the whole address
    let open = 0;
    if (prefix !== null && (prefix.includes('(') || prefix.includes(')'))) open = countParentheses(prefix, open);
    if (open >= 0) open = countParentheses(url, open);
    const paired = open === 0;

    if (prefix !== null) this.writeUrlPart(prefix, paired);
    this.writeUrlPart(url, paired);
  }

  private writeUrlPart(url: string, paired: boolean): void {
    this.ensure(url.length * 3);
    const buf = this.buf;
    let len = this.len;

    for (let i = 0; i < url.length; i++) {
      const c = url.charCodeAt(i);
      switch (c) {
        case 32: // ' '
          buf[len++] = 37; buf[len++] = 50; buf[len++] = 48; // %20
          break;

        case 60: // '<'
          buf[len++] = 37; buf[len++] = 51; buf[len++] = 67; // %3C
          break;

        case 62: // '>'
          buf[len++] = 37; buf[len++] = 51; buf[len++] = 69; // %3E
          break;

        case 92: // '\'
          buf[len++] = 37; buf[len++] = 53; buf[len++] = 67; // %5C
          break;

        case 40: // '('
          if (paired) buf[len++] = c;
          else { buf[len++] = 37; buf[len++] = 50; buf[len++] = 56; } // %28
          break;

        case 41: // ')'
          if (paired) buf[len++] = c;
          else { buf[len++] = 37; buf[len++] = 50; buf[len++] = 57; } // %29
          break;

        default:
          if (c > 32) buf[len++] = c; // tabs and line breaks are not part of an address
          break;
      }
    }

    this.len = len;
  }

  /** The title of a link or of an image: ` "title"` after its address. */
  private writeTitle(raw: string): void {
    const title = trim(decoded(raw));
    if (title === '') return;

    this.ensure(title.length * 2 + 3);
    const buf = this.buf;
    let len = this.len;

    buf[len++] = 32;
    buf[len++] = 34;
    for (let i = 0; i < title.length; i++) {
      const c = title.charCodeAt(i);
      if (c === 34 || c === 92) buf[len++] = 92;
      buf[len++] = c < 32 ? 32 : c; // one line
    }
    buf[len++] = 34;

    this.len = len;
  }

  // ----- text -----

  /**
   * Writes text (no markup, references decoded): whitespace collapsed to single spaces, and a backslash before
   * every char that Markdown would read as its own where it stands. Chars that are safe there are left alone:
   * "snake_case", "a * b", "2 < 3", "AT&T", "[1]".
   */
  private writeText(text: string): void {
    const n = text.length;
    this.ensure(n * 2 + 16); // at most one backslash per char

    for (let i = 0; i < n; i++) {
      if (!this.pendingSpace && !this.blockStart
        && (this.brk | this.markerPending | this.headingPending | this.wrapsToOpen | this.closeRisk) === 0) {
        // Nothing is put off: a run of plain chars (no whitespace, nothing to escape) is copied as it is.
        const buf = this.buf;
        const bracket = this.bracket;
        let len = this.len;
        for (; i < n; i++) {
          const d = text.charCodeAt(i);
          if (d <= 32) break;
          if (d < 128) {
            if (special[d] === 1 || (bracket === len - 1 && (d === 40 || d === 91 || d === 58))) break;
          } else if (isUnicodeSpace(d)) {
            break;
          }
          buf[len++] = d;
        }
        if (len !== this.len) {
          this.len = len;
          this.lineEmpty = false;
        }
        if (i === n) break;
      }

      const c = text.charCodeAt(i);
      if (c <= 32 || (c >= 0x80 && isUnicodeSpace(c))) {
        this.pendingSpace = true;

        // The indent of the source (a line break and a run of spaces between two tags) is passed over at once.
        if (i + 1 < n && text.charCodeAt(i + 1) <= 32) {
          let j = i + 1;
          for (; j < n; j++) {
            const d = text.charCodeAt(j);
            if (d !== 32 && d !== 10 && d !== 9 && d !== 13) break;
          }
          if (j === n) return;
          i = j - 1;
        }
        continue;
      }

      if ((this.brk | this.markerPending | this.headingPending | this.wrapsToOpen | this.closeRisk) !== 0) {
        this.beginContentSlow(c);
        this.ensure((n - i) * 2 + 16);
      } else if (this.pendingSpace) {
        if (!this.lineEmpty) this.buf[this.len++] = 32;
        this.pendingSpace = false;
      }

      if (c < 128) {
        if (this.blockStart) {
          const last = this.blockStartAt(text, i);
          if (last >= 0) {
            i = last;
            this.lineEmpty = false;
            this.blockStart = false;
            continue;
          }
        }

        // "[text]" is plain text until "(", "[" or ":" comes right after it
        if (this.bracket === this.len - 1 && (c === 40 || c === 91 || c === 58)) {
          this.buf[this.len - 1] = 92;
          this.buf[this.len++] = 93;
        }

        if (special[c] === 1) {
          this.escape(text, i, c);
          this.lineEmpty = false;
          this.blockStart = false;
          continue;
        }
      }

      this.buf[this.len++] = c;
      this.lineEmpty = false;
      this.blockStart = false;
    }
  }

  /** Writes one of the special chars, with a backslash where it would not be plain text. */
  private escape(text: string, i: number, c: number): void {
    const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0; // 0: not known, the text goes on in another tag
    const previous = this.len > 0 ? this.buf[this.len - 1]! : 10;
    let escape: boolean;

    switch (c) {
      case 92: // '\'
        // a backslash is plain text unless it stands before something it could escape
        escape = next === 0 || (next < 128 && isPunctuationOrSymbol(next));
        break;

      case 42: // '*'
        // emphasis needs a "*" that touches a word: "2 * 3" is plain text
        escape = this.lineEmpty || previous !== 32 || next === 0 || !isSpace(next);
        break;

      case 95: // '_'
        // inside a word "_" is plain text: snake_case
        escape = !isLetterOrDigit(previous) || !isLetterOrDigit(next);
        break;

      case 91: // '['
        // in a list item "[ ]" and "[x]" would be read as the checkbox of a task
        escape = this.linkDepth > 0 || (this.prefixCount > 0 && isTaskBox(text, i));
        break;

      case 93: // ']'
        escape = this.linkDepth > 0;
        if (!escape) this.bracket = this.len;
        break;

      case 60: // '<'
        // a tag or an autolink: "2 < 3" is plain text
        escape = next === 0 || isAsciiLetter(next) || next === 47 || next === 33 || next === 63;
        break;

      case 38: // '&'
        escape = isReference(text, i);
        break;

      case 124: // '|'
        escape = this.cellDepth > 0;
        break;

      case 126: // '~'
        // strikethrough is "~~": "~5 minutes" is plain text
        escape = next === 126 || previous === 126;
        break;

      default: // '`'
        escape = true;
        break;
    }

    if (escape) this.buf[this.len++] = 92;
    this.buf[this.len++] = c;
  }

  /**
   * The first char of a block: what would start a heading, a list, a quote, a rule or a table there gets a backslash.
   * Returns the index of the last char written when more than the backslash was written, otherwise -1.
   */
  private blockStartAt(text: string, i: number): number {
    const c = text.charCodeAt(i);
    const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;

    switch (c) {
      case 35: { // '#'
        // "# heading": up to six '#' and a space
        let end = i + 1;
        while (end < text.length && text.charCodeAt(end) === 35) end++;
        if (end - i <= 6 && (end === text.length || isSpace(text.charCodeAt(end)))) this.buf[this.len++] = 92;
        break;
      }

      case 62: // '>'
        this.buf[this.len++] = 92;
        break;

      case 43: // '+'
        if (next === 0 || isSpace(next)) this.buf[this.len++] = 92;
        break;

      case 45: // '-'
        if (next === 0 || isSpace(next) || isRuleLine(text, i)) this.buf[this.len++] = 92;
        break;

      case 61: // '='
      case 124: // '|'
      case 58: // ':'
        if (isRuleLine(text, i)) this.buf[this.len++] = 92;
        break;

      default:
        if (c >= 48 && c <= 57) {
          // "1. item", "1) item": up to nine digits
          let end = i + 1;
          while (end < text.length && end - i < 9 && isAsciiDigit(text.charCodeAt(end))) end++;
          const after = end < text.length ? text.charCodeAt(end) : 0;
          if ((after === 46 || after === 41) && (end + 1 === text.length || isSpace(text.charCodeAt(end + 1)))) {
            const buf = this.buf;
            let len = this.len;
            for (let k = i; k < end; k++) buf[len++] = text.charCodeAt(k);
            buf[len++] = 92;
            buf[len++] = after;
            this.len = len;
            return end;
          }
        }
        break;
    }

    return -1;
  }

  // ----- tables: a table of data is written as a GitHub table, any other one as the blocks in its cells -----

  private openTable(index: number, node: HtmlNode, container: boolean): void {
    if (this.inTable) return;

    this.break(Blank);
    if (!container) return;

    if (this.inHeading || this.cellDepth > 0 || !this.scanTable(index, node)) {
      this.push(node, Block);
      return;
    }

    this.inTable = true;
    this.gap = true;
    this.push(node, Table);
  }

  private closeTable(): void {
    if (this.tRowOpen) this.endRow();

    this.inTable = false;
    this.gap = false;
    this.clearCovered();
    this.break(Blank);
  }

  private openRow(node: HtmlNode, container: boolean): void {
    if (!this.inTable) {
      this.break(Blank);
      if (container) this.push(node, Block);
      return;
    }

    if (this.cellDepth > 0) return;
    if (this.tRowOpen) this.endRow();
    this.beginRow(container ? node.end : this.tEnd);
  }

  private openCell(node: HtmlNode, container: boolean): void {
    if (!this.inTable) {
      this.break(Blank);
      if (container) this.push(node, Block);
      return;
    }

    if (this.cellDepth > 0) {
      this.pendingSpace = true;
      return;
    }

    if (!this.tRowOpen) this.beginRow(this.tEnd); // a cell outside any <tr>

    let colspan = 1;
    let rowspan = 1;
    if (this.tSpans) [colspan, rowspan] = this.readSpans(node);

    // the columns a cell of a row above reaches down to
    const free = this.firstFree(this.tColumn);
    for (; this.tColumn < free; this.tColumn++) this.write('  |');

    this.writeChar(32);
    this.cellDepth = 1;
    this.gap = false;
    this.cellPrefixBase = this.prefixCount;
    this.lineEmpty = true;
    this.blockStart = false;
    this.pendingSpace = false;
    this.brk = None;

    if (container) this.push(node, TableCell, colspan, rowspan);
    else this.closeCell(colspan, rowspan);
  }

  private closeCell(colspan: number, rowspan: number): void {
    if (this.wrapsOpened > 0) this.closeWrappers();
    this.pendingSpace = false;
    this.brk = None;
    this.breakDepth = maxInt;

    this.write(' |');
    for (let c = 1; c < colspan; c++) this.write('  |');

    if (rowspan > 1) this.cover(this.tColumn, colspan, rowspan);
    this.tColumn += colspan;

    this.cellDepth = 0;
    this.gap = true;
    this.lineEmpty = false;
  }

  /** <caption>: a paragraph before the table. */
  private openCaption(node: HtmlNode, container: boolean): boolean {
    if (!this.inTable) {
      this.break(Blank);
      if (container) this.push(node, Block);
      return false;
    }

    if (!container) return false;
    if (this.cellDepth > 0 || this.tRowOpen || this.tRows > 0) return true; // no place for it after the rows

    this.gap = false;
    this.push(node, Caption);
    return false;
  }

  private beginRow(rowEnd: number): void {
    if (this.tRows === 0 && !this.tHeaderRow) {
      // a Markdown table starts with a heading row: an empty one when the table has none
      this.startLine();
      this.writeCells(this.tColumns, '  |');
      this.newLine(false);
      this.writeCells(this.tColumns, ' --- |');
      this.brk = Line;
    }

    this.startLine();
    this.writeChar(124);
    this.tRowOpen = true;
    this.tRowEnd = rowEnd;
    this.tColumn = 0;
    this.lineEmpty = false;
    this.blockStart = false;
  }

  private endRow(): void {
    // every row has all the columns
    for (; this.tColumn < this.tColumns; this.tColumn++) this.write('  |');

    this.tRowOpen = false;
    this.uncoverRow(0);

    if (this.tRows === 0 && this.tHeaderRow) {
      this.newLine(false);
      this.writeCells(this.tColumns, ' --- |');
    }

    this.tRows++;
    this.brk = Line;
  }

  private writeCells(count: number, cell: string): void {
    this.ensure(1 + count * cell.length);
    this.writeChar(124);
    for (let c = 0; c < count; c++) this.write(cell);
  }

  // ----- rowspan -----

  /** The first column from column on that no cell of a row above covers. */
  private firstFree(column: number): number {
    while (column < this.coveredCount && this.covered[column]! > 0) column++;
    return column;
  }

  /** A cell at column also takes the place of cells in the rows below. */
  private cover(column: number, colspan: number, rowspan: number): void {
    const end = column + colspan;
    if (end > this.covered.length) {
      const bigger = new Int32Array(Math.max(end, this.covered.length * 2));
      bigger.set(this.covered.subarray(0, this.coveredCount));
      this.covered = bigger;
    }

    if (end > this.coveredCount) {
      this.covered.fill(0, this.coveredCount, end);
      this.coveredCount = end;
    }

    this.covered.fill(rowspan, column, end);
  }

  /**
   * Ends a row for the cells that reach down from it and from the rows above. Returns the width of the row:
   * width, or more if a cell from above covers a column further to the right.
   */
  private uncoverRow(width: number): number {
    const covered = this.covered;
    for (let c = 0; c < this.coveredCount; c++) {
      if (covered[c]! <= 0) continue;

      if (c >= width) width = c + 1;
      covered[c]!--;
    }
    return width;
  }

  private clearCovered(): void {
    this.covered.fill(0, 0, this.coveredCount);
    this.coveredCount = 0;
  }

  private readSpans(node: HtmlNode): [number, number] {
    let colspan = 1;
    let rowspan = 1;
    const source = this.source;

    const scanner = new AttrScanner(node);
    while (scanner.next()) {
      if (scanner.nameLength !== 7 || scanner.valueStart < 0) continue;

      // the limits of the HTML standard
      if (startsWithFold(source, scanner.nameStart, 'colspan')) colspan = parseSpan(source, scanner.valueStart, scanner.valueLength, 1000);
      else if (startsWithFold(source, scanner.nameStart, 'rowspan')) rowspan = parseSpan(source, scanner.valueStart, scanner.valueLength, 65534);
    }
    return [colspan, rowspan];
  }

  // ----- what kind of table -----

  /**
   * Reads the table once before it is written: how many columns it has, whether its first row is a heading row,
   * and whether it is a table of data at all. Returns false for a table that is written as plain blocks:
   * one with a table inside or with a single column (a page layout), one row of blocks, `role="presentation"`.
   * The rows and cells are counted exactly as they are written afterwards.
   */
  private scanTable(index: number, table: HtmlNode): boolean {
    const nodes = this.nodes;
    const count = nodes.length;
    const end = table.end;
    let cellEnd = -1;
    const scan: TableScan = {
      rows: 0, columns: 0, cells: 0, column: 0, rowEnd: 0, rowCells: 0,
      rowOpen: false, rowInHead: false, rowAllHeadings: false, headerRow: false, blocks: false, spans: false,
    };

    for (let j = index + 1; j < count; j++) {
      const node = nodes[j]!;
      if (node.start > end) break;

      const key = node.key;
      if (key < 0) continue;

      const kind = kindOf[key]!;
      if (kind === Inline) continue;

      if (scan.rowOpen && node.start > scan.rowEnd && node.start > cellEnd && !this.endScanRow(scan)) {
        this.clearCovered();
        return false;
      }

      switch (kind) {
        case Table:
          this.clearCovered();
          return false;

        case Skip:
          while (j + 1 < count && nodes[j + 1]!.start <= node.end) j++;
          break;

        case TableRow:
          if (node.start < cellEnd) break;
          if (scan.rowOpen && !this.endScanRow(scan)) {
            this.clearCovered();
            return false;
          }

          beginScanRow(scan, node.innerStart > 0 && node.innerEnd > 0 ? node.end : end);
          scan.rowInHead = node.parentIndex >= 0 && nodes[node.parentIndex]!.key === Tag.Thead;
          break;

        case TableCell: {
          if (node.start < cellEnd) break;
          if (!scan.rowOpen) beginScanRow(scan, end);

          let colspan = 1;
          let rowspan = 1;
          if (indexFold(this.source, 'span', node.start, openTagEnd(node)) >= 0) {
            [colspan, rowspan] = this.readSpans(node);
            if (colspan > 1 || rowspan > 1) scan.spans = true;
          }

          scan.column = this.firstFree(scan.column);
          if (rowspan > 1) this.cover(scan.column, colspan, rowspan);
          scan.column += colspan;

          scan.cells++;
          scan.rowCells++;
          if (key !== Tag.Th) scan.rowAllHeadings = false;
          cellEnd = node.end;
          break;
        }

        case Block:
        case Heading:
        case Pre:
        case Hr:
        case List:
        case OrderedList:
        case ListItem:
        case Blockquote:
        case Term:
        case Definition:
          if (node.start < cellEnd) scan.blocks = true;
          break;
      }
    }

    const fits = !scan.rowOpen || this.endScanRow(scan);
    this.clearCovered();

    if (!fits || scan.columns < 2 || (scan.rows === 1 && !scan.headerRow && scan.blocks)) return false;

    const role = trim(this.attribute(table, 'role'));
    if (equalsName(role, 'presentation') || equalsName(role, 'none')) return false;

    this.padBudget -= paddingCost(scan);

    this.tEnd = end;
    this.tColumns = scan.columns;
    this.tRows = 0;
    this.tColumn = 0;
    this.tRowEnd = 0;
    this.tRowOpen = false;
    this.tHeaderRow = scan.headerRow;
    this.tSpans = scan.spans;
    return true;
  }

  /**
   * Ends a row of the scan. False when the table already needs more padding than the page may get: the empty cells
   * only grow from row to row, so it is written as blocks, and the scan stops here. Ending a row costs as many
   * steps as the row is wide, which is never more than its cells and empty cells: stopping at the budget keeps
   * the scan linear (a cell with a big colspan and rowspan above many rows made it quadratic).
   */
  private endScanRow(scan: TableScan): boolean {
    const width = this.uncoverRow(scan.column);
    if (width > scan.columns) scan.columns = width;

    // the heading row: the row of a <thead>, or a first row of <th> only
    if (scan.rows === 0) scan.headerRow = scan.rowInHead || (scan.rowCells > 0 && scan.rowAllHeadings);

    scan.rows++;
    scan.rowOpen = false;
    return paddingCost(scan) <= this.padBudget;
  }
}

function bit(kind: number): number {
  return 1 << (kind - Strong);
}

/** The first char of what starts a pair. */
function firstChar(kind: number): number {
  switch (kind) {
    case Strong:
    case Em:
      return 42; // '*'
    case Del:
      return 126; // '~'
    case Quote:
      return 34; // '"'
    case Link:
      return 91; // '['
    default:
      return 60; // '<'
  }
}

/**
 * The text without what is left of the markup in it (end tags, a tag cut off by the next one) and with
 * its character references decoded.
 */
function clean(text: string): string {
  let out = '';
  let runStart = 0;
  const n = text.length;

  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 60) {
      if (isMarkupStart(text, i)) {
        out += text.slice(runStart, i);
        const close = text.indexOf('>', i + 1);
        if (close < 0) return out; // an unfinished tag: the rest is markup
        i = close;
        runStart = close + 1;
      }
    } else if (c === 38) {
      const [consumed, value] = decodeReference(text, i + 1);
      if (consumed > 0) {
        out += text.slice(runStart, i) + value;
        i += consumed;
        runStart = i + 1;
      }
    }
  }

  return runStart === 0 ? text : out + text.slice(runStart);
}

function parseSpan(source: string, start: number, length: number, max: number): number {
  let i = start;
  const end = start + length;
  while (i < end && isUnicodeSpace(source.charCodeAt(i))) i++;

  let span = 0;
  for (; i < end; i++) {
    const c = source.charCodeAt(i);
    if (!isAsciiDigit(c)) break;
    span = span * 10 + (c - 48);
    if (span > max) return max;
  }
  return span === 0 ? 1 : span;
}

function beginScanRow(scan: TableScan, rowEnd: number): void {
  scan.rowOpen = true;
  scan.rowEnd = rowEnd;
  scan.column = 0;
  scan.rowCells = 0;
  scan.rowInHead = false;
  scan.rowAllHeadings = true;
}

/** The chars the empty cells of the table and its delimiter row add to the Markdown. */
function paddingCost(scan: TableScan): number {
  const empty = scan.rows * scan.columns - scan.cells;
  return empty * 3 + scan.columns * 12;
}
