// jsonLd() compared with what z3l.FastHtmlParser (.NET) makes of the same pages (tools/conformance/Features.cs):
// the items with their types, ids, positions (UTF-8 byte offsets), values (as JSON, numbers as written) and every
// getter of every property, the positions of the blocks that could not be read, findAll and findById.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parse, writeJson, JsonObject, type JsonValue } from '../src/index.ts';
import { readJsonValues } from '../src/json.ts';
import { byteOffsets, jsonLdDump } from './jsonld-dump.ts';

const testdata = new URL('../testdata/', import.meta.url);
const pageUrl = 'https://Example.com:443/catalog/page-1.html?sort=asc#top'; // as in tools/conformance/Features.cs

const sets: [input: string, expected: string][] = [
  ['conformance/input/', 'features/expected-conformance/'],
  ['features/input/', 'features/expected/'],
];

test('jsonLd() is the same as in .NET', () => {
  let pages = 0;
  let items = 0;
  let errors = 0;
  let getters = 0;
  const failures: string[] = [];
  for (const [input, expectedDir] of sets) {
    const files = readdirSync(new URL(expectedDir, testdata)).filter((f) => f.endsWith('.json')).sort();
    assert.ok(files.length > 100, `${files.length} pages in ${expectedDir}`);
    for (const file of files) {
      const name = file.slice(0, -5);
      const source = readFileSync(new URL(`${input}${name}.html`, testdata), 'utf8');
      const values: JsonValue[] = [];
      // read with the reader that keeps the text of numbers and the order of properties
      assert.equal(readJsonValues(readFileSync(new URL(`${expectedDir}${file}`, testdata), 'utf8'), values), null, file);
      const expected = (values[0] as JsonObject).get('jsonLd') as JsonObject;
      const got = jsonLdDump(parse(source, pageUrl).jsonLd(), byteOffsets(source));
      pages++;
      const expectedItems = expected.get('items') as JsonObject[];
      items += expectedItems.length;
      errors += (expected.get('errors') as JsonValue[]).length;
      for (const item of expectedItems) getters += (item.get('getters') as JsonObject).size;
      for (let i = 0; i < expected.size; i++) {
        const field = expected.names[i];
        const want = writeJson(expected.values[i]);
        const have = writeJson(got.get(field) ?? null);
        if (want !== have) failures.push(`${expectedDir}${file} jsonLd.${field}:\n  .NET: ${want.slice(0, 1500)}\n  JS:   ${have.slice(0, 1500)}`);
      }
    }
  }
  assert.deepStrictEqual(failures, []);
  assert.ok(pages >= 600 && items >= 60 && errors >= 8, `${pages} pages, ${items} items, ${errors} errors`);
  console.log(`${pages} pages: jsonLd identical in 4 fields, ${items} items, ${getters} properties with 6 getters each, ${errors} blocks that could not be read`);
});
