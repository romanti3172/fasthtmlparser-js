// jsonLd() and the item model: JsonLdTests of z3l.FastHtmlParser (.NET), ported. The blocks of a page as the shops
// write them, the mistakes in them that are put right, and the getters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parse,
  readJsonLd,
  JsonNumber,
  JsonObject,
  StructuredData,
  StructuredDataSource,
  writeJson,
  toPlain,
} from '../src/index.ts';
import { readJsonValues, toDecimal, type JsonValue } from '../src/json.ts';

const read = (html: string, url?: string) => parse(html, url).jsonLd();

const page = (...blocks: string[]) =>
  '<html><head>' + blocks.map((b) => `<script type="application/ld+json">${b}</script>`).join('') + '</head><body></body></html>';

// ----- what the shops write -----

test('Product with an offer', () => {
  const data = read(page('{"@context":"https://schema.org","@type":"Product","name":"X","offers":{"@type":"Offer","price":"21699","priceCurrency":"RUB"}}'));
  assert.equal(data.items.length, 1);
  assert.equal(data.errors.length, 0);
  const product = data.items[0];
  assert.equal(product.source, StructuredDataSource.JsonLd);
  assert.deepEqual(product.types, ['Product']);
  assert.ok(product.is('Product'));
  assert.ok(product.is('product'));
  assert.ok(product.is('https://schema.org/Product'));
  assert.ok(!product.is('Offer'));
  assert.equal(product.getString('name'), 'X');

  const offer = product.getItem('offers')!;
  assert.ok(offer.is('Offer'));
  assert.equal(offer.getDecimal('price'), '21699');
  assert.equal(offer.getNumber('price'), 21699);
  assert.equal(offer.getString('price'), '21699');
  assert.equal(offer.getString('priceCurrency'), 'RUB');
  assert.equal(data.find('Product'), product);
  assert.equal(data.find('Offer')!.getDecimal('price'), '21699');
});

test('@graph is opened (M.Video)', () => {
  const data = read(page(`
    {"@context":"https://schema.org/","@graph":[{"@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Главная","item":"https://www.mvideo.ru/"}]},
    {"@type":"Product","name":"Смартфон Apple iPhone 16 128GB Black (без RuStore)","sku":"30074323","brand":{"@type":"Brand","name":"Apple"},
    "offers":{"@type":"Offer","url":"https://www.mvideo.ru/products/30074323","price":69999,"priceCurrency":"RUB","availability":"https://schema.org/InStock"}}]}`));
  assert.deepEqual(data.items.map((i) => i.types[0]), ['BreadcrumbList', 'Product']);
  const product = data.find('Product')!;
  assert.equal(product.getItem('brand')!.getString('name'), 'Apple');
  assert.equal(product.getString('sku'), '30074323');
  assert.equal(product.getItem('offers')!.getDecimal('price'), '69999');
  assert.equal(product.getItem('offers')!.getString('price'), '69999');
  assert.equal(product.getItem('offers')!.getString('availability'), 'https://schema.org/InStock');
  assert.equal(data.find('ListItem')!.getString('name'), 'Главная');
});

test('an array at the top, and variants (Nike)', () => {
  const data = read(page(`
    [{"@context":"https://schema.org","@type":"ProductGroup","@id":"https://www.nike.com/t/air-force-1#group","name":"Air Force 1 Low Men's Shoes","productGroupID":"XVPIszaq",
    "hasVariant":[{"@type":"Product","name":"Size 6","size":"6","offers":{"@type":"Offer","price":73.97,"priceCurrency":"USD"}},
    {"@type":"Product","name":"Size 6.5","size":"6.5","offers":{"@type":"Offer","price":"73.97","priceCurrency":"USD","availability":"https://schema.org/OutOfStock"}}]}]`));
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].id, 'https://www.nike.com/t/air-force-1#group');
  assert.ok(!data.items[0].is('Product'));

  const variants = data.findAll('Product');
  assert.equal(variants.length, 2);
  assert.deepEqual(variants.map((v) => v.getString('size')), ['6', '6.5']);
  assert.equal(variants[0].getItem('offers')!.getDecimal('price'), '73.97');
  assert.equal(variants[1].getItem('offers')!.getDecimal('price'), '73.97');
  assert.equal(data.items[0].getItems('hasVariant').length, 2);
  assert.equal(data.findById('https://www.nike.com/t/air-force-1#group'), data.items[0]);
});

test('a trailing comma after the block (Kaspi)', () => {
  const data = read(`
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
{"@type":"ListItem","position":1,"item":{"@id":"https://kaspi.kz/shop/","name":"Kaspi Магазин"}},
{"@type":"ListItem","position":2,"item":{"@id":"https://kaspi.kz/shop/c/smartphones%20and%20gadgets","name":"Телефоны и гаджеты"}},
{"@type":"ListItem","position":3,"item":{"@id":"https://kaspi.kz/shop/c/smartphones","name":"Смартфоны"}}]},
</script>`);
  assert.equal(data.errors.length, 0);
  const crumbs = data.find('BreadcrumbList')!.getItems('itemListElement');
  // "item" has a name of its own: a crumb, not a reference to follow
  assert.deepEqual(crumbs.map((c) => c.getItem('item')!.getString('name')), ['Kaspi Магазин', 'Телефоны и гаджеты', 'Смартфоны']);
  assert.deepEqual(crumbs.map((c) => c.getString('position')), ['1', '2', '3']);
  assert.equal(crumbs[2].getUrl('item'), 'https://kaspi.kz/shop/c/smartphones');
});

test('relative addresses are made absolute', () => {
  const block = `
{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
{"@type":"ListItem","position":1,"name":"Главная","item":"/"},
{"@type":"ListItem","position":2,"name":"Электроника","item":"/c/el"},
{"@type":"ListItem","position":3,"item":{"@id":"/c/phones","name":"Смартфоны"}}]}`;
  let crumbs = read(page(block), 'https://shop.example.com/p/iphone-16').find('BreadcrumbList')!.getItems('itemListElement');
  assert.deepEqual(crumbs.map((c) => c.getUrl('item')), ['https://shop.example.com/', 'https://shop.example.com/c/el', 'https://shop.example.com/c/phones']);

  // without the address of the page they stay as written
  crumbs = read(page(block)).find('BreadcrumbList')!.getItems('itemListElement');
  assert.equal(crumbs[1].getUrl('item'), '/c/el');
});

test('images as strings, arrays and objects', () => {
  const product = read(page(`
{"@type":"Product","name":"x",
 "image":["/i/1.jpg",{"@type":"ImageObject","url":"https://cdn.example.com/2.jpg"},{"@type":"ImageObject","contentUrl":"3.jpg"}],
 "logo":{"@type":"ImageObject","url":"/logo.png"}}`), 'https://example.com/p/1').items[0];
  assert.equal(product.getUrl('image'), 'https://example.com/i/1.jpg');
  assert.deepEqual(product.getUrls('image'), ['https://example.com/i/1.jpg', 'https://cdn.example.com/2.jpg', 'https://example.com/p/3.jpg']);
  assert.equal(product.getUrl('logo'), 'https://example.com/logo.png');
  assert.equal(product.getUrl('video'), null);
  assert.deepEqual(product.getUrls('video'), []);
});

test('HTML entities in strings are decoded', () => {
  const product = read(page('{"@type":"Product","name":"Сметана 15%, 250&nbsp;г","brand":"Tom &amp; Jerry","description":"AT&T  "}')).items[0];
  assert.equal(product.getString('name'), 'Сметана 15%, 250 г');
  assert.equal(product.getString('brand'), 'Tom & Jerry');
  assert.equal(product.getString('description'), 'AT&T');
  // the value itself is as the page wrote it
  assert.equal(product.value.get('brand'), 'Tom &amp; Jerry');
});

test('references by id are followed (Yoast)', () => {
  const data = read(page(`
{"@context":"https://schema.org","@graph":[
 {"@type":"WebPage","@id":"https://example.com/p/#webpage","name":"Page","breadcrumb":{"@id":"https://example.com/p/#breadcrumb"},"isPartOf":{"@id":"https://example.com/#website"}},
 {"@type":"BreadcrumbList","@id":"https://example.com/p/#breadcrumb","itemListElement":[{"@type":"ListItem","position":1,"name":"Home"}]},
 {"@type":"WebSite","@id":"https://example.com/#website","name":"Example","publisher":{"@id":"https://example.com/#org"}},
 {"@type":"Organization","@id":"https://example.com/#org","name":"Example Inc.","logo":{"@type":"ImageObject","@id":"https://example.com/#logo","url":"https://example.com/logo.png"}}]}`));
  const webPage = data.find('WebPage')!;
  assert.equal(webPage.getItem('breadcrumb'), data.find('BreadcrumbList'));
  assert.equal(webPage.getItem('isPartOf')!.getItem('publisher')!.getString('name'), 'Example Inc.');
  // an id that is nowhere on the page: the reference itself
  const missing = read(page('{"@type":"WebPage","breadcrumb":{"@id":"#none"}}')).items[0].getItem('breadcrumb')!;
  assert.equal(missing.id, '#none');
  assert.equal(missing.types.length, 0);
  // nested items are found by id too; references are not items
  assert.equal(data.findById('https://example.com/#logo')!.getUrl('url'), 'https://example.com/logo.png');
  assert.ok(data.findById('https://example.com/p/#breadcrumb')!.is('BreadcrumbList'));
  assert.equal(data.findById('#none'), null);
});

test('getUrl of a reference is the address of the item', () => {
  const data = read(page(`
{"@context":"https://schema.org","@graph":[
 {"@type":"Article","@id":"https://example.com/p/#article","image":{"@id":"https://example.com/p/#primaryimage"},"thumbnailUrl":"https://example.com/t.jpg"},
 {"@type":"ImageObject","@id":"https://example.com/p/#primaryimage","url":"https://example.com/photo.jpg","contentUrl":"https://example.com/photo.jpg"}]}`));
  const article = data.find('Article')!;
  assert.equal(article.getUrl('image'), 'https://example.com/photo.jpg');
  assert.deepEqual(article.getUrls('image'), ['https://example.com/photo.jpg']);
  // an id that is nowhere on the page: the id itself, as before
  assert.equal(read(page('{"@type":"Article","image":{"@id":"https://example.com/#none"}}')).items[0].getUrl('image'), 'https://example.com/#none');
});

test('the blocks of the page, in order, with positions', () => {
  const first = '<script type="application/ld+json">{"@type":"Organization","name":"A"}</script>';
  const second = '<script type="application/ld+json">[{"@type":"WebSite"},{"@type":"Product","name":"B"}]</script>';
  const html = '<html><head><title>t</title>' + first + '<script>var x = {"@type":"Product"};</script>'
    + '<script type="application/json">{"@type":"Product"}</script></head><body><p>text</p>' + second + '</body></html>';
  const data = read(html);
  assert.deepEqual(data.items.map((i) => i.types[0]), ['Organization', 'WebSite', 'Product']);
  assert.equal(data.items[0].position, html.indexOf(first));
  assert.equal(data.items[1].position, html.indexOf(second));
  assert.equal(data.items[2].position, data.items[1].position);
});

test('type attribute variants', () => {
  for (const type of ['application/ld+json', 'APPLICATION/LD+JSON', ' application/ld+json ', 'application/ld+json; charset=utf-8']) {
    assert.equal(read(`<script type="${type}">{"@type":"Thing"}</script>`).items.length, 1, type);
  }
  for (const type of ['application/json', 'text/javascript', 'application/ld+json2', '']) {
    assert.equal(read(`<script type="${type}">{"@type":"Thing"}</script>`).items.length, 0, type);
  }
  assert.equal(read('<script>{"@type":"Thing"}</script>').items.length, 0);
});

test('types', () => {
  const item = read(page('{"@type":["http://schema.org/Product","schema:Thing","https://example.com/vocab/Widget",""," "]}')).items[0];
  assert.deepEqual(item.types, ['Product', 'Thing', 'https://example.com/vocab/Widget']);
  assert.ok(item.is('thing'));
  assert.equal(item.toString(), 'Product, Thing, https://example.com/vocab/Widget');

  const untyped = read(page('{"name":"no type"}')).items[0];
  assert.equal(untyped.types.length, 0);
  assert.equal(untyped.getString('name'), 'no type');

  // findAll compares the whole type
  const data = read(page('{"@type":"NewsArticle","author":{"@type":"Person","name":"A"}}'));
  assert.equal(data.find('Article'), null);
  assert.equal(data.find('person')!.getString('name'), 'A');
});

test('context only is no item', () => {
  const data = read(page('{"@context":"https://schema.org"}', '{"@context":"https://schema.org","@graph":[]}', '[]', '{}', '42', '"text"'));
  assert.equal(data.items.length, 0);
  assert.equal(data.errors.length, 0);
  assert.equal(read('<script type="application/ld+json"></script><script type="application/ld+json">  </script>').items.length, 0);
});

test('a graph root with a type of its own is an item too', () => {
  const data = read(page('{"@type":"WebPage","name":"page","@graph":[{"@type":"Product","name":"p"}]}'));
  assert.deepEqual(data.items.map((i) => i.types[0]), ['WebPage', 'Product']);
  assert.equal(data.findAll('Product').length, 1, 'the graph is not walked twice');
});

// ----- mistakes put right -----

test('raw line breaks and tabs in strings', () => {
  const data = read(page('{"@type":"Product","name":"Line one\nline two","description":"a\tb\r\nc\u0001"}'));
  assert.equal(data.errors.length, 0);
  assert.equal(data.items[0].getString('name'), 'Line one\nline two');
  assert.equal(data.items[0].getString('description'), 'a\tb\r\nc\u0001');
});

test('bad escapes in strings', () => {
  const item = read(page(String.raw`{"@type":"Product","name":"Men\'s shoes","sku":"A\B\x","ok":"A\"\\\/","half":"\u12"}`)).items[0];
  assert.equal(item.getString('name'), "Men's shoes");
  assert.equal(item.getString('sku'), String.raw`A\B\x`);
  assert.equal(item.getString('ok'), 'A"\\/');
  assert.equal(item.getString('half'), String.raw`\u12`);
});

test('wrappers, comments and trailing commas', () => {
  for (const block of [
    '<![CDATA[{"@type":"Thing","name":"a"}]]>',
    '//<![CDATA[\n{"@type":"Thing","name":"a"}\n//]]>',
    '<!--{"@type":"Thing","name":"a"}-->',
    '{"@type":"Thing","name":"a"};',
    ' {"@type":"Thing","name":"a",} ; ',
    '/* made by a plugin */ {"@type":"Thing", // a comment\n  "name":"a"}',
    '[{"@type":"Thing","name":"a"},]',
  ]) {
    const data = read(page(block));
    assert.equal(data.errors.length, 0, block);
    assert.equal(data.items.length, 1, block);
    assert.equal(data.items[0].getString('name'), 'a', block);
  }
});

test('several objects in one block', () => {
  for (const block of [
    '{"@type":"Organization"}{"@type":"Product"}',
    '{"@type":"Organization"} {"@type":"Product"}',
    '{"@type":"Organization"},{"@type":"Product"}',
    '{"@type":"Organization","name":"a\nb"},\n{"@type":"Product"}',
  ]) {
    const data = read(page(block));
    assert.equal(data.errors.length, 0, block);
    assert.deepEqual(data.items.map((i) => i.types[0]), ['Organization', 'Product'], block);
  }
});

test('a block escaped as HTML', () => {
  const data = read(page('{&quot;@type&quot;:&quot;Product&quot;,&quot;name&quot;:&quot;Tom &amp;amp; Jerry&quot;}', '{&#34;@type&#34;:&#34;Thing&#34;}'));
  assert.equal(data.errors.length, 0);
  assert.equal(data.find('Product')!.getString('name'), 'Tom & Jerry');
  assert.notEqual(data.find('Thing'), null);

  // mangled beyond that (seen on a page of the Telegraph): an error
  assert.equal(read(page('{ & #34;@type&# 34;: & #34;Thing&# 34;}')).errors.length, 1);
});

test('a broken block is an error, and the others are read', () => {
  const html = page('{"@type":"Organization","name":"A"}', '{"@type":"Product","name":"B" "price":1}', 'undefined', '{"@type":"Thing"}');
  let data = read(html);
  assert.deepEqual(data.items.map((i) => i.types[0]), ['Organization', 'Thing']);
  assert.equal(data.errors.length, 2);
  assert.ok(data.errors.every((e) => e.source === StructuredDataSource.JsonLd && e.message.length > 0));
  const scripts: number[] = [];
  for (let i = html.indexOf('<script'); i >= 0; i = html.indexOf('<script', i + 1)) scripts.push(i);
  assert.deepEqual(data.errors.map((e) => e.position), [scripts[1], scripts[2]]);
  assert.ok(data.errors[0].toString().startsWith('JsonLd at '));

  // what was read before the mistake is kept
  data = read(page('{"@type":"Organization"}{"@type":"Product" "name":"x"}'));
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].types[0], 'Organization');
  assert.equal(data.errors.length, 1);
});

test('hostile blocks do not throw or hang', () => {
  const start = performance.now();
  const blocks = [
    '['.repeat(100_000),
    '{"a":'.repeat(70) + '1' + '}'.repeat(70),
    '{"a":"' + '\\'.repeat(99_999) + '"}',
    '"' + 'x'.repeat(1_000_000),
    '{'.repeat(50_000) + '}'.repeat(50_000),
    '['.repeat(7) + '{"@type":"Deep"}' + ']'.repeat(7),
  ];
  const data = read(page(...blocks));
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 10_000, `${elapsed} ms`);
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].types[0], 'Deep');
  assert.equal(data.errors.length, 5);

  // deep but legal: found within the limits, not walked past them
  const deep = read(page('{"a":'.repeat(60) + '{"@type":"Thing"}' + '}'.repeat(60)));
  assert.equal(deep.errors.length, 0);
  assert.equal(deep.findAll('Thing').length, 1);
});

// ----- values -----

test('strings from any value', () => {
  const item = read(page(`
{"@type":"Thing","s":"  a  ","n":1.50,"t":true,"f":false,"z":null,"e":"","w":"   ","arr":["", "first", "second"],
 "nums":[1, "2", null, {"@value":"3"}, {"x":1}, [4]],"v":{"@value":"value","@language":"ru"},"o":{"name":"x"}}`)).items[0];
  assert.equal(item.getString('s'), 'a');
  assert.equal(item.getString('n'), '1.50');
  assert.equal(item.getString('t'), 'true');
  assert.equal(item.getString('f'), 'false');
  assert.equal(item.getString('z'), null);
  assert.equal(item.getString('e'), null);
  assert.equal(item.getString('w'), null);
  assert.equal(item.getString('arr'), 'first');
  assert.deepEqual(item.getStrings('arr'), ['first', 'second']);
  assert.deepEqual(item.getStrings('nums'), ['1', '2', '3', '4']);
  assert.deepEqual(item.getStrings('s'), ['a']);
  assert.deepEqual(item.getStrings('missing'), []);
  assert.equal(item.getString('v'), 'value');
  assert.equal(item.getString('o'), null);
  assert.equal(item.getString('missing'), null);
  assert.ok(item.has('z'));
  assert.ok(!item.has('missing'));
  assert.equal(item.getItems('s').length, 0);
  assert.equal(item.getItems('o').length, 1);
  assert.equal(item.getItems('nums').length, 2);
  assert.equal(item.getItem('missing'), null);
});

test('numbers', () => {
  const item = read(page(`
{"@type":"Offer","a":2599000,"b":"86.99","c":"1 990","d":"1 990,50","e":"1,990.50","f":"1.990,50","g":"1,990","h":"12,5",
 "i":"1,000,000","j":"1.000.000","k":"-5","l":"$86.99","m":"","n":"abc","o":["", "7"],"p":{"@value":"8.5"},"q":true,"r":"1'990","s":"+3","t":1e3,"u":"0.0"}`)).items[0];
  const expected: Record<string, string | null> = {
    a: '2599000', b: '86.99', c: '1990', d: '1990.50', e: '1990.50', f: '1990.50', g: '1990', h: '12.5', i: '1000000',
    j: '1000000', k: '-5', l: null, m: null, n: null, o: '7', p: '8.5', q: null, r: '1990', s: '3', t: '1000', u: '0.0', missing: null,
  };
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(item.getDecimal(name), value, name);
    assert.equal(item.getNumber(name), value === null ? null : Number(value), name);
  }
});

test('decimals as .NET reads and writes them', () => {
  // checked against decimal / Utf8JsonReader.TryGetDecimal of .NET 10
  const cases: [string, string | null][] = [
    ['0', '0'], ['-0', '0'], ['0.0', '0.0'], ['1.50', '1.50'], ['1e3', '1000'], ['1.50e1', '15.0'], ['1.5e-1', '0.15'],
    ['150e-2', '1.50'], ['1e-28', '0.0000000000000000000000000001'], ['1e-29', '0.0000000000000000000000000000'],
    ['1e28', '10000000000000000000000000000'], ['1e29', null], ['79228162514264337593543950335', '79228162514264337593543950335'],
    ['79228162514264337593543950336', null], ['0.1234567890123456789012345678901', '0.1234567890123456789012345679'],
    ['12345678901234567890123456789.5', '12345678901234567890123456790'], ['0.00e-3', '0.00000'], ['1e-1000', '0.0000000000000000000000000000'],
    ['1e1000', null], ['9999999999999999999999999999.9', '10000000000000000000000000000'],
    ['0.99999999999999999999999999999', '1.0000000000000000000000000000'], ['0.000000000000000000000000000051', '0.0000000000000000000000000001'],
    ['0.00000000000000000000000000005', '0.0000000000000000000000000000'],
  ];
  for (const [text, want] of cases) assert.equal(toDecimal(text), want, text);
  // a tie: decimal.Parse (a string) rounds to even; Utf8JsonReader (a JSON number) rounds it up from the 30th digit it
  // counts on, the zeros after the point included
  for (const [text, json, string] of [
    ['1.00000000000000000000000000005', '1.0000000000000000000000000001', '1.0000000000000000000000000000'],
    ['0.000593055076442906802861804185e1', '0.0059305507644290680286180419', null],
    ['0.00593055076442906802861804185e0', '0.0059305507644290680286180418', null],
    ['0.000000000000000000000000000250', '0.0000000000000000000000000002', '0.0000000000000000000000000002'],
    ['0.12345678901234567890123456785', '0.1234567890123456789012345678', '0.1234567890123456789012345678'],
  ]) {
    assert.equal(toDecimal(text!), json, text!);
    if (string !== null) assert.equal(toDecimal(text!, false), string, text!);
  }
});

test('addresses are resolved as System.Uri resolves them', () => {
  // what getUrl gives in .NET 10 on Windows, on https://shop.example.com/p/1
  const cases: [string, string][] = [
    ['15%, 250 г', 'https://shop.example.com/p/15%25, 250 г'], ['A\\B\\x', 'https://shop.example.com/p/A/B/x'], ['\\u12', 'https://shop.example.com/u12'],
    ['\ufffdx', 'https://shop.example.com/p/%EF%BF%BDx'], ['https://exa mple.com/', 'https://exa mple.com/'], ['https:/p/x', 'https://shop.example.com/p/x'],
    ['HTTPS:x', 'https://shop.example.com/p/x'], ['https:/\\x/y', 'https:/\\x/y'], ['//#x', '//#x'], ['//*p/#x', '//*p/#x'], ['/\\p/#x', 'https://shop.example.com//p/#x'],
    ['#a ]', 'https://shop.example.com/p/1#a ]'], ["#a '", "https://shop.example.com/p/1#a '"], ['/p/#\tx', 'https://shop.example.com/p/#\tx'],
    ['//a,b/x', '//a,b/x'], ['//a_b.com/x', 'https://a_b.com/x'], ['//1/x', 'https://0.0.0.1/x'], ['//0x1.0x2.3/x', 'https://1.2.0.3/x'],
    ['//010.1/x', 'https://8.0.0.1/x'], ['//[fe80::1%eth0]/x', 'https://[fe80::1]/x'], ['//[::1]:8080/x', 'https://[::1]:8080/x'], ['//[zz]/x', '//[zz]/x'],
    ['//a:99999/x', '//a:99999/x'], ['//a\\b/x', '//a\\b/x'], ['\\\\a\\b\\c?x#y', 'file://a/b/c%3Fx%23y'], ['\\/a/x', 'https://a/x'], ['\\\\', 'https://shop.example.com//'],
    ['file://///etc/x', 'file://etc/x'], ['FILE:///C:/a b', 'file:///C:/a b'], ['file:///etc/../x', 'file:///x'], ['c:\\x', 'file:///c:/x'], ['file:/x', 'file:/x'],
    ['c:', 'https://shop.example.com/p/c:'], ['https:?q', 'https://shop.example.com/p/?q'],
    ['FILE://C:/a b', 'file:///C:/a b'], ['file://c:x', 'file://c:x'], ['file://1/x', 'file://0.0.0.1/x'], ['file://', 'file:///'],
    ['file:////e,t/x', 'file:////e,t/x'], ['FILE:///C:}/a', 'FILE:///C:}/a'], ['FILE:///C|/x', 'file:///C:/x'], ['c|/x', 'file:///c:/x'], ['FILE://///C:/a b', 'file:///C:/a b'],
    ['//[:1]/x', '//[:1]/x'], ['//[2001:DB8:0:0:8:800:200C:417A]/x', 'https://[2001:db8::8:800:200c:417a]/x'], ['//[::ffff:102:304]/x', 'https://[::ffff:1.2.3.4]/x'], ['//[::1]8080/x', 'https://[::1]/8080/x'], ['/\\/p', 'https://shop.example.com///p'],
  ];
  const item = read(page(JSON.stringify(Object.fromEntries([['@type', 'T'], ...cases.map(([u], i) => ['u' + i, u])]))), 'https://shop.example.com/p/1').items[0];
  cases.forEach(([u, want], i) => assert.equal(item.getUrl('u' + i), want, u));
});

// ----- the JSON reader -----

test('the JSON reader accepts and rejects what System.Text.Json does', () => {
  // [text, read to the end, the values read] as Utf8JsonReader (trailing commas, comments, several values) gives them
  const cases: [string, boolean, string][] = [
    ['{}{}', true, '[{},{}]'], ['1 2', true, '[1,2]'], ['1{}', false, '[]'], ['{}1', true, '[{},1]'], ['truefalse', true, '[true,false]'],
    ['1,', false, '[1]'], ['', true, '[]'], ['/* x */', true, '[]'], ['{"a" /*c*/ : 1}', false, '[]'], ['{"a"\n:1}', true, '[{"a":1}]'],
    ['{"a": 1 /*c*/ }', true, '[{"a":1}]'], ['/*', false, '[]'], ['//x\r{}', true, '[{}]'], ['﻿{}', false, '[]'],
    ['{"a":1,"a":2}', true, '[{"a":1,"a":2}]'], ['{"2":1,"1":2}', true, '[{"2":1,"1":2}]'], ['01', false, '[]'], ['-0', true, '[-0]'],
    ['1.', false, '[]'], ['.5', false, '[]'], ['1E+5', true, '[1E+5]'], ['[1,]', true, '[[1]]'], ['[,]', false, '[]'], ['{"a":1,,}', false, '[]'],
    ['"\t"', false, '[]'], ['{a:1}', false, '[]'], ['[1]/', false, '[[1]]'], ['1 //', true, '[1]'], ['{}}', false, '[{}]'],
    ['//a {}', false, '[]'], ['/* */{}', true, '[{}]'], ['1/x', false, '[1]'], ['1-', false, '[]'], ['"\\x"', false, '[]'],
    ['[' .repeat(64) + ']'.repeat(64), true, '[' + '['.repeat(64) + ']'.repeat(64) + ']'], ['['.repeat(65) + ']'.repeat(65), false, '[]'],
    ['12345678901234567890123456789012345678901234567890', true, '[12345678901234567890123456789012345678901234567890]'],
  ];
  for (const [text, ok, values] of cases) {
    const got: JsonValue[] = [];
    assert.equal(readJsonValues(text, got) === null, ok, JSON.stringify(text));
    assert.equal(writeJson(got), values, JSON.stringify(text));
  }
});

test('JSON values keep numbers, order and repeated properties; plain data on request', () => {
  const item = read(page('{"@type":"Offer","price":12345678901234567890.10,"2":"b","1":"a","x":1,"x":2}')).items[0];
  const price = item.value.get('price');
  assert.ok(price instanceof JsonNumber);
  assert.equal((price as JsonNumber).text, '12345678901234567890.10');
  assert.equal(item.getDecimal('price'), '12345678901234567890.10');
  assert.deepEqual(item.value.names, ['@type', 'price', '2', '1', 'x', 'x']);
  assert.equal(item.value.get('x')!.toString(), '2');
  assert.equal(item.value.toString(), '{"@type":"Offer","price":12345678901234567890.10,"2":"b","1":"a","x":1,"x":2}');
  assert.deepEqual(item.value.toObject(), { '@type': 'Offer', price: 12345678901234567890.1, 1: 'a', 2: 'b', x: 2 });
  assert.deepEqual(toPlain([new JsonNumber('1.5'), null]), [1.5, null]);
  assert.ok(item.value instanceof JsonObject);
  assert.deepEqual(JSON.parse(JSON.stringify(item.value)).price, 12345678901234567890.1); // JSON.stringify takes it
  // "__proto__" is an own property, as with JSON.parse
  const proto = read(page('{"@type":"T","__proto__":{"polluted":1}}')).items[0].value.toObject();
  assert.ok(Object.hasOwn(proto, '__proto__'));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

// ----- the document and the package -----

test('an empty page has no data', () => {
  const data = StructuredData.empty;
  assert.equal(data.items.length, 0);
  assert.equal(data.errors.length, 0);
  assert.equal(data.find('Product'), null);
  assert.equal(data.findById('x'), null);
  assert.equal(read('').items.length, 0);
  assert.equal(read('<p>no data</p>').items.length, 0);
});

test('readJsonLd(html, url) is jsonLd() of the parsed page', () => {
  const url = 'https://example.com/p/1';
  const html = page('{"@type":"Product","name":"X","image":"/1.jpg","offers":{"@type":"Offer","price":"10"}}');
  const data = readJsonLd(html, url);
  assert.equal(data.items[0].value.toString(), parse(html, url).jsonLd().items[0].value.toString());
  assert.equal(data.find('Product')!.getUrl('image'), 'https://example.com/1.jpg');
  assert.equal(data.find('Offer')!.getDecimal('price'), '10');
  assert.equal(readJsonLd(''), StructuredData.empty);
});

test('non-ASCII and surrogates', () => {
  const item = read(page('{"@type":"Thing","name":"Ёлка 🎄 \\ud83c\\udf84","bad":"\ud800x"}')).items[0];
  assert.equal(item.getString('name'), 'Ёлка 🎄 🎄');
  assert.equal(item.getString('bad'), '�x');
});

test('the fixtures do not throw', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dirs = ['books', 'quotes', 'webscraper'];
  for (const dir of dirs) {
    const base = new URL(`../testdata/${dir}/`, import.meta.url);
    for (const file of readdirSync(base).filter((f) => f.endsWith('.html'))) {
      const data = parse(readFileSync(new URL(file, base), 'utf8'), 'https://example.com/').jsonLd();
      for (const item of data.items) assert.ok(item.value instanceof JsonObject, file);
    }
  }
});
