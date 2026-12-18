// Structured data (schema.org): the <script type="application/ld+json"> blocks of a page read into items.
// A port of JsonLdReader, StructuredData and StructuredItem of z3l.FastHtmlParser (.NET), with the same results.

import { isUnicodeSpace, trimSpace } from './chars.ts';
import { decode } from './decode.ts';
import { isAbsoluteLink, resolveRelative, schemeEnd, systemUriAuthority, uncFileUrl, withoutPageScheme, type Url } from './links.ts';
import { Tag } from './names.ts';
import { attrRaw } from './attr.ts';
import { JsonNumber, JsonObject, readJsonValues, toDecimal, type JsonValue } from './json.ts';
import type { HtmlDocument } from './document.ts';

/**
 * Where on the page a `StructuredItem` was written. Every source gives its items in one form, that of JSON-LD (see
 * `StructuredItem.value`), so code that reads them does not depend on the source. This version reads JSON-LD;
 * microdata and Open Graph come later with calls of their own, and `jsonLd()` keeps giving JSON-LD only.
 */
export const StructuredDataSource = {
  /** A `<script type="application/ld+json">` block. */
  JsonLd: 'JsonLd',
  /** Microdata: `itemscope`, `itemtype` and `itemprop` attributes. Not read yet. */
  Microdata: 'Microdata',
  /** Open Graph and the like: `<meta property="og:...">` tags. Not read yet. */
  OpenGraph: 'OpenGraph',
} as const;
export type StructuredDataSource = (typeof StructuredDataSource)[keyof typeof StructuredDataSource];

/** A block of structured data that could not be read, even after the usual mistakes of sites were put right. */
export class StructuredDataError {
  /** The kind of the block. */
  readonly source: StructuredDataSource;
  /** Where the block starts in the page: the index (UTF-16) of the '<' of `<script`. */
  readonly position: number;
  /** What is wrong, as the JSON reader said it. */
  readonly message: string;

  /** @internal */
  constructor(source: StructuredDataSource, position: number, message: string) {
    this.source = source;
    this.position = position;
    this.message = message;
  }

  toString(): string {
    return `${this.source} at ${this.position}: ${this.message}`;
  }
}

const maxDepth = 64;

/**
 * The structured data of a page (schema.org and the like): the items it describes, such as a product with its
 * offers, a breadcrumb list, an article or an organization, as `jsonLd()` read them.
 *
 * `items` are the items at the top of the blocks: an array and a `"@graph"` are opened, so a page with
 * `{"@graph":[{"@type":"WebPage"},{"@type":"Product"}]}` gives two items. The items inside them (the offers of a
 * product, its brand) are read with `StructuredItem.getItems` or found anywhere with `findAll`.
 *
 * A block that is not JSON even after the usual mistakes are put right (raw line breaks and `\'` in strings,
 * trailing commas and semicolons, comments, CDATA, several objects one after another) is left out and named in
 * `errors`; nothing is thrown.
 *
 * @example
 * const data = parse(html, url).jsonLd();
 * const product = data.find('Product');
 * if (product) {
 *   const offer = product.getItem('offers');
 *   console.log(product.getString('name'), offer?.getDecimal('price'), offer?.getString('priceCurrency'));
 * }
 */
export class StructuredData {
  /** The items at the top of the blocks, in the order of the page. */
  readonly items: readonly StructuredItem[];
  /** The blocks that could not be read. */
  readonly errors: readonly StructuredDataError[];
  /** @internal the page URL, for getUrl */
  readonly base: Url | null;
  private ids: Map<string, StructuredItem> | null = null;

  /** @internal */
  constructor(items: readonly StructuredItem[], errors: readonly StructuredDataError[], base: Url | null) {
    this.items = items;
    this.errors = errors;
    this.base = base;
    for (const item of items) item.owner = this;
  }

  /** No items and no errors. */
  static readonly empty: StructuredData = new StructuredData([], [], null);

  /**
   * Every item of the type, at the top or inside another one (a `Product` in the `mainEntity` of a `WebPage`, the
   * `Offer` items of a product), in the order of the page. The type is compared without the schema.org prefix and
   * the case: "product" finds "https://schema.org/Product", but not "ProductGroup".
   */
  findAll(type: string): StructuredItem[] {
    const short = shortType(type);
    const found: StructuredItem[] = [];
    for (const item of this.items) walk(item.value, item, 0, found, short);
    return found;
  }

  /** The first item of the type, at the top or inside another one; null when there is none. See `findAll`. */
  find(type: string): StructuredItem | null {
    return this.findAll(type)[0] ?? null;
  }

  /**
   * The item with this `"@id"`, at the top or inside another one, as it is written (no address is made absolute).
   * A reference (an object with only `"@id"`) does not count. Null when there is none.
   */
  findById(id: string): StructuredItem | null {
    if (this.ids === null) {
      const ids = new Map<string, StructuredItem>();
      for (const item of this.items) index(item.value, item, 0, ids);
      this.ids = ids;
    }
    return this.ids.get(id) ?? null;
  }
}

function walk(element: JsonValue, top: StructuredItem, depth: number, found: StructuredItem[], type: string): void {
  if (depth > maxDepth) return;
  if (Array.isArray(element)) {
    for (const value of element) walk(value, top, depth + 1, found, type);
    return;
  }
  if (!(element instanceof JsonObject)) return;

  if (hasType(element, type)) found.push(depth === 0 ? top : top.nested(element));
  for (let i = 0; i < element.names.length; i++) {
    if (skipped(element.names[i])) continue;
    walk(element.values[i], top, depth + 1, found, type);
  }
}

function index(element: JsonValue, top: StructuredItem, depth: number, ids: Map<string, StructuredItem>): void {
  if (depth > maxDepth) return;
  if (Array.isArray(element)) {
    for (const value of element) index(value, top, depth + 1, ids);
    return;
  }
  if (!(element instanceof JsonObject)) return;

  const id = idOf(element);
  if (id !== null && !isReference(element) && !ids.has(id)) ids.set(id, depth === 0 ? top : top.nested(element));
  for (let i = 0; i < element.names.length; i++) {
    if (skipped(element.names[i])) continue;
    index(element.values[i], top, depth + 1, ids);
  }
}

// "@graph" was opened into items of its own; "@context" holds no items
function skipped(name: string): boolean {
  return name === '@context' || name === '@graph';
}

const schemaPrefixes = ['https://schema.org/', 'http://schema.org/', 'https://www.schema.org/', 'http://www.schema.org/', 'schema:'];

/**
 * One item of the structured data of a page: a product, an offer, a breadcrumb list, an article, a person… with its
 * properties as the page wrote them.
 *
 * `value` is the item in the form of JSON-LD, whatever the source: an object with `"@type"`, maybe `"@id"`, and its
 * properties, where an item inside it is an object and a property given more than once is an array.
 *
 * Sites write the same thing in different ways: a price as `1990` or `"1990"`, one image as a string and several as
 * an array, a brand as `"Apple"` or `{"@type":"Brand","name":"Apple"}`. The get methods take each of these: a number
 * and a string give the same `getString` and `getDecimal`, an array gives its first value, and `getItems` follows an
 * `{"@id":...}` reference to the item with that id. Read through them rather than through `value`.
 */
export class StructuredItem {
  /**
   * The types (`"@type"`) without the schema.org prefix: "https://schema.org/Product" gives "Product". Empty when the
   * item has none. A type of another vocabulary is kept whole.
   */
  readonly types: readonly string[];
  /** The `"@id"` as it is written (often an address or "#product"); null when there is none. */
  readonly id: string | null;
  /** Where the item was written. */
  readonly source: StructuredDataSource;
  /**
   * Where its block starts in the page: the index (UTF-16) of the '<' of `<script`. An item inside another one has
   * the position of that one.
   */
  readonly position: number;
  /**
   * The item as a JSON object, in the form of JSON-LD, as the page wrote it: numbers keep their text, the
   * properties their order. `value.toObject()` gives plain JavaScript data.
   */
  readonly value: JsonObject;
  /** @internal */
  owner: StructuredData | null = null;

  /** @internal */
  constructor(value: JsonObject, source: StructuredDataSource, position: number) {
    this.value = value;
    this.source = source;
    this.position = position;
    this.types = typesOf(value);
    this.id = idOf(value);
  }

  /**
   * Whether the item is of the type, compared without the schema.org prefix and the case. Only the type itself: a
   * `NewsArticle` is not an `Article` here.
   */
  is(type: string): boolean {
    const short = shortType(type);
    return this.types.some((t) => equalsIgnoreCase(t, short));
  }

  /** Whether the item has the property, whatever its value. */
  has(property: string): boolean {
    return this.value.has(property);
  }

  /**
   * The value of the property as text: a string trimmed and with HTML entities decoded (sites put `&amp;amp;` and
   * `&amp;nbsp;` into JSON), a number as it is written, true or false; the first one of an array; the `"@value"` of a
   * value object. Null when the property is missing, empty or an item.
   */
  getString(property: string): string | null {
    const value = this.value.get(property);
    return value === undefined ? null : text(value);
  }

  /** Every value of the property as text (see `getString`): one for a single value, those of an array, none when missing. */
  getStrings(property: string): string[] {
    const value = this.value.get(property);
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      const one = text(value);
      return one === null ? [] : [one];
    }
    const list: string[] = [];
    for (const item of value) {
      const t = text(item);
      if (t !== null) list.push(t);
    }
    return list;
  }

  /**
   * The value of the property as an exact decimal number, written as .NET writes its `decimal` ("1990", "86.99",
   * "1.50"): a JSON number, or a string such as "1990", "1 990,50" or "1,990.50" (spaces and the thousands
   * separator are dropped). The first one of an array. Null when the property is missing or is not a number.
   * `getNumber` gives it as a JavaScript number.
   */
  getDecimal(property: string): string | null {
    const value = this.value.get(property);
    return value === undefined ? null : numberOf(value);
  }

  /** `getDecimal` as a JavaScript number; null when it gives null. */
  getNumber(property: string): number | null {
    const decimal = this.getDecimal(property);
    return decimal === null ? null : Number(decimal);
  }

  /**
   * The value of the property as an address, made absolute against the address of the page when it has one: a
   * string, or the `"url"`, `"contentUrl"` or `"@id"` of an item (an `ImageObject`). The first one of an array. Null
   * when missing.
   */
  getUrl(property: string): string | null {
    const value = this.value.get(property);
    return value === undefined ? null : this.url(value);
  }

  /** Every address of the property (see `getUrl`), such as all the images of a product. */
  getUrls(property: string): string[] {
    const value = this.value.get(property);
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      const one = this.url(value);
      return one === null ? [] : [one];
    }
    const list: string[] = [];
    for (const item of value) {
      const url = this.url(item);
      if (url !== null) list.push(url);
    }
    return list;
  }

  /** The first item of the property (see `getItems`); null when there is none. */
  getItem(property: string): StructuredItem | null {
    return this.getItems(property)[0] ?? null;
  }

  /**
   * The items of the property: one for an object, those of an array. A reference (`{"@id":"#offer"}`) gives the
   * item with that id on the page when there is one. Strings and numbers are not items: read them with `getString`.
   */
  getItems(property: string): StructuredItem[] {
    const value = this.value.get(property);
    if (value instanceof JsonObject) return [this.item(value)];
    if (!Array.isArray(value)) return [];
    const list: StructuredItem[] = [];
    for (const item of value) {
      if (item instanceof JsonObject) list.push(this.item(item));
    }
    return list;
  }

  /** The types and the id, for the debugger. */
  toString(): string {
    return (this.types.length === 0 ? '(no type)' : this.types.join(', ')) + (this.id === null ? '' : ' ' + this.id);
  }

  /** @internal */
  nested(value: JsonObject): StructuredItem {
    const item = new StructuredItem(value, this.source, this.position);
    item.owner = this.owner;
    return item;
  }

  private item(value: JsonObject): StructuredItem {
    if (isReference(value)) {
      const id = idOf(value);
      const target = id === null ? null : this.owner?.findById(id) ?? null;
      if (target !== null) return target;
    }
    return this.nested(value);
  }

  private url(value: JsonValue): string | null {
    let url: string | null = null;
    if (typeof value === 'string') url = text(value);
    else if (value instanceof JsonObject) url = this.objectUrl(value);
    else if (Array.isArray(value)) {
      for (const item of value) {
        url = typeof item === 'string' ? text(item) : item instanceof JsonObject ? this.objectUrl(item) : null;
        if (url !== null) break;
      }
    }
    return url === null ? null : this.resolve(url);
  }

  private objectUrl(item: JsonObject): string | null {
    // {"@id":"#primaryimage"}: the address of the ImageObject with that id, not the id itself
    if (isReference(item)) {
      const id = idOf(item);
      const target = id === null ? null : this.owner?.findById(id) ?? null;
      if (target !== null) item = target.value;
    }
    for (const name of ['url', 'contentUrl', '@id']) {
      const inner = item.get(name);
      if (inner === undefined) continue;
      const found = text(inner);
      if (found !== null) return found;
    }
    return null;
  }

  private resolve(url: string): string {
    const base = this.owner?.base ?? null;
    if (base === null) return url;
    // a file URL or a Windows path ("C:\\x"): System.Uri writes it as a file URL of its own ("file:///C:/x")
    if (/^[A-Za-z]:[\\/]/.test(url)) return fileUrl(base, 'file:///' + url.replace(/\\/g, '/')) ?? url;
    const unc = uncFileUrl(base, url);
    if (unc !== undefined) return unc ?? url;
    if (/^file:[\\/]{2}/i.test(url)) {
      let rest = url.slice(5).replace(/\\/g, '/');
      if (rest.startsWith('////')) {
        // "file:////server/share": a UNC path, with a host System.Uri takes, or the address stays as it is
        rest = rest.replace(/^\/+/, '');
        const slash = rest.indexOf('/');
        const host = slash < 0 ? rest : rest.slice(0, slash);
        if (host.indexOf(':') >= 0 || /[?#]/.test(host) || systemUriAuthority('//' + host, host) === null) return url;
        rest = '//' + rest;
      }
      return fileUrl(base, 'file:' + rest) ?? url;
    }
    // an address with a scheme stays as it is, also one System.Uri cannot read ("https://exa mple.com/"), but for
    // the scheme of the page without "//" after it ("https:/p")
    const relative = withoutPageScheme(base, url);
    if (relative !== null) return resolveRelative(base, relative) ?? url;
    if (/^[A-Za-z]:$/.test(url)) return resolveRelative(base, './' + url) ?? url; // "c:" alone: a relative path
    if (schemeEnd(url) > 0 || isAbsoluteLink(url)) return url;
    return resolveRelative(base, url) ?? url;
  }
}

/** The file URL written as System.Uri writes it: "file:///etc/x", "file://server/share". */
function fileUrl(base: Url, url: string): string | null {
  const resolved = resolveRelative(base, url);
  return resolved !== null && !resolved.startsWith('file://') ? 'file://' + resolved.slice(5) : resolved;
}

// ----- values -----

function text(value: JsonValue): string | null {
  if (typeof value === 'string') {
    if (value === '') return null;
    const t = trimSpace(value.indexOf('&') >= 0 ? decode(value, false) : value);
    return t === '' ? null : t;
  }
  if (value instanceof JsonNumber) return value.text;
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (Array.isArray(value)) {
    for (const item of value) {
      const first = text(item);
      if (first !== null) return first;
    }
    return null;
  }
  if (value instanceof JsonObject) {
    const inner = value.get('@value');
    return inner !== undefined && !(inner instanceof JsonObject) ? text(inner) : null;
  }
  return null;
}

function numberOf(value: JsonValue): string | null {
  if (value instanceof JsonNumber) return toDecimal(value.text);
  if (typeof value === 'string') return parseNumber(text(value));
  if (Array.isArray(value)) {
    for (const item of value) {
      const first = numberOf(item);
      if (first !== null) return first;
    }
    return null;
  }
  if (value instanceof JsonObject) {
    const inner = value.get('@value');
    return inner !== undefined && !(inner instanceof JsonObject) ? numberOf(inner) : null;
  }
  return null;
}

/** "1990", "1 990,50", "1,990.50", "1.990,50", "-5": the separator that comes last is the decimal one. */
export function parseNumber(t: string | null): string | null {
  if (t === null || t === '') return null;

  let buffer = '';
  let dots = 0;
  let commas = 0;
  let lastDot = -1;
  let lastComma = -1;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (isUnicodeSpace(c) || c === 0x27 || c === 0x2019) continue; // 1 990, 1'990, U+00A0, U+202F
    if (c === 46) {
      dots++;
      lastDot = buffer.length;
    } else if (c === 44) {
      commas++;
      lastComma = buffer.length;
    } else if (!(c >= 48 && c <= 57) && !(buffer.length === 0 && (c === 45 || c === 43))) {
      return null;
    }
    buffer += t[i];
  }

  // the decimal separator, or -1 when there is none
  const length = buffer.length;
  let point: number;
  if (dots > 0 && commas > 0) point = Math.max(lastDot, lastComma);
  else if (commas === 1) point = length - lastComma - 1 === 3 ? -1 : lastComma; // "1,990" is a thousand
  else if (dots === 1) point = lastDot;
  else point = -1; // "1,000,000", "1.000.000"

  let written = '';
  for (let i = 0; i < length; i++) {
    const c = buffer[i];
    if (c === '.' || c === ',') {
      if (i !== point) continue;
      written += '.';
    } else {
      written += c;
    }
  }
  return toDecimal(written, false);
}

// ----- types and ids -----

/** The type without the schema.org prefix ("https://schema.org/Product" → "Product"), trimmed. */
function shortType(type: string): string {
  type = trimSpace(type);
  for (const prefix of schemaPrefixes) {
    if (type.length >= prefix.length && equalsIgnoreCase(type.slice(0, prefix.length), prefix)) return type.slice(prefix.length);
  }
  return type;
}

function typesOf(value: JsonObject): string[] {
  const type = value.get('@type');
  if (typeof type === 'string') {
    if (type === '') return [];
    const short = shortType(type);
    return short === '' ? [] : [short];
  }
  if (!Array.isArray(type)) return [];
  const list: string[] = [];
  for (const item of type) {
    if (typeof item === 'string' && item !== '') {
      const short = shortType(item);
      if (short !== '') list.push(short);
    }
  }
  return list;
}

/** Whether the object has the type (given short); compared without the prefix and the case. */
function hasType(value: JsonObject, type: string): boolean {
  const types = value.get('@type');
  if (typeof types === 'string') return equalsIgnoreCase(shortType(types), type);
  if (!Array.isArray(types)) return false;
  return types.some((t) => typeof t === 'string' && equalsIgnoreCase(shortType(t), type));
}

function idOf(value: JsonObject): string | null {
  const id = value.get('@id');
  if (typeof id !== 'string') return null;
  const trimmed = trimSpace(id);
  return trimmed === '' ? null : trimmed;
}

/** An object that only points to an item: `{"@id":"#product"}`. */
function isReference(value: JsonObject): boolean {
  const names = value.names;
  if (names.length === 0) return false;
  for (const name of names) {
    if (name !== '@id') return false;
  }
  return true;
}

/** string.Equals(a, b, OrdinalIgnoreCase): chars compared by their simple upper-case mapping. */
function equalsIgnoreCase(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y && foldChar(x) !== foldChar(y)) return false;
  }
  return true;
}

function foldChar(c: number): number {
  if (c < 0x80) return c >= 97 && c <= 122 ? c - 32 : c;
  const upper = String.fromCharCode(c).toUpperCase();
  // one char, and never an ASCII one: in .NET 'ſ' is not 's' and 'ı' is not 'i'
  return upper.length === 1 && upper.charCodeAt(0) >= 0x80 ? upper.charCodeAt(0) : c;
}

// ----- reading the page -----

/** The JSON-LD of the document: every `<script type="application/ld+json">` block read into items. */
export function documentJsonLd(document: HtmlDocument): StructuredData {
  const source = document.source;
  let items: StructuredItem[] | null = null;
  let errors: StructuredDataError[] | null = null;

  for (const node of document.nodes) {
    if (node.key !== Tag.Script || node.innerStart <= 0 || node.innerEnd < node.innerStart) continue;
    if (!isJsonLd(attrRaw(node, 'type'))) continue;

    const block = clean(source.slice(node.innerStart, node.innerEnd + 1));
    if (block === '') continue;

    const [values, error] = readValues(block, false);
    if (error !== null) (errors ??= []).push(new StructuredDataError(StructuredDataSource.JsonLd, node.start, error));
    for (const value of values) add(value, node.start, (items ??= []), 0);
  }
  return new StructuredData(items ?? [], errors ?? [], document.base);
}

/** "application/ld+json", in any case, with spaces or with parameters after a ';'. */
export function isJsonLd(rawType: string): boolean {
  if (rawType === '') return false;
  let type = rawType.indexOf('&') >= 0 || rawType.indexOf('\r') >= 0 ? decode(rawType, true) : rawType;
  const semicolon = type.indexOf(';');
  if (semicolon >= 0) type = type.slice(0, semicolon);
  return equalsIgnoreCase(trimSpace(type), 'application/ld+json');
}

/** The block without what wraps the JSON: spaces, `<!-- -->`, CDATA, a trailing ';' or ','. */
export function clean(text: string): string {
  for (;;) {
    const length = text.length;
    text = trimSpace(text);
    if (text.startsWith('<!--')) text = text.slice(4);
    if (text.endsWith('-->')) text = text.slice(0, -3);
    if (text.startsWith('<![CDATA[')) text = text.slice(9);
    if (text.endsWith(']]>')) text = text.slice(0, -3);
    // "//<![CDATA[" and "//]]>" are comments, which the reader skips
    let end = text.length;
    while (end > 0) {
      const c = text.charCodeAt(end - 1);
      if (c === 32 || c === 9 || c === 13 || c === 10 || c === 59 || c === 44) end--;
      else break;
    }
    text = text.slice(0, end);
    if (text.length === length) return text;
  }
}

/** The values of the block; when it cannot be read, those read before the mistake and its message. */
export function readValues(text: string, decoded: boolean): [JsonValue[], string | null] {
  const values: JsonValue[] = [];
  let error = readJsonValues(text, values);
  if (error === null) return [values, null];

  // raw line breaks and tabs in strings, \' and other escapes JSON does not have
  let partial = values;
  const repaired = repair(text);
  if (repaired !== null) {
    const second: JsonValue[] = [];
    if (readJsonValues(repaired, second) === null) return [second, null];
    if (second.length > partial.length) partial = second;
  }

  // {...},{...}: objects with commas between them, as if in an array
  if (text.charCodeAt(0) === 123) {
    const third: JsonValue[] = [];
    if (readJsonValues('[' + (repaired ?? text) + ']', third) === null) return [third, null];
  }

  // the whole block escaped as HTML: {&quot;@type&quot;:&quot;Product&quot;}
  if (!decoded && partial.length === 0 && (text.indexOf('&quot;') >= 0 || text.indexOf('&#34;') >= 0)) {
    const [fourth, decodedError] = readValues(clean(decode(text, false)), true);
    if (decodedError === null) return [fourth, null];
    if (fourth.length > 0) partial = fourth;
  }
  return [partial, error];
}

/**
 * The text with what breaks JSON inside strings put right: control chars (a line break, a tab) escaped, `\'` made a
 * plain quote, a backslash before a char that is no escape made a backslash of its own. Null when there was nothing
 * to change.
 */
export function repair(text: string): string | null {
  let out = '';
  let from = 0; // text[from, i) is still to be copied
  let inString = false;
  let changed = false;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!inString) {
      if (c === 34) inString = true;
      continue;
    }
    if (c === 34) {
      inString = false;
    } else if (c === 92) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next === 34 || next === 92 || next === 47 || next === 98 || next === 102 || next === 110 || next === 114 || next === 116) {
        i++;
      } else if (next === 117 && i + 5 < text.length && isHex4(text, i + 2)) {
        i += 5;
      } else if (next === 39) {
        out += text.slice(from, i) + "'";
        i++;
        from = i + 1;
        changed = true;
      } else {
        out += text.slice(from, i) + '\\\\';
        from = i + 1;
        changed = true;
      }
    } else if (c < 32) {
      out += text.slice(from, i) + (c === 10 ? '\\n' : c === 13 ? '\\r' : c === 9 ? '\\t' : '\\u' + c.toString(16).padStart(4, '0'));
      from = i + 1;
      changed = true;
    }
  }
  return changed ? out + text.slice(from) : null;
}

function isHex4(s: string, at: number): boolean {
  for (let k = at; k < at + 4; k++) {
    const c = s.charCodeAt(k);
    if (!((c >= 48 && c <= 57) || ((c | 0x20) >= 97 && (c | 0x20) <= 102))) return false;
  }
  return true;
}

const maxArrayDepth = 8;

/** The items of a value: an object (or the items of its "@graph"), the objects of an array. */
function add(value: JsonValue, position: number, items: StructuredItem[], depth: number): void {
  if (Array.isArray(value)) {
    if (depth >= maxArrayDepth) return;
    for (const item of value) add(item, position, items, depth + 1);
    return;
  }
  if (!(value instanceof JsonObject)) return;

  const graph = value.get('@graph');
  if (graph !== undefined) {
    // the object itself only when it is an item too: {"@context":...,"@graph":[...]} is not
    if (value.has('@type')) items.push(new StructuredItem(value, StructuredDataSource.JsonLd, position));
    if (depth < maxArrayDepth) add(graph, position, items, depth + 1);
    return;
  }
  for (const name of value.names) {
    if (name !== '@context') {
      items.push(new StructuredItem(value, StructuredDataSource.JsonLd, position));
      return;
    }
  }
}
