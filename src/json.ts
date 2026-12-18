// A JSON reader that accepts and rejects what System.Text.Json's Utf8JsonReader does with the options of the .NET
// JSON-LD reader (trailing commas allowed, comments skipped, depth up to 64, several values one after another),
// and keeps what JSON.parse loses: the text of numbers (big and decimal ones stay exact), the order of the
// properties (integer-like names too) and a property written twice.

/** A JSON value as it was read: numbers keep their text, objects their order and repeated properties. */
export type JsonValue = string | boolean | null | JsonNumber | JsonValue[] | JsonObject;

/**
 * A JSON number with the text it was written with ("1.50", "1e3", "12345678901234567890"): `valueOf()` gives the
 * JavaScript number, `text` the exact value.
 */
export class JsonNumber {
  /** The number as it is written in the JSON. */
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  /** The number as a JavaScript number (big numbers and long decimals lose precision). */
  valueOf(): number {
    return Number(this.text);
  }

  toString(): string {
    return this.text;
  }

  /** For JSON.stringify: the number as written where the runtime has `JSON.rawJSON`, otherwise the JavaScript number. */
  toJSON(): unknown {
    return rawJson ? rawJson(this.text) : Number(this.text);
  }
}

const rawJson = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;

/**
 * A JSON object with its properties in the order they were written. A property written more than once is kept
 * each time (as System.Text.Json keeps it); `get` gives the last one, as System.Text.Json does.
 */
export class JsonObject {
  /** The property names, in order; a name can be there more than once. */
  readonly names: readonly string[];
  /** The values, in the order of `names`. */
  readonly values: readonly JsonValue[];

  constructor(names: readonly string[], values: readonly JsonValue[]) {
    this.names = names;
    this.values = values;
  }

  /** The number of properties, each repeated one counted. */
  get size(): number {
    return this.names.length;
  }

  /** The value of the property (the last one when it is written more than once); undefined when it is missing. */
  get(name: string): JsonValue | undefined {
    const names = this.names;
    for (let i = names.length - 1; i >= 0; i--) {
      if (names[i] === name) return this.values[i];
    }
    return undefined;
  }

  /** Whether the object has the property, whatever its value. */
  has(name: string): boolean {
    return this.names.lastIndexOf(name) >= 0;
  }

  /** The properties as [name, value] pairs, in order, repeated ones included. */
  *[Symbol.iterator](): IterableIterator<[string, JsonValue]> {
    for (let i = 0; i < this.names.length; i++) yield [this.names[i], this.values[i]];
  }

  /** A plain object (numbers as JavaScript numbers, the last of a repeated property), as JSON.parse would give it. */
  toObject(): Record<string, unknown> {
    return toPlain(this) as Record<string, unknown>;
  }

  /** For JSON.stringify: a plain object, numbers as written where the runtime has `JSON.rawJSON`. */
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < this.names.length; i++) setOwn(out, this.names[i], this.values[i]);
    return out;
  }

  /** The object written as JSON: compact, numbers as they were written, repeated properties kept. */
  toString(): string {
    return writeJson(this);
  }
}

/** The value as plain JavaScript data (as JSON.parse would give it): numbers as numbers, objects as plain objects. */
export function toPlain(value: JsonValue): unknown {
  if (value instanceof JsonNumber) return Number(value.text);
  if (value instanceof JsonObject) {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < value.names.length; i++) {
      setOwn(out, value.names[i], toPlain(value.values[i]));
    }
    return out;
  }
  if (Array.isArray(value)) return value.map(toPlain);
  return value;
}

/** out[name] = value, as JSON.parse sets it: an own property even for "__proto__". */
function setOwn(out: Record<string, unknown>, name: string, value: unknown): void {
  if (name === '__proto__') Object.defineProperty(out, name, { value, enumerable: true, writable: true, configurable: true });
  else out[name] = value;
}

/** The value written as JSON: compact, numbers as they were written, the properties of objects in order. */
export function writeJson(value: JsonValue): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof JsonNumber) return value.text;
  if (Array.isArray(value)) {
    let out = '[';
    for (let i = 0; i < value.length; i++) out += (i > 0 ? ',' : '') + writeJson(value[i]);
    return out + ']';
  }
  let out = '{';
  for (let i = 0; i < value.names.length; i++) {
    out += (i > 0 ? ',' : '') + JSON.stringify(value.names[i]) + ':' + writeJson(value.values[i]);
  }
  return out + '}';
}

// ----- the reader -----

/** The most containers one inside another, as JsonReaderOptions.MaxDepth = 64. */
const maxDepth = 64;

class JsonSyntaxError extends Error {}

/**
 * Reads the JSON values of the text one after another, as Utf8JsonReader does with AllowMultipleValues, trailing
 * commas and comments skipped. The values read before a mistake are added to `values` too. Returns null when the
 * whole text was read, otherwise what is wrong.
 */
export function readJsonValues(text: string, values: JsonValue[]): string | null {
  const reader = new Reader(text);
  try {
    for (;;) {
      reader.skip();
      if (reader.pos >= text.length) return null;
      values.push(reader.value(0));
    }
  } catch (e) {
    if (e instanceof JsonSyntaxError) return e.message;
    throw e;
  }
}

class Reader {
  readonly s: string;
  pos = 0;

  constructor(s: string) {
    this.s = s;
  }

  fail(what: string, at = this.pos): never {
    // the line and the char in it, counted from 0 as System.Text.Json counts them
    let line = 0;
    let lineStart = 0;
    for (let i = 0; i < at && i < this.s.length; i++) {
      if (this.s.charCodeAt(i) === 10) {
        line++;
        lineStart = i + 1;
      }
    }
    throw new JsonSyntaxError(`${what} LineNumber: ${line} | PositionInLine: ${at - lineStart}.`);
  }

  /** The char at pos for a message. */
  describe(at = this.pos): string {
    return at >= this.s.length ? 'The end of the data' : `'${this.s[at]}'`;
  }

  /** Skips whitespace (space, tab, CR, LF) and comments. */
  skip(): void {
    const s = this.s;
    const n = s.length;
    let i = this.pos;
    for (;;) {
      while (i < n) {
        const c = s.charCodeAt(i);
        if (c === 32 || c === 10 || c === 13 || c === 9) i++;
        else break;
      }
      if (i < n && s.charCodeAt(i) === 47 /* / */) {
        i = this.comment(i);
        continue;
      }
      this.pos = i;
      return;
    }
  }

  /** Skips whitespace only: between a property name and its ':' System.Text.Json takes no comment. */
  skipSpaces(): void {
    const s = this.s;
    let i = this.pos;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i++;
      else break;
    }
    this.pos = i;
  }

  /** The end of the comment that starts at i (a '/'). */
  comment(i: number): number {
    const s = this.s;
    const next = s.charCodeAt(i + 1);
    if (next === 47 /* / */) {
      // to the end of the line; a line or paragraph separator in it is an error
      for (let j = i + 2; j < s.length; j++) {
        const c = s.charCodeAt(j);
        if (c === 10 || c === 13) return j;
        if (c === 0x2028 || c === 0x2029) this.fail('Found invalid line or paragraph separator character while reading a comment.', j);
      }
      return s.length;
    }
    if (next === 42 /* * */) {
      const end = s.indexOf('*/', i + 2);
      if (end < 0) this.fail('Expected end of comment, but instead reached end of data.', i);
      return end + 2;
    }
    this.fail(`'${s[i + 1] ?? ''}' is invalid after '/' at the beginning of the comment. Expected either '/' or '*'.`, i + 1);
  }

  /** The value at pos (after whitespace); depth is the number of containers around it. */
  value(depth: number): JsonValue {
    const s = this.s;
    const c = s.charCodeAt(this.pos);
    switch (c) {
      case 34: // "
        return this.string();
      case 123: // {
        return this.object(depth + 1);
      case 91: // [
        return this.array(depth + 1);
      case 116: // t
        return this.literal('true', true);
      case 102: // f
        return this.literal('false', false);
      case 110: // n
        return this.literal('null', null);
      default:
        if (c === 45 || (c >= 48 && c <= 57)) return this.number();
        this.fail(`${this.describe()} is an invalid start of a value.`);
    }
  }

  literal<T extends JsonValue>(word: string, value: T): T {
    if (!this.s.startsWith(word, this.pos)) this.fail(`${this.describe()} is an invalid JSON literal. Expected the literal '${word}'.`);
    this.pos += word.length;
    return value;
  }

  number(): JsonNumber {
    const s = this.s;
    const start = this.pos;
    let i = start;
    if (s.charCodeAt(i) === 45) i++;
    let c = s.charCodeAt(i);
    if (c === 48) {
      i++;
    } else if (c >= 49 && c <= 57) {
      while (i < s.length && isDigit(s.charCodeAt(i))) i++;
    } else {
      this.fail(`${this.describe(i)} is invalid within a number, immediately after a sign character ('+' or '-'). Expected a digit ('0'-'9').`, i);
    }
    c = s.charCodeAt(i);
    if (c === 46 /* . */) {
      i++;
      if (!isDigit(s.charCodeAt(i))) this.fail(`${this.describe(i)} is invalid within a number, immediately after a decimal point ('.'). Expected a digit ('0'-'9').`, i);
      while (i < s.length && isDigit(s.charCodeAt(i))) i++;
      c = s.charCodeAt(i);
    }
    if (c === 101 || c === 69 /* e E */) {
      i++;
      c = s.charCodeAt(i);
      if (c === 43 || c === 45) i++;
      if (!isDigit(s.charCodeAt(i))) this.fail(`${this.describe(i)} is invalid within a number, immediately after the exponent ('e' or 'E'). Expected a digit ('0'-'9').`, i);
      while (i < s.length && isDigit(s.charCodeAt(i))) i++;
    }
    // a number ends with the data or a delimiter: , } ] whitespace or a comment
    if (i < s.length) {
      c = s.charCodeAt(i);
      if (!(c === 44 || c === 125 || c === 93 || c === 32 || c === 10 || c === 13 || c === 9 || c === 47)) {
        this.fail(`${this.describe(i)} is invalid within a number. Expected a delimiter.`, i);
      }
    }
    this.pos = i;
    return new JsonNumber(s.slice(start, i));
  }

  string(): string {
    const s = this.s;
    const start = this.pos + 1;
    let i = start;
    // a plain run: no escapes, no control chars, no surrogates
    for (; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 34) {
        this.pos = i + 1;
        return s.slice(start, i);
      }
      if (c === 92 || c < 32 || (c >= 0xd800 && c <= 0xdfff)) break;
    }

    let out = s.slice(start, i);
    for (; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c > 92 && c < 0xd800) {
        // a run of plain chars, copied at once
        const from = i;
        while (i + 1 < s.length && (c = s.charCodeAt(i + 1)) >= 32 && c !== 34 && c !== 92 && (c < 0xd800 || c > 0xdfff)) i++;
        out += s.slice(from, i + 1);
        continue;
      }
      if (c === 34) {
        this.pos = i + 1;
        return out;
      }
      if (c < 32) this.fail(`'0x${c.toString(16).padStart(2, '0').toUpperCase()}' is invalid within a JSON string. The string should be correctly escaped.`, i);
      if (c >= 0xd800 && c <= 0xdfff) {
        // the page is read as UTF-8: a lone surrogate becomes U+FFFD
        const d = s.charCodeAt(i + 1);
        if (c <= 0xdbff && d >= 0xdc00 && d <= 0xdfff) {
          out += s[i] + s[i + 1];
          i++;
        } else {
          out += '�';
        }
        continue;
      }
      if (c !== 92) {
        out += s[i];
        continue;
      }
      const e = s.charCodeAt(++i);
      switch (e) {
        case 34: out += '"'; break;
        case 92: out += '\\'; break;
        case 47: out += '/'; break;
        case 98: out += '\b'; break;
        case 102: out += '\f'; break;
        case 110: out += '\n'; break;
        case 114: out += '\r'; break;
        case 116: out += '\t'; break;
        case 117: { // u
          let code = 0;
          for (let k = 1; k <= 4; k++) {
            const h = hexValue(s.charCodeAt(i + k));
            if (h < 0) this.fail(`${this.describe(i + k)} is not a hex digit following '\\u' within a JSON string. The string should be correctly escaped.`, i + k);
            code = code * 16 + h;
          }
          // a lone surrogate written as \uD800 is kept as it is (.NET reads it and fails only when asked for the string)
          out += String.fromCharCode(code);
          i += 4;
          break;
        }
        default:
          if (i >= s.length) break;
          this.fail(`${this.describe(i)} is an invalid escapable character within a JSON string. The string should be correctly escaped.`, i);
      }
    }
    this.fail('Expected end of string, but instead reached end of data.', start - 1);
  }

  object(depth: number): JsonObject {
    if (depth > maxDepth) this.fail(`The maximum configured depth of ${maxDepth} has been exceeded. Cannot read next JSON object.`);
    const s = this.s;
    const names: string[] = [];
    const values: JsonValue[] = [];
    this.pos++;
    this.skip();
    if (s.charCodeAt(this.pos) === 125) {
      this.pos++;
      return new JsonObject(names, values);
    }
    for (;;) {
      if (s.charCodeAt(this.pos) !== 34) this.fail(`${this.describe()} is an invalid start of a property name. Expected a '"'.`);
      names.push(this.string());
      this.skipSpaces();
      if (s.charCodeAt(this.pos) !== 58) this.fail(`${this.describe()} is invalid after a property name. Expected a ':'.`);
      this.pos++;
      this.skip();
      if (this.pos >= s.length) this.fail('Expected a value, but instead reached end of data.');
      values.push(this.value(depth));
      this.skip();
      const c = s.charCodeAt(this.pos);
      if (c === 125) {
        this.pos++;
        return new JsonObject(names, values);
      }
      if (c !== 44) this.fail(`${this.describe()} is invalid after a value. Expected either ',', '}', or ']'.`);
      this.pos++;
      this.skip();
      if (s.charCodeAt(this.pos) === 125) { // a trailing comma
        this.pos++;
        return new JsonObject(names, values);
      }
    }
  }

  array(depth: number): JsonValue[] {
    if (depth > maxDepth) this.fail(`The maximum configured depth of ${maxDepth} has been exceeded. Cannot read next JSON array.`);
    const s = this.s;
    const values: JsonValue[] = [];
    this.pos++;
    this.skip();
    if (s.charCodeAt(this.pos) === 93) {
      this.pos++;
      return values;
    }
    for (;;) {
      if (this.pos >= s.length) this.fail('Expected a value, but instead reached end of data.');
      values.push(this.value(depth));
      this.skip();
      const c = s.charCodeAt(this.pos);
      if (c === 93) {
        this.pos++;
        return values;
      }
      if (c !== 44) this.fail(`${this.describe()} is invalid after a value. Expected either ',', '}', or ']'.`);
      this.pos++;
      this.skip();
      if (s.charCodeAt(this.pos) === 93) { // a trailing comma
        this.pos++;
        return values;
      }
    }
  }
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function hexValue(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  const l = c | 0x20;
  return l >= 97 && l <= 102 ? l - 87 : -1;
}

// ----- decimal numbers, as .NET's decimal reads and writes them -----

const decimalMax = (1n << 96n) - 1n;

/**
 * The number as .NET's `decimal` holds it, written as decimal.ToString(InvariantCulture) writes it ("1.50" keeps
 * its zero, "1e3" is "1000"): at most 28 digits after the point and a 96-bit integer of digits, rounded half to
 * even (as decimal.Parse; a JSON number as Utf8JsonReader.TryGetDecimal reads it, which rounds a tie up from the
 * 30th digit it counts on). Null when it is too big. `text` is a JSON number, or (with json false) the sign, digits and a point.
 */
export function toDecimal(text: string, json = true): string | null {
  let i = 0;
  const n = text.length;
  let negative = false;
  const sign = text.charCodeAt(0);
  if (sign === 45 || sign === 43) {
    negative = sign === 45;
    i++;
  }

  // the significant digits (leading zeros dropped, trailing ones kept, at most 30) and where the point is
  let digits = '';
  let nonZeroTail = false;
  let counted = 0;
  let scale = 0;
  let seenDigit = false;
  let seenPoint = false;
  for (; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 46 && !seenPoint) {
      seenPoint = true;
      continue;
    }
    if (!isDigit(c)) break;
    seenDigit = true;
    // Utf8JsonReader (Utf8Parser) counts the digits after the point with their leading zeros, and takes a non-zero
    // digit from the 30th it counts on (that one too) as a non-zero tail: a tie there is rounded up
    if (json && (seenPoint || c !== 48 || digits !== '') && ++counted >= 30 && c !== 48) nonZeroTail = true;
    if (c !== 48 || digits !== '') {
      if (digits.length < 30) digits += text[i];
      else if (c !== 48) nonZeroTail = true;
      if (!seenPoint) scale++;
    } else if (seenPoint) {
      scale--;
    }
  }
  if (!seenDigit) return null;
  if (i < n) {
    if (!json || (text.charCodeAt(i) | 0x20) !== 101) return null;
    i++;
    let expNegative = false;
    if (text.charCodeAt(i) === 45 || text.charCodeAt(i) === 43) expNegative = text.charCodeAt(i++) === 45;
    let e = 0;
    if (i >= n) return null;
    for (; i < n; i++) {
      const c = text.charCodeAt(i);
      if (!isDigit(c)) return null;
      if (e < 1e9) e = e * 10 + (c - 48);
    }
    scale += expNegative ? -e : e;
  }

  if (digits === '') {
    // zero, with as many places as were written (at most 28)
    return writeDecimal(0n, Math.min(Math.max(-scale, 0), 28), false);
  }
  if (scale > 29) return null;

  // the digits as an integer, while it fits and the scale stays within 28 places
  let e = scale;
  let m = 0n;
  let at = 0;
  for (;;) {
    const more = at < digits.length;
    if (!(e > 0 || (more && e > -28))) break;
    const d = more ? BigInt(digits.charCodeAt(at) - 48) : 0n;
    const next = m * 10n + d;
    if (next > decimalMax) break;
    m = next;
    if (more) at++;
    e--;
  }

  // rounded by the digits left: half to even
  if (at < digits.length && digits.charCodeAt(at) >= 53) {
    let up = true;
    if (digits.charCodeAt(at) === 53 && (m & 1n) === 0n) {
      let zeroTail = !nonZeroTail;
      for (let k = at + 1; k < digits.length && zeroTail; k++) zeroTail = digits.charCodeAt(k) === 48;
      if (zeroTail) up = false;
    }
    if (up) {
      m++;
      if (m > decimalMax) {
        m = 7922816251426433759354395034n;
        e++;
      }
    }
  }
  if (e > 0) return null;
  if (e <= -29) return writeDecimal(0n, 28, false);
  return writeDecimal(m, -e, negative);
}

function writeDecimal(m: bigint, scale: number, negative: boolean): string {
  let s = m.toString();
  if (scale > 0) {
    if (s.length <= scale) s = '0'.repeat(scale - s.length + 1) + s;
    s = s.slice(0, s.length - scale) + '.' + s.slice(s.length - scale);
  }
  return negative && m !== 0n ? '-' + s : s;
}
