// attributes() and forms: the cases of CoreApiTests (Attributes) and FormTests in the .NET version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, by, any, Tag, HtmlForm, TagAttribute } from '../src/index.ts';

const fixture = (path: string) => readFileSync(new URL(`../testdata/${path}`, import.meta.url), 'utf8');

const show = (fields: [string, string][]) => fields.map(([name, value]) => `${name}=${value}`).join(' ');

const fieldsOf = (html: string) => parse(html).find(by(Tag.Form))!.form()!.fields();

test('attributes: lower-case names, decoded values, the first of duplicates', () => {
  const doc = parse(`<A HREF="/x?a=1&amp;b=2" Data-Id=5 title='It&#39;s' disabled ID=1 id=2 empty="">x</A>`);
  const attributes = doc.find(by(Tag.A))!.attributes();

  assert.deepEqual(attributes.map((a) => a.name), ['href', 'data-id', 'title', 'disabled', 'id', 'empty']);
  assert.deepEqual(attributes.map((a) => a.value), ['/x?a=1&b=2', '5', "It's", '', '1', '']);
  assert.equal(attributes[0].body(), '/x?a=1&amp;b=2');
  assert.equal(attributes[3].hasValue, false);
  assert.equal(attributes[3].body(), '');
  assert.equal(attributes[5].hasValue, true);
  assert.ok(attributes[0] instanceof TagAttribute);

  const [name, value] = attributes[1];
  assert.equal(`${name}=${value}`, 'data-id=5');
  assert.equal(String(attributes[2]), `title="It's"`);
  assert.equal(String(attributes[3]), 'disabled');
  assert.deepEqual(Object.fromEntries(attributes.map((a) => [a.name, a.value])).href, '/x?a=1&b=2');
});

test('attributes: empty for a doctype, a comment and a tag without attributes', () => {
  const doc = parse('<!DOCTYPE html><!-- <b id=1> --><p>x</p>');
  assert.equal(doc.find(by(Tag.Doctype))!.attributes().length, 0);
  assert.equal(doc.find(by(Tag.Comment))!.attributes().length, 0);
  assert.equal(doc.find(by(Tag.P))!.attributes().length, 0);
});

test('form: action, method, enctype', () => {
  const doc = parse(`<form id="f" action="/login?next=%2F&amp;x=1" method="POST"><input name="a" value="1"></form>
<form><input name="b"></form>`, 'https://example.com/account/page');

  const forms = doc.forms();
  assert.equal(forms.length, 2);
  assert.ok(forms[0] instanceof HtmlForm);

  assert.equal(forms[0].action, 'https://example.com/login?next=%2F&x=1');
  assert.equal(forms[0].method, 'post');
  assert.equal(forms[0].enctype, 'application/x-www-form-urlencoded');
  assert.equal(String(forms[0]), 'POST https://example.com/login?next=%2F&x=1');

  assert.equal(forms[1].action, 'https://example.com/account/page');
  assert.equal(forms[1].method, 'get');

  // a control gives its form
  assert.equal(doc.find(by(Tag.Input))!.form()!.node, forms[0].node);
  assert.equal(parse('<body><p>x</p></body>').find(by(Tag.P))!.form(), null);
  // forms inside a tag
  assert.equal(parse('<div><form></form><form></form></div><form></form>').find(by(Tag.Div))!.forms().length, 2);

  const enctypes = parse('<form enctype=" Multipart/Form-Data "></form><form enctype="text/plain" method="dialog"></form><form enctype="x"></form>').forms();
  assert.deepEqual(enctypes.map((f) => f.enctype), ['multipart/form-data', 'text/plain', 'application/x-www-form-urlencoded']);
  assert.equal(enctypes[1].method, 'dialog');
});

test('fields: an ASP.NET postback, with and without the submitter', () => {
  const doc = parse(`<form method="post" action="./Default.aspx" id="form1">
  <input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="/wEPDwUK&#43;LTk=" />
  <input type="hidden" name="__EVENTVALIDATION" value="abc" />
  <input type="text" name="txtSearch" value="phone" />
  <input type="submit" name="btnSearch" value="Search" />
  <input type="submit" name="btnClear" value="Clear" />
</form>`, 'https://example.com/app/Default.aspx');

  const form = doc.find(by(Tag.Form))!.form()!;
  assert.equal(form.action, 'https://example.com/app/Default.aspx');
  assert.equal(show(form.fields()), '__VIEWSTATE=/wEPDwUK+LTk= __EVENTVALIDATION=abc txtSearch=phone');

  const button = doc.find(by(Tag.Input).attr('name', 'btnSearch'))!;
  assert.equal(show(form.fields(button)), '__VIEWSTATE=/wEPDwUK+LTk= __EVENTVALIDATION=abc txtSearch=phone btnSearch=Search');

  // ready for URLSearchParams and FormData
  assert.equal(new URLSearchParams(form.fields(button)).toString(),
    '__VIEWSTATE=%2FwEPDwUK%2BLTk%3D&__EVENTVALIDATION=abc&txtSearch=phone&btnSearch=Search');
  const data = new FormData();
  for (const [name, value] of form.fields()) data.append(name, value);
  assert.equal(data.get('txtSearch'), 'phone');
});

test('fields: the rules', () => {
  const doc = parse(`<form id="f">
  <input name="noValue"><input value="no name"><input name="off" disabled value="x">
  <input type="checkbox" name="c1" checked><input type="checkbox" name="c2" value="yes" checked>
  <input type="checkbox" name="c3" value="no">
  <input type="radio" name="r" value="1" checked><input type="radio" name="r" value="2" checked>
  <select name="s1"><option disabled>a<option value="b">B</select>
  <select name="s2"><option>a<option selected>  b  c  <option selected>d</select>
  <select name="s3" multiple><option selected>a<option>b<option selected value="c">C</select>
  <select name="s4" size="3"><option>a</select>
  <select name="s5"><optgroup disabled><option selected>a</optgroup></select>
  <textarea name="t">
line1
line2 &amp; more</textarea>
  <fieldset disabled><legend><input name="inLegend" value="1"></legend><input name="inFieldset" value="2"></fieldset>
  <input type="file" name="file"><input type="reset" name="reset"><button name="b">B</button>
</form>
<input name="outside" value="o" form="f"><input name="other" value="x" form="missing">`);

  assert.equal(show(doc.find(by(Tag.Form))!.form()!.fields()),
    'noValue= c1=on c2=yes r=2 s1=b s2=d s3=a s3=c t=line1\r\nline2 & more inLegend=1 outside=o');
  // a control with form="missing" has no form
  assert.equal(doc.find(by(Tag.Input).attr('name', 'other'))!.form(), null);
});

test('fields: as the standard says, where AngleSharp differs', () => {
  // value sanitization: text fields drop line breaks; email and url also trim whitespace
  assert.equal(show(fieldsOf(
    '<form><input type="email" name="e" value="  a@b.c  "><input type="url" name="u" value=" http://x/ "><input name="t" value="a&#10;b"></form>')),
  'e=a@b.c u=http://x/ t=ab');

  // line breaks are sent as CR LF in every value, not only in a textarea
  assert.equal(show(fieldsOf('<form><input type="hidden" name="h" value="l1&#10;l2"></form>')), 'h=l1\r\nl2');

  // a control outside the form with form="id" belongs to it
  assert.equal(show(fieldsOf(
    '<form id="f"><input name="in" value="1"></form><input name="out" value="2" form="f"><textarea name="ta" form="f">x</textarea>')),
  'in=1 out=2 ta=x');

  // an empty name is left out; so is an <input type=button>, which is never a submitter
  assert.equal(show(fieldsOf(
    '<form><input name="" value="nameless"><input type="button" name="x" value="X"><input name="n" value="5"></form>')),
  'n=5');
});

// The snippets the .NET version cross-checks with AngleSharp's form submission (the same results there).
test('fields: the AngleSharp snippets, with and without a submitter', () => {
  const cases: [string, string, string[]][] = [
    ['<input name="a" value="1"><input type="hidden" name="h" value="x&amp;y"><input name="sp" value="a b+c">',
      'a=1 h=x&y sp=a b+c', []],
    ['<input type="checkbox" name="c" checked><input type="checkbox" name="c" value="2" checked><input type="checkbox" name="d">',
      'c=on c=2', []],
    ['<input type="radio" name="r" value="1" checked><input type="radio" name="r" value="2"><input type="radio" name="q" value="x" checked><input type="radio" name="q" value="y" checked>',
      'r=1 q=y', []],
    ['<select name="s"><option>one<option>two</select><select name="t"><option value="1">x<option value="2" selected>y</select>',
      's=one t=2', []],
    ['<select name="m" multiple><option selected>a<option>b<option selected>c</select><select name="e"></select>', 'm=a m=c', []],
    ['<select name="d"><option disabled>a<option>b</select><select name="g"><optgroup label="x" disabled><option>a</optgroup><option>b</select>',
      'd=b g=b', []],
    ['<select name="z" size="4"><option>a<option>b</select><select name="w"><option selected disabled>a<option>b</select>', '', []],
    ['<textarea name="t">  first&lt;b&gt;</textarea><textarea name="u">\nx\r\ny</textarea>', 't=  first<b> u=x\r\ny', []],
    ['<fieldset disabled><input name="a" value="1"><legend><input name="b" value="2"></legend></fieldset><fieldset><input name="c" disabled value="3"><input name="d" value="4"></fieldset>',
      'b=2 d=4', []],
    ['<fieldset disabled><legend>t</legend><legend><input name="second" value="1"></legend></fieldset>', '', []],
    ['<input name="a" value="1" form="nowhere"><input name="b" value="2">', 'b=2', []],
    ['<input type="submit" name="s" value="Go"><input type="image" name="i"><input type="file" name="f"><button name="b" value="v">B</button><input type="reset" name="r" value="R">',
      '', ['s=Go', 'i.x=0 i.y=0', 'b=v']],
    ['<input type="weird" name="w" value="v"><input name="ünï" value="значение"><input type="number" name="n" value="5">',
      'w=v ünï=значение n=5', []],
  ];
  for (const [snippet, fields, bySubmitter] of cases) {
    const html = `<!DOCTYPE html><html><body><form method="post">${snippet}</form></body></html>`;
    const doc = parse(html, 'https://example.com/');
    const form = doc.find(by(Tag.Form))!.form()!;
    assert.equal(show(form.fields()), fields, html);

    const buttons = doc.findAll(any()).filter((n) =>
      n.tag === Tag.Button || (n.tag === Tag.Input && ['submit', 'image'].includes(n.attr('type'))));
    assert.deepEqual(buttons.map((b) => show(b.form()!.fields(b)).slice(fields.length).trim()), bySubmitter, html);
  }
});

test('fields: the login page', () => {
  const doc = parse(fixture('quotes/login.html'), 'https://quotes.toscrape.com/login');
  const form = doc.find(by(Tag.Form))!.form()!;
  const fields = form.fields();
  assert.ok(fields.some(([name, value]) => name === 'csrf_token' && value.length > 10));
  assert.deepEqual(fields.map(([name]) => name), ['csrf_token', 'username', 'password']);
  assert.equal(form.action, 'https://quotes.toscrape.com/login');
  assert.equal(form.method, 'post');
  assert.deepEqual(form.controls().map((c) => c.name), ['input', 'input', 'input', 'input']);
});
