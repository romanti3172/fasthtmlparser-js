// Attributes as a browser reads them, and forms: what a browser sends when a form is submitted.

import { equalFold, trimSpace } from './chars.ts';
import { AttrScanner, attrRaw, attrValue, hasAttribute } from './attr.ts';
import { decode } from './decode.ts';
import { isElement } from './css.ts';
import { correctLink } from './links.ts';
import { Tag } from './names.ts';
import type { HtmlNode } from './document.ts';

/** Lower case char by char, as .NET `ToLowerInvariant`: a char whose lower case is not one char stays as it is. */
export function lowerInvariant(s: string): string {
  let out = '';
  let changed = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    let l = c;
    const code = c.charCodeAt(0);
    if (code >= 65 && code <= 90) l = String.fromCharCode(code + 32);
    else if (code >= 0x80) {
      const lower = c.toLowerCase();
      if (lower.length === 1) l = lower;
    }
    if (l !== c) changed = true;
    out += l;
  }
  return changed ? out : s;
}

/**
 * An attribute of a tag, as `HtmlNode.attributes()` returns it: the name in lower case and the value decoded, as a
 * browser reads them. Destructures as `[name, value]`.
 */
export class TagAttribute {
  /** The name in lower case (`DATA-ID` → `data-id`). */
  readonly name: string;
  /**
   * The value with character references decoded (`title="It&#39;s"` → `It's`), as `attr()` returns it;
   * "" for an attribute without a value (`<input disabled>`).
   */
  readonly value: string;
  readonly #source: string;
  readonly #valueStart: number;
  readonly #valueLength: number;

  /** @internal */
  constructor(name: string, value: string, source: string, valueStart: number, valueLength: number) {
    this.name = name;
    this.value = value;
    this.#source = source;
    this.#valueStart = valueStart;
    this.#valueLength = valueLength;
  }

  /** The value exactly as written in the source, as `attrRaw()` returns it. */
  body(): string {
    return this.#valueStart < 0 ? '' : this.#source.slice(this.#valueStart, this.#valueStart + this.#valueLength);
  }

  /** Whether the attribute has a value: false for `<input disabled>`, true for `disabled=""`. */
  get hasValue(): boolean {
    return this.#valueStart >= 0;
  }

  /** `const [name, value] = attribute` */
  *[Symbol.iterator](): IterableIterator<string> {
    yield this.name;
    yield this.value;
  }

  /** `name="value"`, or the name alone for an attribute without a value. */
  toString(): string {
    return this.hasValue ? `${this.name}="${this.value}"` : this.name;
  }
}

/** @internal All attributes of the tag in source order, as a browser reads them (see `HtmlNode.attributes()`). */
export function attributes(n: HtmlNode): TagAttribute[] {
  const list: TagAttribute[] = [];
  if (!isElement(n)) return list;
  const source = n.document.source;
  const s = new AttrScanner(n);
  next: while (s.next()) {
    const name = s.name;
    for (const a of list) if (equalFold(name, a.name)) continue next;
    list.push(new TagAttribute(lowerInvariant(name), decode(s.rawValue, true), source, s.valueStart, s.valueLength));
  }
  return list;
}

const isControl = (n: HtmlNode) =>
  n.key === Tag.Input || n.key === Tag.Select || n.key === Tag.Textarea || n.key === Tag.Button;

/** @internal The form owner of a tag, as a browser finds it: the form attribute first, then the nearest enclosing form. */
export function formOwner(n: HtmlNode): HtmlNode | null {
  if (isControl(n) && hasAttribute(n, 'form')) {
    const id = attrValue(n, 'form');
    if (id === '') return null;
    const target = n.document.findById(id);
    return target !== null && target.key === Tag.Form ? target : null;
  }
  for (let p = n.parent(); p !== null; p = p.parent()) if (p.key === Tag.Form) return p;
  return null;
}

/**
 * A `<form>` and what a browser would send when it is submitted: `action`, `method`, `enctype` and the `fields()`.
 * Get one with `HtmlNode.form()` or `forms()`.
 */
export class HtmlForm {
  /** The `<form>` tag. */
  readonly node: HtmlNode;

  /** @internal */
  constructor(node: HtmlNode) {
    this.node = node;
  }

  /** The URL the form is sent to: the action attribute made absolute against the page URL, or the page URL when there is none. */
  get action(): string {
    const doc = this.node.document;
    return correctLink(attrRaw(this.node, 'action'), doc.url, doc.base);
  }

  /** `get` (the default), `post` or `dialog`. */
  get method(): 'get' | 'post' | 'dialog' {
    const m = lowerInvariant(trimSpace(attrValue(this.node, 'method')));
    return m === 'post' || m === 'dialog' ? m : 'get';
  }

  /** `application/x-www-form-urlencoded` (the default), `multipart/form-data` or `text/plain`. */
  get enctype(): 'application/x-www-form-urlencoded' | 'multipart/form-data' | 'text/plain' {
    const e = lowerInvariant(trimSpace(attrValue(this.node, 'enctype')));
    return e === 'multipart/form-data' || e === 'text/plain' ? e : 'application/x-www-form-urlencoded';
  }

  /**
   * The controls of the form in document order: the input, select, textarea and button tags inside it, and those
   * outside it that name it with `form="id"`.
   */
  controls(): HtmlNode[] {
    const out: HtmlNode[] = [];
    for (const n of this.node.document.nodes) if (isControl(n) && formOwner(n) === this.node) out.push(n);
    return out;
  }

  /**
   * The name / value pairs a browser sends when the form is submitted, in document order: ready for
   * `new URLSearchParams(form.fields())` or `FormData.append`. As in a browser:
   * - controls without a name and disabled ones (`disabled`, or inside `<fieldset disabled>`) are left out;
   * - a checkbox or radio button is sent only when checked, with its value or `on`; of the radio buttons with one
   *   name only the last checked one is;
   * - a select sends its selected options; one without `multiple` sends its last selected option, or the first
   *   option that is not disabled when none is selected; an option without a value sends its text;
   * - a textarea sends its text; line breaks are sent as CR LF;
   * - submit buttons are sent only as the submitter: pass the button that is "clicked" (an ASP.NET postback often
   *   needs it); an image button sends `name.x=0` and `name.y=0`;
   * - file inputs are left out.
   */
  fields(submitter: HtmlNode | null = null): [string, string][] {
    const controls = this.controls();
    const fields: [string, string][] = [];

    // radio buttons with one name: only the last checked one is checked
    const checkedRadios = new Map<string, HtmlNode>();
    for (const c of controls) {
      if (c.key === Tag.Input && inputType(c) === 'radio' && hasAttribute(c, 'checked')) {
        checkedRadios.set(attrValue(c, 'name'), c);
      }
    }

    for (const c of controls) {
      if (isDisabled(c)) continue;
      const name = attrValue(c, 'name');

      switch (c.key) {
        case Tag.Input: {
          const type = inputType(c);
          switch (type) {
            case 'image':
              if (c !== submitter) break;
              add(fields, name === '' ? 'x' : name + '.x', '0');
              add(fields, name === '' ? 'y' : name + '.y', '0');
              break;
            case 'submit':
              if (c === submitter && name !== '') add(fields, name, attrValue(c, 'value'));
              break;
            case 'reset':
            case 'button':
            case 'file':
              break;
            case 'checkbox':
            case 'radio':
              if (name === '' || !hasAttribute(c, 'checked')) break;
              if (type === 'radio' && checkedRadios.get(name) !== c) break;
              add(fields, name, hasAttribute(c, 'value') ? attrValue(c, 'value') : 'on');
              break;
            default:
              if (name !== '') add(fields, name, inputValue(c, type));
          }
          break;
        }
        case Tag.Button:
          if (c === submitter && name !== '' && buttonType(c) === 'submit') add(fields, name, attrValue(c, 'value'));
          break;
        case Tag.Select:
          if (name !== '') addSelected(fields, c, name);
          break;
        case Tag.Textarea:
          if (name !== '') add(fields, name, textareaValue(c));
          break;
      }
    }
    return fields;
  }

  /** `METHOD action`. */
  toString(): string {
    return `${this.method.toUpperCase()} ${this.action}`;
  }
}

const inputType = (input: HtmlNode) => lowerInvariant(trimSpace(attrValue(input, 'type')));

function buttonType(button: HtmlNode): string {
  const t = lowerInvariant(trimSpace(attrValue(button, 'type')));
  return t === 'reset' || t === 'button' ? t : 'submit';
}

// input types whose value is sent as written; any other (an unknown type is a text field) drops line breaks
const keepsLineBreaks = new Set([
  'hidden', 'checkbox', 'radio', 'number', 'range', 'color', 'date', 'month', 'week', 'time', 'datetime-local',
]);

/** The value of an input as a browser sanitizes it: text fields drop line breaks, url and email also trim. */
function inputValue(input: HtmlNode, type: string): string {
  const value = attrValue(input, 'value');
  if (type === 'url' || type === 'email') return trimChars(stripLineBreaks(value));
  return keepsLineBreaks.has(type) ? value : stripLineBreaks(value);
}

const stripLineBreaks = (s: string) => (s.indexOf('\r') < 0 && s.indexOf('\n') < 0 ? s : s.replace(/[\r\n]/g, ''));

/** Trims space, tab, LF, FF and CR. */
const trimChars = (s: string) => s.replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, '');

/** The text of a textarea: character references decoded, a line break right after the start tag dropped. */
function textareaValue(textarea: HtmlNode): string {
  if (textarea.innerStart <= 0 || textarea.innerEnd <= 0) return '';
  const text = decode(textarea.document.source.slice(textarea.innerStart, textarea.innerEnd + 1), false);
  return text.charCodeAt(0) === 10 ? text.slice(1) : text;
}

function addSelected(fields: [string, string][], select: HtmlNode, name: string): void {
  // the option tags inside the select
  const options: HtmlNode[] = [];
  const nodes = select.document.nodes;
  for (let i = select.index + 1; i < nodes.length && nodes[i].end <= select.end; i++) {
    if (nodes[i].key === Tag.Option) options.push(nodes[i]);
  }

  if (hasAttribute(select, 'multiple')) {
    for (const o of options) {
      if (hasAttribute(o, 'selected') && !isDisabledOption(o)) add(fields, name, optionValue(o));
    }
    return;
  }

  // one option at most: the last selected one; with none, a drop-down (display size 1) selects the first enabled one
  let chosen: HtmlNode | undefined;
  for (let i = options.length - 1; i >= 0 && chosen === undefined; i--) {
    if (hasAttribute(options[i], 'selected')) chosen = options[i];
  }
  if (chosen === undefined && displaySize(select) === 1) chosen = options.find((o) => !isDisabledOption(o));
  if (chosen !== undefined && !isDisabledOption(chosen)) add(fields, name, optionValue(chosen));
}

/** The size attribute read as .NET int.TryParse reads it; 1 when it is missing, invalid or not positive. */
function displaySize(select: HtmlNode): number {
  const m = /^[\t\n\v\f\r ]*([+-]?)0*(\d{1,10})[\t\n\v\f\r ]*$/.exec(trimSpace(attrValue(select, 'size')));
  if (m === null) return 1;
  const size = Number(m[1] === '-' ? '-' + m[2] : m[2]);
  return size > 0 && size <= 0x7fffffff ? size : 1;
}

const optionValue = (o: HtmlNode) => (hasAttribute(o, 'value') ? attrValue(o, 'value') : o.text());

function isDisabledOption(option: HtmlNode): boolean {
  if (hasAttribute(option, 'disabled')) return true;
  const parent = option.parent();
  return parent !== null && parent.key === Tag.Optgroup && hasAttribute(parent, 'disabled');
}

/** `disabled`, or inside a `<fieldset disabled>` but not inside the first `<legend>` of that fieldset. */
function isDisabled(control: HtmlNode): boolean {
  if (hasAttribute(control, 'disabled')) return true;
  let child = control;
  for (let parent = control.parent(); parent !== null; child = parent, parent = parent.parent()) {
    if (parent.key !== Tag.Fieldset || !hasAttribute(parent, 'disabled')) continue;
    const legend = parent.children().find((c) => c.key === Tag.Legend);
    if (legend !== child) return true;
  }
  return false;
}

/** A name / value pair with line breaks as CR LF, as a browser sends them. */
function add(fields: [string, string][], name: string, value: string): void {
  fields.push([normalizeLineBreaks(name), normalizeLineBreaks(value)]);
}

function normalizeLineBreaks(s: string): string {
  if (s.indexOf('\r') < 0 && s.indexOf('\n') < 0) return s;
  return s.replace(/\r\n?|\n/g, '\r\n');
}
