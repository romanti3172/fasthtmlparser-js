// What tools/conformance/Features.cs (z3l.FastHtmlParser) writes for jsonLd, in the same shape, as JSON values that
// keep the text of numbers and the order of properties: compared with the .NET data as JSON text written anew.
import { JsonNumber, JsonObject, type JsonValue, type StructuredData, type StructuredItem } from '../src/index.ts';

function obj(entries: [string, JsonValue][]): JsonObject {
  return new JsonObject(entries.map((e) => e[0]), entries.map((e) => e[1]));
}

const num = (n: number) => new JsonNumber(String(n));

function short(item: StructuredItem): JsonObject {
  return obj([
    ['types', [...item.types]],
    ['id', item.id],
    ['value', item.value],
  ]);
}

/** UTF-8 byte offsets of the UTF-16 positions of the source, as Features.ByteOffsets counts them. */
export function byteOffsets(source: string): Int32Array {
  const bytes = new Int32Array(source.length + 1);
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    const n = c >= 0xd800 && c <= 0xdbff ? 4 : c >= 0xdc00 && c <= 0xdfff ? 0 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    bytes[i + 1] = bytes[i] + n;
  }
  return bytes;
}

function collect(value: JsonValue, types: Set<string>, ids: Set<string>, depth: number): void {
  if (depth > 64) return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, types, ids, depth + 1);
    return;
  }
  if (!(value instanceof JsonObject)) return;
  for (const [name, v] of value) {
    if (name === '@type') {
      if (typeof v === 'string') types.add(v);
      else if (Array.isArray(v)) for (const t of v) if (typeof t === 'string') types.add(t);
    } else if (name === '@id' && typeof v === 'string') ids.add(v);
    else collect(v, types, ids, depth + 1);
  }
}

/** Ordinal order of .NET strings: by UTF-16 code units, as JavaScript compares them. */
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function jsonLdDump(data: StructuredData, bytes: Int32Array): JsonObject {
  const items: JsonValue[] = [];
  for (const item of data.items) {
    const getters: [string, JsonValue][] = [];
    const seen = new Set<string>();
    for (const name of item.value.names) {
      if (seen.has(name)) continue; // a repeated property: the getters read the last one
      seen.add(name);
      getters.push([name, obj([
        ['string', item.getString(name)],
        ['strings', item.getStrings(name)],
        ['decimal', item.getDecimal(name)],
        ['url', item.getUrl(name)],
        ['urls', item.getUrls(name)],
        ['items', item.getItems(name).map(short)],
      ])]);
    }
    items.push(obj([
      ['types', [...item.types]],
      ['id', item.id],
      ['position', num(bytes[item.position])],
      ['value', item.value],
      ['getters', obj(getters)],
    ]));
  }

  const types = new Set<string>();
  const ids = new Set<string>();
  for (const item of data.items) collect(item.value, types, ids, 0);
  const find = [...types].sort(ordinal).map((type): [string, JsonValue] => [type, data.findAll(type).map(short)]);
  const findById = [...ids].sort(ordinal).map((id): [string, JsonValue] => {
    const found = data.findById(id);
    return [id, found === null ? null : short(found)];
  });

  return obj([
    ['items', items],
    ['errors', data.errors.map((e) => num(bytes[e.position]))],
    ['findAll', obj(find)],
    ['findById', obj(findById)],
  ]);
}
