// The built package works as an ES module and as CommonJS (run after `npm run build`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const page = '<ul><li class="a">one</li><li>two &amp; three</li></ul>';

function check(lib) {
  const doc = lib.parse(page, 'https://example.com/');
  assert.equal(doc.cssFirst('li.a').text(), 'one');
  assert.equal(doc.xpathValue('//li[2]'), 'two & three');
  assert.equal(doc.findByNameClass(lib.Tag.Li, 'a').text(), 'one');
  assert.equal(lib.XPathQuery.compile('count(//li)').value(doc), '2');
  const form = lib.parse('<form method=post><input name=a value="1 2"><input type=checkbox name=c checked></form>').forms()[0];
  assert.equal(new URLSearchParams(form.fields()).toString(), 'a=1+2&c=on');
  assert.deepEqual(doc.cssFirst('li.a').attributes().map(String), ['class="a"']);
  assert.equal(doc.markdown(), '- one\n- two & three');
  assert.equal(lib.htmlToMarkdown('<p>See <a href="/x">this</a></p>', { links: false }), 'See this');
  assert.equal(lib.sanitizeHtml('<p onclick="x()">Hi <script>alert(1)</script></p>'), '<p>Hi </p>');
  const options = new lib.SanitizeOptions({ linkRel: 'nofollow' });
  options.allowedTags.delete('b');
  assert.equal(lib.parse('<b><a href=/x>x</a></b>', 'https://example.com/').sanitize(options), '<a href="https://example.com/x" rel="nofollow">x</a>');
  const data = lib.readJsonLd('<script type="application/ld+json">{"@type":"Product","image":"/1.jpg","offers":{"price":"1 990,50"}}</script>', 'https://example.com/p');
  const product = data.find('product');
  assert.equal(product.getUrl('image'), 'https://example.com/1.jpg');
  assert.equal(product.getItem('offers').getDecimal('price'), '1990.50');
  assert.ok(product.value instanceof lib.JsonObject);
  const story = '<html><head><title>Foxes and dogs in the forest</title><meta property="og:site_name" content="News"></head><body>'
    + '<nav><a href="/">Home</a></nav><article><p>The quick brown fox jumps over the lazy dog, again and again, while the reporters watch.</p>'
    + '<p>A second paragraph, long enough to count as one, with <a href="/more">a link</a> in it.</p></article></body></html>';
  const article = lib.readArticle(story, 'https://example.com/news/1');
  assert.ok(article instanceof lib.ReadableArticle);
  assert.equal(article.siteName, 'News');
  assert.ok(article.markdown.includes('[a link](https://example.com/more)'));
  assert.equal(lib.isProbablyReadable(story, 50, 5), true);
}

test('ES module', async () => check(await import('z3l-fasthtmlparser')));
test('CommonJS', () => check(createRequire(import.meta.url)('z3l-fasthtmlparser')));
