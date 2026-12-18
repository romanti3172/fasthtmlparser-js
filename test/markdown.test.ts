// HTML → Markdown: the cases of MarkdownTests and MarkdownHardeningTests in the .NET version (the same inputs and
// the same expected Markdown), the API, and the saved Markdown of the fixture pages. features.test.ts compares the
// whole pages of the conformance data with .NET.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, htmlToMarkdown, by, Tag } from '../src/index.ts';

const fixture = (path: string) => readFileSync(new URL(`../testdata/${path}`, import.meta.url), 'utf8');

// [html, expected Markdown] per test method of MarkdownTests.cs
const cases: Record<string, [string, string][]> = {
  Converts_ParagraphsAndLineBreaks: [
    ["  lots   of\n\n spaces \r\n and\tnewlines  ", "lots of spaces and newlines"],
    ["<p>First</p><p>Second</p>", "First\n\nSecond"],
    ["<P class='a'>Upper</P><p>lower</p>", "Upper\n\nlower"],
    ["<p>a</p><p>&nbsp;</p><p>b</p>", "a\n\nb"],
    ["<div>One</div><div>Two</div><span>inline</span> <span>spans</span>", "One\n\nTwo\n\ninline spans"],
    ["Line one<br>Line two<BR/>Line three<br class='x'>Line four", "Line one  \nLine two  \nLine three  \nLine four"],
    ["a<br><br><br>b", "a\n\nb"],
    ["<p>a<br></p><p><br>b</p><br>c<br>", "a\n\nb\n\nc"],
    ["<div><div><div>deep</div></div></div><p></p><div> </div><section><article><header>H</header><footer>F</footer></article></section>", "deep\n\nH\n\nF"],
    ["<p>Text with <span>span</span><span>s</span> and <font>font</font>, <custom-el>custom</custom-el>.</p>", "Text with spans and font, custom."],
    ["one<hr>two<hr/>", "one\n\n---\n\ntwo\n\n---"],
    ["<h2>Title</h2>Body text", "## Title\n\nBody text"],
  ],
  Declarations_DoNotHideThePage: [
    ["<?xml version=\"1.0\"?><!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Strict//EN\" \"x\"><html><head><title>t</title></head><body><h1>Head</h1><p>a <b>b</b></p></body></html>", "# Head\n\na **b**"],
    ["<?xml version=\"1.0\"?><urlset><url><loc>a</loc></url></urlset>", "a"],
    ["<html><head><![if !IE]><link rel=\"stylesheet\" href=\"a.css\"><![endif]><title>x</title></head><body><p>t</p><?php echo 1; ?><p>u</p></body></html>", "t\n\nu"],
  ],
  Converts_Headings: [
    ["<h1>Title</h1><h2>Sub</h2><h6>Six</h6>text", "# Title\n\n## Sub\n\n###### Six\n\ntext"],
    ["<h1>a<br>b</h1>", "# a b"],
    ["<h2> spaced \n  out </h2>", "## spaced out"],
    ["<h2><b>x</b></h2>", "## **x**"],
    ["<h2>Heading with <a href=\"/a\">link</a> and <code>code</code></h2><h3></h3><h4>C #</h4>", "## Heading with [link](/a) and `code`\n\n#### C \\#"],
    ["<h3>1. Numbered # and - plain</h3>", "### 1. Numbered # and - plain"],
    ["<ul><li><h3>in li</h3></li></ul>", "- ### in li"],
    ["<a href=\"/h\"><h2>linked</h2></a>", "## [linked](/h)"],
    ["<h2><img src=\"i.png\" alt=\"img\"></h2>", "## ![img](i.png)"],
    ["<h2><div>block</div><p>inside</p></h2>after", "## block inside\n\nafter"],
    ["<h7>seven</h7>", "seven"],
  ],
  Converts_Emphasis: [
    ["Hello <b>bold</b>, <strong>strong</strong>, <i>italic</i>, <em>em</em>", "Hello **bold**, **strong**, *italic*, *em*"],
    ["<b>bold <i>both</i></b> <i>a</i><b>b</b> <b>a</b> <b>b</b> <b><b>x</b></b>", "**bold *both*** *a***b** **a** **b** **x**"],
    ["<p><b> bold </b>text<b>a</b><b>b</b> <i></i><b><i>both</i></b></p>", "**bold** text**ab** ***both***"],
    ["foo<b> bar </b>baz <b>  </b>x<b><br></b>y", "foo **bar** baz x  \ny"],
    ["<em>a<p>b</p>c</em>", "*a*\n\n*b*\n\n*c*"],
    ["in<b>tra</b>word", "in**tra**word"],
    ["<q>q</q> <s>s</s> <strike>strike</strike> <del>del</del> <ins>ins</ins> <u>u</u> <mark>mark</mark> <small>small</small> <var>v</var> <cite>c</cite> <abbr title=\"t\">abbr</abbr>", "\"q\" ~~s~~ ~~strike~~ ~~del~~ ins u mark small *v* *c* abbr"],
    ["H<sub>2</sub>O x<sup>2</sup>", "H<sub>2</sub>O x<sup>2</sup>"],
  ],
  Converts_EmphasisNextToPunctuation: [
    ["<b>Note:</b> text and <b>Note:</b>text", "**Note:** text and **Note:**<!---->text"],
    ["foo<b>:</b>bar <b>a</b>b", "foo<!---->**:**<!---->bar **a**b"],
    ["text<b>(bold)</b> and x<b><a href=\"/u\">link</a></b>y", "text<!---->**(bold)** and x<!---->**[link](/u)**<!---->y"],
    ["这是<b>「重点」</b>内容", "这是<!---->**「重点」**<!---->内容"],
    ["<b>foo:</b><i>bar</i> <b><i>x!</i></b>y a<del>(b)</del>c", "**foo:**<!---->*bar* ***x!***<!---->y a<!---->~~(b)~~<!---->c"],
    ["<p>start <b>\"quoted\"</b> end. <b>!</b> <i>(x)</i>.</p><p><b>(at start)</b>z</p>", "start **\"quoted\"** end. **!** *(x)*.\n\n**(at start)**<!---->z"],
    ["x<b><code>c</code></b>y", "x<!---->**`c`**<!---->y"],
  ],
  Converts_Links: [
    ["<a href=\"https://example.com/a?b=1&amp;c=2\" title=\"The title\">link</a>.", "[link](https://example.com/a?b=1&c=2 \"The title\")."],
    ["<a>no href</a> <a href=\"\">empty</a> <a href=\"#\">hash</a> <a href=\"#frag\">frag</a> <a href=\"javascript:void(0)\">js</a> <a href=\"mailto:a@b.c\">mail</a>", "no href empty hash [frag](#frag) js [mail](mailto:a@b.c)"],
    ["<a href=\"/a b/c(d)\">spaces</a> <a href=\"/x)\">paren</a>", "[spaces](/a%20b/c(d)) [paren](/x%29)"],
    ["<a href=\"x\"><img src=\"i.png\" alt=\"a\"></a> <a href=\"outer\">out <a href=\"inner\">in</a></a> <a href=\"x\"></a>", "[![a](i.png)](x) [out in](outer)"],
    ["<a href=\"/t\" title='say \"hi\" \\ there'>t</a>", "[t](/t \"say \\\"hi\\\" \\\\ there\")"],
    ["Hello!<a href=\"/x\">link</a>", "Hello\\![link](/x)"],
    ["<a href=\"/u\">a ] b [ c</a>", "[a \\] b \\[ c](/u)"],
    ["<a href=\"/u\"> spaced </a>text", "[spaced](/u) text"],
    ["<a href=\"/card\"><div><h3>Card title</h3><p>Card text</p></div></a>", "### [Card title](/card)\n\n[Card text](/card)"],
  ],
  Converts_Images: [
    ["<img src=\"/i.png\" alt=\"An [alt] text\" title=\"T\">", "![An \\[alt\\] text](/i.png \"T\")"],
    ["<img src=\"a.png\" alt=\"line\nbreak\"> x <a href=\"/l\"><img src=\"b.png\"></a>", "![line break](a.png) x [![](b.png)](/l)"],
    ["<img data-src=\"lazy.jpg\" src=\"data:image/gif;base64,AAAA\"> <img src=\"data:image/gif;base64,AAAA\"><img alt=\"no src\">", "![](lazy.jpg)"],
    ["<img src=\"spacer.gif\" data-lazy-src=\"real.jpg\" alt=\"x\"> <img data-original=\"o.jpg\">", "![x](real.jpg) ![](o.jpg)"],
    ["<picture><source srcset=\"a.webp\"><img src=\"a.jpg\" alt=\"pic\"></picture>", "![pic](a.jpg)"],
    ["<figure><img src=\"f.png\" alt=\"fig\"><figcaption>Caption</figcaption></figure>", "![fig](f.png)\n\nCaption"],
  ],
  Converts_Lists: [
    ["<ul><li>one</li><li>two<ul><li>nested a</li><li>nested b</li></ul></li><li><p>para one</p><p>para two</p></li></ul><ol start=\"3\"><li>three</li><li>four</li></ol>", "- one\n- two\n  - nested a\n  - nested b\n- para one\n\n  para two\n\n3. three\n4. four"],
    ["<ul><li></li><li>a</li><li><ul><li>only nested</li></ul></li><li><p>p1</p></li><li><p>p2</p></li></ul>", "- a\n- - only nested\n- p1\n- p2"],
    ["<ol><li>1</li><li>2</li><li>3</li><li>4</li><li>5</li><li>6</li><li>7</li><li>8</li><li>9</li><li>ten<ul><li>nested</li></ul></li></ol>", "1. 1\n2. 2\n3. 3\n4. 4\n5. 5\n6. 6\n7. 7\n8. 8\n9. 9\n10. ten\n    - nested"],
    ["<ol start=\"0\"><li>zero</li></ol>", "0. zero"],
    ["<ul><li>item<ul><li>nested</li></ul>text after</li><li>next</li></ul><p>after list</p>", "- item\n  - nested\n\n  text after\n- next\n\nafter list"],
    ["<ol><li><p>Loose one</p><p>More</p></li><li>Two<ol><li>Sub<ul><li>Leaf</li></ul></li></ol></li></ol>", "1. Loose one\n\n   More\n2. Two\n   1. Sub\n      - Leaf"],
    ["<ul><li>a</li></ul><ul><li>b</li></ul><ul><li>c</li></ul>", "- a\n\n* b\n\n- c"],
    ["<ol><li>a</li></ol><ol><li>b</li></ol>", "1. a\n\n1) b"],
    ["<ul><li>a</li></ul><ol><li>b</li></ol><ul><li>c</li></ul><p>x</p><ul><li>d</li></ul>", "- a\n\n1. b\n\n- c\n\nx\n\n- d"],
    ["<ul><li>a<ul><li>n1</li></ul></li><li><ul><li>n2</li></ul></li></ul>", "- a\n  - n1\n- - n2"],
    ["<ul><li><input type=\"checkbox\" checked> done</li><li><input type=checkbox>todo</li><li>plain <input type=\"checkbox\"></li></ul>", "- [x] done\n- [ ] todo\n- plain"],
    ["<li>outside</li><menu><li>menu</li></menu>", "- outside\n\n- menu"],
    ["<ul><li>1. x</li><li># x</li><li>- x</li></ul>", "- 1\\. x\n- \\# x\n- \\- x"],
    ["<ul><li>[ ] not a task</li><li>x [x] y</li></ul><p>[ ] plain</p>", "- \\[ ] not a task\n- x \\[x] y\n\n[ ] plain"],
    ["<dl><dt>Term</dt><dd>Definition</dd><dt>Other</dt><dd>One</dd><dd>Two</dd></dl>", "Term\n: Definition\n\nOther\n: One\n: Two"],
    ["<ul><li><dl><dt>T</dt><dd>D</dd></dl></li></ul><dl><dt>alone</dt></dl>", "- T\n  : D\n\nalone"],
  ],
  Converts_Quotes: [
    ["<blockquote><p>Quote one</p><p>Quote two</p><ul><li>item</li></ul></blockquote>after", "> Quote one\n>\n> Quote two\n>\n> - item\n\nafter"],
    ["<blockquote>one<blockquote>two<blockquote>three</blockquote></blockquote><h2>H</h2></blockquote>", "> one\n>\n> > two\n> >\n> > > three\n>\n> ## H"],
    ["<ul><li>a<blockquote><ul><li>deep</li></ul><p>para</p></blockquote></li></ul>", "- a\n\n  > - deep\n  >\n  > para"],
    ["<blockquote>&gt; x<br>y</blockquote>", "> \\> x  \n> y"],
  ],
  Converts_Code: [
    ["Text <code>a `b` c</code> and <kbd>Ctrl</kbd> <samp>out</samp> <tt>tt</tt>", "Text ``a `b` c`` and `Ctrl` `out` `tt`"],
    ["x<code></code>y <code> </code> <code>a\nb</code> <a href=\"/u\"><code>in link</code></a>", "xy `a b` [`in link`](/u)"],
    ["<code>`tick`</code>", "`` `tick` ``"],
    ["<code>&lt;b&gt; *not* _md_ &amp;amp; <i>tags</i> gone</code>", "`<b> *not* _md_ &amp; tags gone`"],
    ["<pre><code class=\"language-csharp\">var x = 1;\nif (x &lt; 2) { }\n</code></pre>", "```csharp\nvar x = 1;\nif (x < 2) { }\n```"],
    ["<pre>\nfirst\n  second\n\nfourth</pre>", "```\nfirst\n  second\n\nfourth\n```"],
    ["<pre>a<br>b ``` c</pre>", "````\na\nb ``` c\n````"],
    ["<pre class=\"lang-js\">let x;</pre><pre class=\"brush language-&quot;x\">y</pre>", "```js\nlet x;\n```\n\n```\ny\n```"],
    ["<pre><code class=\"hljs language-python\"><span class=\"kw\">def</span> f(): <span>pass</span></code></pre>", "```python\ndef f(): pass\n```"],
    ["<blockquote><pre>line1\n\nline3</pre></blockquote><ul><li><pre>in li</pre></li></ul>", "> ```\n> line1\n>\n> line3\n> ```\n\n- ```\n  in li\n  ```"],
    ["<pre>one\r\ntwo\rthree</pre>", "```\none\ntwo\nthree\n```"],
    ["<pre></pre><pre>  \n </pre>x<xmp><b>raw</b></xmp>", "x\n\n```\n<b>raw</b>\n```"],
  ],
  Converts_Tables: [
    ["<table><thead><tr><th>Name</th><th>Price</th></tr></thead><tbody><tr><td>Tea</td><td>1 | 2</td></tr><tr><td colspan=\"2\">wide</td></tr></tbody></table>", "| Name | Price |\n| --- | --- |\n| Tea | 1 \\| 2 |\n| wide |  |"],
    ["<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>", "| A | B |\n| --- | --- |\n| 1 | 2 |"],
    ["<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>", "|  |  |\n| --- | --- |\n| a | b |\n| c | d |"],
    ["<table><tr><th>UPC</th><td>a897</td></tr><tr><th>Type</th><td>Books</td></tr></table>", "|  |  |\n| --- | --- |\n| UPC | a897 |\n| Type | Books |"],
    ["<table><caption>The <b>caption</b></caption><thead><tr><td>h1</td><td>h2</td><td>h3</td></tr></thead><tr><td><b>bold</b> <a href=\"/l\">link</a></td><td><code>a|b</code><br>line2</td><td><ul><li>x</li><li>y</li></ul></td></tr><tr><td></td><td><p>p1</p><p>p2</p></td></tr><tfoot><tr><td>f</td></tr></tfoot></table>", "The **caption**\n\n| h1 | h2 | h3 |\n| --- | --- | --- |\n| **bold** [link](/l) | `a\\|b`<br>line2 | - x<br>- y |\n|  | p1<br>p2 |  |\n| f |  |  |"],
    ["<table><tr><td rowspan=\"2\">A</td><td>B</td></tr><tr><td>C</td></tr><tr><td>D</td><td>E</td></tr></table>", "|  |  |\n| --- | --- |\n| A | B |\n|  | C |\n| D | E |"],
    ["<table><tr><th rowspan=\"2\">Name</th><th colspan=\"2\">Size</th></tr><tr><th>W</th><th>H</th></tr><tr><td>Box</td><td>1</td><td>2</td></tr></table>", "| Name | Size |  |\n| --- | --- | --- |\n|  | W | H |\n| Box | 1 | 2 |"],
    ["<table><td>x</td><td>y</td><tr><td>1</td><td>2</td><td>3</td></tr></table>", "|  |  |  |\n| --- | --- | --- |\n| x | y |  |\n| 1 | 2 | 3 |"],
    ["<table><tr><td>A<td>B<tr><td>C<td>D</table>after", "|  |  |\n| --- | --- |\n| A | B |\n| C | D |\n\nafter"],
    ["<b><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table></b>text", "| **a** | **b** |\n| --- | --- |\n| **1** | **2** |\n\ntext"],
    ["<ol><li>one<pre>code\n  indented</pre></li><li>two<blockquote>quote</blockquote></li><li><table><tr><th>h1</th><th>h2</th></tr><tr><td>1</td><td>2</td></tr></table></li></ol>", "1. one\n\n   ```\n   code\n     indented\n   ```\n2. two\n\n   > quote\n3. | h1 | h2 |\n   | --- | --- |\n   | 1 | 2 |"],
    ["<table><tr><th>a</th><th>b</th></tr><tr><td><h3>H</h3><blockquote>q</blockquote><pre>c d</pre><hr>x</td><td>text <div>div</div> more</td></tr></table>", "| a | b |\n| --- | --- |\n| H<br>q<br>`c d`<br>x | text<br>div<br>more |"],
  ],
  Converts_LayoutTables: [
    ["<table><tr><td>only</td></tr><tr><td>column</td></tr></table>", "only\n\ncolumn"],
    ["<table><tr><td><p>left block</p></td><td><div>right block</div></td></tr></table>", "left block\n\nright block"],
    ["<table role=\"presentation\"><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>", "a\n\nb\n\nc\n\nd"],
    ["<table><tr><td><table><tr><td>inner 1</td><td>inner 2</td></tr><tr><td>x</td><td>y</td></tr></table></td><td><h2>Side</h2><p>layout</p></td></tr></table>", "|  |  |\n| --- | --- |\n| inner 1 | inner 2 |\n| x | y |\n\n## Side\n\nlayout"],
    ["<td>cell outside</td><tr><td>row outside</td></tr>", "cell outside\n\nrow outside"],
    ["<table></table><table><tr></tr></table>x", "x"],
  ],
  Converts_Escapes: [
    ["<p>snake_case and _private and 2 * 3 and *star* and [1] and [x](y) and a < b and AT&amp;T &amp;copy; `code` ~approx ~~strike~~</p>", "snake_case and \\_private and 2 * 3 and \\*star\\* and [1] and [x\\](y) and a < b and AT&T \\&copy; \\`code\\` ~approx \\~\\~strike\\~\\~"],
    ["<p>C:\\path\\to and a\\*b and foo_ and _foo_bar_ and __init__ and * and **bold** and a*b*c</p>", "C:\\path\\to and a\\\\\\*b and foo\\_ and \\_foo_bar\\_ and \\_\\_init\\_\\_ and * and \\*\\*bold\\*\\* and a\\*b\\*c"],
    ["<p>[link]: http://x</p>", "[link\\]: http://x"],
    ["<p>![img](x) and &lt;div&gt; and &amp;amp; and 1) one</p>", "![img\\](x) and \\<div> and \\&amp; and 1) one"],
    ["<p>&lt;b&gt; &#42;star&#42; a&nbsp;b &#95;x&#95; &lt;3 &lt;/p&gt;</p>", "\\<b> \\*star\\* a b \\_x\\_ <3 \\</p>"],
    ["<p>http://example.com/a_b_c?x=1&y=2</p>", "http://example.com/a_b_c?x=1&y=2"],
    ["<p># not heading</p><p>- not list</p><p>1. not ordered</p><p>> not quote</p><p>+ plus</p><p>---</p><p>2024. Year</p>", "\\# not heading\n\n\\- not list\n\n1\\. not ordered\n\n\\> not quote\n\n\\+ plus\n\n\\---\n\n2024\\. Year"],
    ["<p>-5</p><p>- 5</p><p>+1</p><p>#hashtag</p><p>####### seven</p><p>12) x</p><p>1234567890. ten digits</p>", "-5\n\n\\- 5\n\n+1\n\n#hashtag\n\n####### seven\n\n12\\) x\n\n1234567890. ten digits"],
    ["<p>===</p><p>a | b</p><p>---|---</p><p>~~~</p><p>a ~ b</p>", "\\===\n\na | b\n\n\\---|---\n\n\\~\\~\\~\n\na ~ b"],
    ["a<br>- b<br>===<br>1. c<br>| - | - |", "a  \n\\- b  \n\\===  \n1\\. c  \n\\| - | - |"],
  ],
  Converts_OnlyWhatABrowserShows: [
    ["<html><head><title>T</title><meta charset=\"utf-8\"><style>p{}</style></head><body><select><option>opt</option></select><textarea>ta</textarea><svg><text>svg</text></svg><button>Button</button> <label>Label</label><template><p>t</p></template><noscript>ns</noscript><iframe>if</iframe>end</body></html>", "Button Labelend"],
    ["<div>One</div><script>var a = \"<p>no</p>\";</script><style>p > b {}</style><!-- <b>c</b> -->Two", "One\n\nTwo"],
    ["text <!-- c --> more</span> stray <span>unclosed", "text more stray unclosed"],
    ["<!DOCTYPE html><p>after doctype</p>", "after doctype"],
    ["<script>var first = 1;</script><style>p{}</style><title>T</title>the first tag of a page is not asked for", "the first tag of a page is not asked for"],
  ],
};

for (const [name, rows] of Object.entries(cases)) {
  test(`markdown: ${name}`, () => {
    for (const [html, expected] of rows) {
      assert.equal(htmlToMarkdown(html), expected, html);
      if (name === 'Declarations_DoNotHideThePage') assert.equal(parse(html).markdown(), expected, html);
    }
  });
}

// ----- the API -----

test('markdown of a tag is the tag with its content', () => {
  const doc = parse(`<div id="d"><h2>Title</h2><p>Some <a href="/x">link</a> and <img src="i.png" alt="pic"></p>
<ul><li>a</li><li>b</li></ul>
<table><tr><th>k</th><th>v</th></tr><tr><td>1</td><td>2</td></tr></table><br></div>`);

  assert.equal(doc.find(by(Tag.H2))!.markdown(), '## Title');
  assert.equal(doc.find(by(Tag.A))!.markdown(), '[link](/x)');
  assert.equal(doc.find(by(Tag.Img))!.markdown(), '![pic](i.png)');
  assert.equal(doc.find(by(Tag.P))!.markdown(), 'Some [link](/x) and ![pic](i.png)');
  assert.equal(doc.find(by(Tag.Ul))!.markdown(), '- a\n- b');
  assert.equal(doc.findAll(by(Tag.Li)).at(-1)!.markdown(), '- b');
  assert.equal(doc.find(by(Tag.Table))!.markdown(), '| k | v |\n| --- | --- |\n| 1 | 2 |');
  assert.equal(doc.findAll(by(Tag.Td)).at(-1)!.markdown(), '2');
  assert.equal(doc.find(by(Tag.Br))!.markdown(), '');

  // the document is the sum of its parts
  assert.equal(doc.markdown(), doc.find(by(Tag.Div))!.markdown());
  assert.ok(doc.markdown().startsWith('## Title\n\nSome [link](/x)'));
});

test('markdown of nothing', () => {
  assert.equal(htmlToMarkdown(''), '');
  assert.equal(htmlToMarkdown('<br/>'), '');
  assert.equal(htmlToMarkdown(' \n '), '');
  assert.equal(htmlToMarkdown('<!-- only a comment -->'), '');
  assert.equal(parse('').markdown(), '');
  assert.equal(parse('<p><!-- c --></p>').find(by(Tag.Comment))!.markdown(), '');
});

test('markdown: links and images are absolute when the page has a URL', () => {
  const html = "<a href='/a?x=1&amp;y=2'>root</a> <a href='b.html'>relative</a> <img src='i.png'> <a href='https://other.example/x'>other</a> <a href='#top'>top</a> <a href='#'>none</a>";

  const doc = parse(html, 'https://example.com/dir/page.html');
  assert.equal(doc.markdown(),
    '[root](https://example.com/a?x=1&y=2) [relative](https://example.com/dir/b.html) ![](https://example.com/dir/i.png) '
    + '[other](https://other.example/x) [top](https://example.com/dir/page.html#top) none');

  // the same addresses as href() / src()
  const markdown = doc.markdown();
  for (const link of doc.findAll(by(Tag.A)).slice(0, 4)) assert.ok(markdown.includes(`](${link.href()})`), link.href());
  assert.ok(markdown.includes(`![](${doc.find(by(Tag.Img))!.src()})`));

  // without a page URL the addresses stay as written
  assert.equal(htmlToMarkdown(html), '[root](/a?x=1&y=2) [relative](b.html) ![](i.png) [other](https://other.example/x) [top](#top) none');
});

// A link that is a plain path is made absolute by putting it after the address of the site or of the folder,
// any other with the URL resolver, as href() does: both ways give the same address for every link and page URL.
test('markdown: links are the addresses of href()', () => {
  const pages = [
    'https://example.com', 'https://example.com/', 'https://example.com/dir/page.html', 'https://example.com/dir/',
    'https://example.com/a/b/c?q=1#frag', 'http://EXAMPLE.com:8080/Dir/Page', 'https://example.com/caf%C3%A9/my%20page.html',
    'https://example.com/dir/(x)/page', 'https://user@example.com/a/', 'file:///C:/dir/page.html', 'about:blank', 'not a url', '',
  ];
  const links = [
    'b.html', '/a/b', 'a/b/c.html?x=1&y=2#top', '/', '/a/', 'a', 'a.b.c/d-e_f~g', '/search?q=a+b,c;d', 'x#f', '/a?b#c',
    'page-2.html', 'catalogue/category/books_1/index.html', 'media/cache/2c/da/2cdad67c44b002e7ead0cc35693c0e8b.jpg',
    // not plain paths: these go through the URL resolver
    '../up.html', './here.html', 'a/../b', 'a/./b', '/a/.hidden', 'a//b', '//other.example/x', '?q=1', '#top', 'a.', 'a./b', 'a?', 'a#',
    'a%20b', 'a b', 'a:b', 'mailto:x@y.z', 'tel:+1-234', 'HTTPS://Other.example/X', 'ftp://f.example/a', '/a\\b', 'é', 'a(b)c', 'a.?b', 'a.#b',
    '/a/b/', 'A/B', '0', '~user/x', 'a=b', 'a&b', '-a', '_a', '.a', '..a',
  ];

  for (const page of pages) {
    let html = '';
    for (const link of links) html += `<a href="${link}">x</a> <img src="${link}">\n`;

    const doc = parse(html, page);
    const lines = doc.markdown().split(/[ \n]/);
    const anchors = doc.findAll(by(Tag.A));
    const images = doc.findAll(by(Tag.Img));
    assert.equal(lines.length, 2 * links.length, page);

    for (let i = 0; i < links.length; i++) {
      // an address is written with "%20" for a space and without unpaired parentheses; none of these links has them resolved
      const href = anchors[i]!.href().replaceAll(' ', '%20').replaceAll('\\', '%5C');
      const src = images[i]!.src().replaceAll(' ', '%20').replaceAll('\\', '%5C');
      assert.equal(lines[2 * i], `[x](${href})`, `${links[i]} on ${page}`);
      assert.equal(lines[2 * i + 1], `![](${src})`, `${links[i]} on ${page}`);
    }
  }
});

test('markdown options', () => {
  const doc = parse('<p>See <a href="/a" title="t">the <b>link</b></a> and <img src="i.png" alt="pic">.</p><a href="/c"><img src="c.png"></a>');

  assert.equal(doc.markdown(), 'See [the **link**](/a "t") and ![pic](i.png).\n\n[![](c.png)](/c)');
  assert.equal(doc.markdown({ links: false }), 'See the **link** and ![pic](i.png).\n\n![](c.png)');
  assert.equal(doc.markdown({ images: false }), 'See [the **link**](/a "t") and .');
  assert.equal(doc.markdown({ links: false, images: false }), 'See the **link** and .');
  assert.equal(doc.find(by(Tag.P))!.markdown({ links: false, images: false }), 'See the **link** and .');
});

test('markdown of the head is empty, but a title asked for gives its text', () => {
  const doc = parse('<html><head><title>The &amp; title</title><script>var x;</script></head><body><p>body</p></body></html>');

  assert.equal(doc.markdown(), 'body');
  assert.equal(doc.find(by(Tag.Head))!.markdown(), '');
  assert.equal(doc.find(by(Tag.Title))!.markdown(), 'The & title');
});

test('markdown keeps chars beyond the BMP and lone surrogates as they are', () => {
  assert.equal(htmlToMarkdown('<p>\uFEFFa 😀 <b>b</b>\uD800</p>'), '\uFEFFa 😀 **b**\uD800');
  assert.equal(htmlToMarkdown('<p>' + 'x'.repeat(100) + '\uDC00</p>'), 'x'.repeat(100) + '\uDC00');
});

// The saved Markdown of the fixture pages, made by the .NET version (MarkdownCrossCheckTests).
const fixtures: [string, string][] = [
  ['quotes/page1.html', 'https://quotes.toscrape.com/'],
  ['quotes/page2.html', 'https://quotes.toscrape.com/page/2/'],
  ['quotes/author-einstein.html', 'https://quotes.toscrape.com/author/Albert-Einstein/'],
  ['quotes/tag-love.html', 'https://quotes.toscrape.com/tag/love/'],
  ['quotes/tableful.html', 'https://quotes.toscrape.com/tableful/'],
  ['quotes/login.html', 'https://quotes.toscrape.com/login'],
  ['books/index.html', 'https://books.toscrape.com/'],
  ['books/category-mystery.html', 'https://books.toscrape.com/catalogue/category/books/mystery_3/index.html'],
  ['books/product-light-in-the-attic.html', 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html'],
  ['webscraper/allinone.html', 'https://webscraper.io/test-sites/e-commerce/allinone'],
  ['webscraper/laptops.html', 'https://webscraper.io/test-sites/e-commerce/static/computers/laptops'],
  ['webscraper/product-31.html', 'https://webscraper.io/test-sites/e-commerce/static/product/31'],
  ['webscraper/tables.html', 'https://webscraper.io/test-sites/tables'],
  ['webscraper/pagination.html', 'https://webscraper.io/test-sites/pagination'],
];

test('markdown of the fixture pages is the saved Markdown of .NET', () => {
  for (const [path, url] of fixtures) {
    const saved = fixture(path.replace(/\.html$/, '.md')).replaceAll('\r\n', '\n');
    assert.equal(parse(fixture(path), url).markdown() + '\n', saved, path);
  }
});

// ----- hardening: linear time, a result in proportion to the page, nothing throws -----

const many = 100_000;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Markup on which a naive conversion takes quadratic time, recursion as deep as the page, or megabytes of padding. */
const hostile: Record<string, () => string> = {
  'deep quotes': () => '<blockquote>'.repeat(many) + 'x' + '</blockquote>'.repeat(many),
  'deep lists': () => '<ul><li>'.repeat(many) + 'x',
  'deep lists with text': () => '<ol start=999999999><li>a'.repeat(many),
  'deep definitions': () => '<dl><dd>a'.repeat(many),
  'deep bold': () => '<b>'.repeat(many) + 'x' + '</b>'.repeat(many),
  'deep divs': () => '<div>'.repeat(many) + 'x' + '</div>'.repeat(many),
  'headings in headings': () => '<h1>'.repeat(many) + 'x',
  'pairs over many blocks': () => '<b><i><del><q><sub><sup><a href=x>' + '<p>a</p>'.repeat(many),
  'unclosed links': () => '<a href=x>y'.repeat(many),
  'line breaks': () => '<br>'.repeat(many) + 'x' + '<p><br>a<br></p>'.repeat(many),
  'stray end tags': () => '</div></p></b>'.repeat(many),
  'special chars': () => '&amp;*_[]`<~|\\#-+>1.'.repeat(many),
  'special chars at block starts': () => '<p># - + > 1. ===</p><li>---</li>'.repeat(many),
  'code spans': () => '<code>`</code><code>a|b</code>'.repeat(many),
  'long runs of backticks': () => '<code>' + '`'.repeat(many) + '</code><pre>' + '`'.repeat(many) + '\n' + '`\n'.repeat(many) + '</pre>',
  'pre in pre': () => '<pre>'.repeat(many) + 'x',
  'a table per cell': () => '<table><tr><td>'.repeat(many / 4) + 'x',
  'many rows': () => '<table>' + '<tr><td>a<td>b'.repeat(many) + '</table>',
  'wide cells': () => '<table><tr><td colspan=1000>a<td>b</table>'.repeat(many / 10),
  'wide and tall cells': () => '<table><tr>' + '<td rowspan=65534 colspan=1000>a'.repeat(50) + '<tr><td>c'.repeat(many) + '</table>',
  'a tall cell in every row': () => '<table>' + '<tr><td rowspan=65534>a<td>b'.repeat(many / 10) + '</table>',
  'rows of growing width': () => '<table>' + range(400).map((n) => '<tr>' + '<td>a'.repeat(n + 1)).join('') + '</table>',
  'lists in cells': () => '<table><tr><td>a<td>' + '<ul><li>x'.repeat(many / 10) + '</table>',
  'captions': () => '<table>' + '<caption>c</caption>'.repeat(many) + '<tr><td>a<td>b</table>',
  'images': () => '<img src=\'a b(c\' alt=\'[x]\' title=\'"t"\'>'.repeat(many),
  'long attribute values': () => '<a href="' + 'a('.repeat(many) + '" title="' + '"\\'.repeat(many) + '">x</a>',
};

test('markdown of hostile markup takes linear time', () => {
  for (const [name, make] of Object.entries(hostile)) {
    const html = make();
    const doc = parse(html);

    // milliseconds when linear; both conversions are timed (a quadratic table scan once took seconds in .NET)
    const started = performance.now();
    const markdown = doc.markdown();
    const again = doc.markdown();
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 5000, `${name}: converted twice in ${elapsed.toFixed(0)} ms`);

    // What a page can grow by most is the prefix of nested quotes and lists, at most 64 chars before every line,
    // also before the blank line between two paragraphs: some 130 chars for "<p>x".
    assert.ok(markdown.length <= 40 * html.length + 4096, `${name}: ${html.length} chars of HTML gave ${markdown.length} of Markdown`);
    assert.equal(again, markdown, name);
  }
});

test('markdown: deep nesting is indented up to a limit', () => {
  // 40 lists in each other: the first 32 are indented by two chars each, the rest stay at that depth
  const lines = htmlToMarkdown('<ul><li>level'.repeat(40)).split('\n');
  assert.equal(lines.length, 40);
  assert.equal(lines[0], '- level');
  assert.equal(lines[31], ' '.repeat(62) + '- level');
  assert.equal(lines[32], ' '.repeat(64) + 'level');
  assert.equal(lines[39], ' '.repeat(64) + 'level');

  // lists numbered from 999,999,999: eleven chars each, so five of them fit
  const wide = htmlToMarkdown('<ol start=999999999><li>n'.repeat(8) + '<br>line'.repeat(3));
  assert.ok(wide.split('\n').every((line) => line.length <= 64 + 16), wide);
  assert.ok(wide.includes(' '.repeat(44) + '999999999. n'), wide);
});

test('markdown of hostile markup keeps its text', () => {
  // what is too deep to be indented or too wide to be a table is still there
  assert.ok(htmlToMarkdown('<blockquote><ul><li>'.repeat(5000) + 'the text').includes('the text'));
  assert.ok(htmlToMarkdown('<table><tr><td colspan=1000>a<td>b</table>'.repeat(5000) + 'the text').includes('the text'));

  const wide = htmlToMarkdown('<table><tr>' + '<td rowspan=65534 colspan=1000>a'.repeat(50) + '<tr><td>cell'.repeat(1000) + '</table>');
  assert.equal(wide.split('cell').length - 1, 1000);
});

/** A small seeded random generator (mulberry32): the same markup on every run. */
function random(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

test('markdown of a page cut anywhere', () => {
  // a page that was not loaded to its end, cut inside a tag, an attribute, an entity, a table
  for (const [path] of fixtures) {
    const html = fixture(path);
    const next = random(html.length);
    for (let n = 0; n < 60; n++) {
      const cut = html.slice(0, next(html.length));
      const markdown = htmlToMarkdown(cut);
      assert.ok(!markdown.startsWith('\n') && !markdown.endsWith('\n') && !markdown.endsWith(' '), `${path} cut at ${cut.length}`);
    }
  }
});

const pieces = [
  '<div>', '</div>', '<p>', '</p>', '<h1>', '</h1>', '<h3>', '</h3>', '<blockquote>', '</blockquote>',
  '<ul>', '</ul>', '<ol>', '</ol>', '<li>', '</li>', '<dl>', '<dt>', '<dd>', '</dl>', '<pre>', '</pre>', '<hr>', '<br>',
  '<b>', '</b>', '<i>', '</i>', '<del>', '</del>', '<a href="/u">', "<a href='x y(z'>", '</a>', '<code>', '</code>',
  '<span>', '</span>', '<q>', '</q>', '<sub>', '</sub>', '<img src="i.png" alt="a]b">', '<input type=checkbox>',
  '<table>', '</table>', '<tr>', '</tr>', '<td>', '</td>', '<th>', '<td colspan=3 rowspan=2>', '<caption>', '<thead>', '</thead>',
  '<script>', '</script>', '<!-- c -->', '<svg>', '</svg>', '<x-y>', '</x-y>', '<', '>', '</', '<a href=',
  'text', ' ', '\n', 'word ', '1. ', '- ', '# ', '> ', '*', '_', '`', '[x]', '(y)', '|', '~~', '\\', '&amp;', '&lt;b&gt;', '&#42;', '&nbsp;', '---', 'é', '日本', '😀',
];

test('markdown of random markup', () => {
  const next = random(20261120);
  for (let n = 0; n < 4000; n++) {
    let source = '';
    const length = 1 + next(79);
    for (let i = 0; i < length; i++) source += pieces[next(pieces.length)];

    const doc = parse(source);
    const markdown = doc.markdown();

    // no line break at the ends, no line that ends with a space other than the two of a line break
    assert.ok(!markdown.startsWith('\n') && !markdown.endsWith('\n') && !markdown.endsWith(' '), source);
    const inCode = markdown.includes('```'); // the lines of a code block are as they are written in the page
    for (const line of markdown.split('\n')) {
      if (inCode) break;
      assert.ok(!line.endsWith(' ') || line.endsWith('  '), `a line ends with a space: [${line}]\n${source}`);
      assert.ok(!line.endsWith('   '), `a line ends with three spaces: [${line}]\n${source}`);
    }

    // every tag gives the same Markdown again (nothing is left over from one conversion to the next)
    for (const tag of doc.nodes.slice(0, 5)) assert.equal(tag.markdown(), tag.markdown(), source);
  }
});
