// Links: href / src made absolute against the page URL, written as .NET's System.Uri writes them.
//
// Resolution follows RFC 3986 the way the Go port does it (net/url: Parse + ResolveReference), byte for byte:
// URLs are handled as "byte strings" (one char per UTF-8 byte), so percent-escapes of non-ASCII text work as in Go.

import { equalFold, isHexChar, trimSpace } from './chars.ts';
import { decode } from './decode.ts';

/** A parsed URL; every string is a byte string (char codes 0..255, the UTF-8 bytes). */
export interface Url {
  scheme: string;
  opaque: string;
  user: string | null; // the userinfo as written back (escaped), or null
  host: string;
  path: string; // decoded
  rawPath: string; // the path as written, when it differs from the default escaping of path
  forceQuery: boolean;
  rawQuery: string;
  fragment: string; // decoded
  rawFragment: string;
  forceFragment: boolean; // a '#' with nothing after it: System.Uri keeps it ("page#"), net/url does not
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

function toBytes(s: string): string {
  let ascii = true;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) return s;
  const bytes = utf8Encoder.encode(s);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function fromBytes(b: string): string {
  let ascii = true;
  for (let i = 0; i < b.length; i++) {
    if (b.charCodeAt(i) >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) return b;
  const bytes = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) bytes[i] = b.charCodeAt(i);
  return utf8Decoder.decode(bytes);
}

function isValidUtf8(b: string): boolean {
  let i = 0;
  while (i < b.length) {
    const c = b.charCodeAt(i);
    let need: number;
    let min: number;
    if (c < 0x80) {
      i++;
      continue;
    } else if (c >= 0xc2 && c <= 0xdf) {
      need = 1;
      min = 0x80;
    } else if (c >= 0xe0 && c <= 0xef) {
      need = 2;
      min = 0x800;
    } else if (c >= 0xf0 && c <= 0xf4) {
      need = 3;
      min = 0x10000;
    } else return false;
    let cp = c & (need === 1 ? 0x1f : need === 2 ? 0x0f : 0x07);
    for (let k = 1; k <= need; k++) {
      if (i + k >= b.length) return false;
      const d = b.charCodeAt(i + k);
      if ((d & 0xc0) !== 0x80) return false;
      cp = (cp << 6) | (d & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return false;
    i += need + 1;
  }
  return true;
}

// ----- net/url escaping -----

const Mode = { Path: 0, Host: 1, UserPassword: 2, Fragment: 3 } as const;
type Mode = (typeof Mode)[keyof typeof Mode];

class UrlError extends Error {}

function isAlnumByte(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57);
}

function shouldEscape(c: number, mode: Mode): boolean {
  if (isAlnumByte(c)) return false;
  if (mode === Mode.Host) {
    switch (c) {
      case 33: case 36: case 38: case 39: case 40: case 41: case 42: case 43: case 44: case 59: case 61: case 58:
      case 91: case 93: case 60: case 62: case 34: // ! $ & ' ( ) * + , ; = : [ ] < > "
        return false;
    }
  }
  switch (c) {
    case 45: case 95: case 46: case 126: // - _ . ~
      return false;
    case 36: case 38: case 43: case 44: case 47: case 58: case 59: case 61: case 63: case 64: // $ & + , / : ; = ? @
      switch (mode) {
        case Mode.Path:
          return c === 63;
        case Mode.UserPassword:
          return c === 64 || c === 47 || c === 63 || c === 58;
        case Mode.Fragment:
          return false;
      }
  }
  // and System.Uri keeps ' [ ] of a fragment too ("#a]")
  if (mode === Mode.Fragment && (c === 33 || c === 39 || c === 40 || c === 41 || c === 42 || c === 91 || c === 93)) return false;
  // System.Uri keeps these as they are in a path, also where the path is escaped again (a space in it): "/a b/c(d)"
  if (mode === Mode.Path && (c === 33 || c === 39 || c === 40 || c === 41 || c === 42 || c === 91 || c === 93)) return false;
  return true;
}

function unhex(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 102) return c - 87;
  return c - 55;
}

function unescape(s: string, mode: Mode): string {
  let n = 0;
  for (let i = 0; i < s.length; ) {
    const c = s.charCodeAt(i);
    if (c === 37) {
      n++;
      if (i + 2 >= s.length || !isHexChar(s.charCodeAt(i + 1)) || !isHexChar(s.charCodeAt(i + 2))) {
        throw new UrlError('invalid URL escape');
      }
      // in the host, %-encoding is only for non-ASCII bytes (and %25)
      if (mode === Mode.Host && unhex(s.charCodeAt(i + 1)) < 8 && s.slice(i, i + 3) !== '%25') {
        throw new UrlError('invalid URL escape');
      }
      i += 3;
    } else {
      if (mode === Mode.Host && c < 0x80 && shouldEscape(c, mode)) throw new UrlError('invalid character in host name');
      i++;
    }
  }
  if (n === 0) return s;
  let out = '';
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) === 37) {
      out += String.fromCharCode((unhex(s.charCodeAt(i + 1)) << 4) | unhex(s.charCodeAt(i + 2)));
      i += 3;
    } else {
      out += s[i++];
    }
  }
  return out;
}

const upperHex = '0123456789ABCDEF';

function escape(s: string, mode: Mode): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (shouldEscape(c, mode)) {
      out += s.slice(from, i) + '%' + upperHex[c >> 4] + upperHex[c & 15];
      from = i + 1;
    }
  }
  return from === 0 ? s : out + s.slice(from);
}

/** The chars of an escaped string that validEncoded refuses, escaped; its escapes are kept as they are. */
function escapeInvalid(s: string, mode: Mode): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c !== 37 && "!$&'()*+,;=:@[]".indexOf(s[i]!) < 0 && shouldEscape(c, mode)) {
      out += s.slice(from, i) + '%' + upperHex[c >> 4] + upperHex[c & 15];
      from = i + 1;
    }
  }
  return from === 0 ? s : out + s.slice(from);
}

function validEncoded(s: string, mode: Mode): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    switch (c) {
      case 33: case 36: case 38: case 39: case 40: case 41: case 42: case 43: case 44: case 59: case 61: case 58: case 64:
      case 91: case 93: case 37:
        break;
      default:
        if (shouldEscape(c, mode)) return false;
    }
  }
  return true;
}

// ----- parsing -----

function newUrl(): Url {
  return { scheme: '', opaque: '', user: null, host: '', path: '', rawPath: '', forceQuery: false, rawQuery: '', fragment: '', rawFragment: '', forceFragment: false };
}

function getScheme(raw: string): [string, string] {
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) continue;
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
      if (i === 0) return ['', raw];
      continue;
    }
    if (c === 58) {
      if (i === 0) throw new UrlError('missing protocol scheme');
      return [raw.slice(0, i), raw.slice(i + 1)];
    }
    return ['', raw];
  }
  return ['', raw];
}

function setPath(u: Url, p: string): void {
  u.path = unescape(p, Mode.Path);
  u.rawPath = escape(u.path, Mode.Path) === p ? '' : p;
}

function escapedPath(u: Url): string {
  if (u.rawPath !== '') {
    try {
      if (unescape(u.rawPath, Mode.Path) === u.path) {
        // As System.Uri keeps the escapes of a path as they are written, "%28" too, where other chars of it
        // (a space) are escaped.
        return validEncoded(u.rawPath, Mode.Path) ? u.rawPath : escapeInvalid(u.rawPath, Mode.Path);
      }
    } catch {
      // fall through
    }
  }
  if (u.path === '*') return '*';
  return escape(u.path, Mode.Path);
}

function escapedFragment(u: Url): string {
  if (u.rawFragment !== '' && validEncoded(u.rawFragment, Mode.Fragment)) {
    try {
      if (unescape(u.rawFragment, Mode.Fragment) === u.fragment) return u.rawFragment;
    } catch {
      // fall through
    }
  }
  return escape(u.fragment, Mode.Fragment);
}

function validOptionalPort(port: string): boolean {
  if (port === '') return true;
  if (port.charCodeAt(0) !== 58) return false;
  for (let i = 1; i < port.length; i++) {
    const c = port.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

function parseHost(host: string): string {
  if (host.startsWith('[')) {
    const i = host.lastIndexOf(']');
    if (i < 0) throw new UrlError("missing ']' in host");
    if (!validOptionalPort(host.slice(i + 1))) throw new UrlError('invalid port');
  } else {
    const i = host.lastIndexOf(':');
    if (i >= 0 && !validOptionalPort(host.slice(i))) throw new UrlError('invalid port');
  }
  return unescape(host, Mode.Host);
}

function validUserinfo(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isAlnumByte(c)) continue;
    if ("-._:~!$&'()*+,;=%@".indexOf(s[i]) < 0) return false;
  }
  return true;
}

function parseAuthority(u: Url, authority: string): void {
  const i = authority.lastIndexOf('@');
  u.host = parseHost(i < 0 ? authority : authority.slice(i + 1));
  if (i < 0) return;
  const userinfo = authority.slice(0, i);
  if (!validUserinfo(userinfo)) throw new UrlError('invalid userinfo');
  const colon = userinfo.indexOf(':');
  if (colon < 0) {
    u.user = escape(unescape(userinfo, Mode.UserPassword), Mode.UserPassword);
  } else {
    const name = unescape(userinfo.slice(0, colon), Mode.UserPassword);
    const password = unescape(userinfo.slice(colon + 1), Mode.UserPassword);
    u.user = escape(name, Mode.UserPassword) + ':' + escape(password, Mode.UserPassword);
  }
}

function hasCtlByte(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** net/url Parse on a byte string; throws UrlError. */
function parseUrl(rawUrl: string): Url {
  const hash = rawUrl.indexOf('#');
  const rest0 = hash < 0 ? rawUrl : rawUrl.slice(0, hash);
  const u = parseNoFragment(rest0);
  if (hash >= 0) {
    const frag = rawUrl.slice(hash + 1);
    u.fragment = unescape(frag, Mode.Fragment);
    u.rawFragment = escape(u.fragment, Mode.Fragment) === frag ? '' : frag;
    u.forceFragment = frag === '';
  }
  return u;
}

function parseNoFragment(raw: string): Url {
  if (hasCtlByte(raw)) throw new UrlError('invalid control character in URL');
  const u = newUrl();
  if (raw === '*') {
    u.path = '*';
    return u;
  }
  let rest: string;
  [u.scheme, rest] = getScheme(raw);
  u.scheme = u.scheme.toLowerCase();

  if (rest.endsWith('?') && rest.indexOf('?') === rest.length - 1) {
    u.forceQuery = true;
    rest = rest.slice(0, -1);
  } else {
    const q = rest.indexOf('?');
    if (q >= 0) {
      u.rawQuery = rest.slice(q + 1);
      rest = rest.slice(0, q);
    }
  }

  if (!rest.startsWith('/')) {
    if (u.scheme !== '') {
      // rootless paths are opaque (RFC 3986)
      u.opaque = rest;
      return u;
    }
    // a relative-path reference: the first segment cannot contain ':'
    const slash = rest.indexOf('/');
    if ((slash < 0 ? rest : rest.slice(0, slash)).indexOf(':') >= 0) {
      throw new UrlError('first path segment in URL cannot contain colon');
    }
  }

  if ((u.scheme !== '' || !rest.startsWith('///')) && rest.startsWith('//')) {
    let authority = rest.slice(2);
    rest = '';
    const slash = authority.indexOf('/');
    if (slash >= 0) {
      rest = authority.slice(slash);
      authority = authority.slice(0, slash);
    }
    parseAuthority(u, authority);
  }
  setPath(u, rest);
  return u;
}

function resolvePath(base: string, ref: string): string {
  let full: string;
  if (ref === '') full = base;
  else if (ref.charCodeAt(0) !== 47) full = base.slice(0, base.lastIndexOf('/') + 1) + ref;
  else full = ref;
  if (full === '') return '';

  let dst = '/';
  let first = true;
  let remaining = full;
  let found = true;
  let elem = '';
  while (found) {
    const slash = remaining.indexOf('/');
    found = slash >= 0;
    elem = found ? remaining.slice(0, slash) : remaining;
    remaining = found ? remaining.slice(slash + 1) : '';
    if (elem === '.') {
      first = false;
      continue;
    }
    if (elem === '..') {
      const str = dst.slice(1);
      const index = str.lastIndexOf('/');
      dst = '/';
      if (index === -1) first = true;
      else dst += str.slice(0, index);
    } else {
      if (!first) dst += '/';
      dst += elem;
      first = false;
    }
  }
  if (elem === '.' || elem === '..') dst += '/';
  if (dst.length > 1 && dst.charCodeAt(1) === 47) dst = dst.slice(1);
  return dst;
}

/** net/url ResolveReference. */
function resolveReference(base: Url, ref: Url): Url {
  const url: Url = { ...ref };
  if (ref.scheme === '') url.scheme = base.scheme;
  if (ref.scheme !== '' || ref.host !== '' || ref.user !== null) {
    setPath(url, resolvePath(escapedPath(ref), ''));
    return url;
  }
  if (ref.opaque !== '') {
    url.user = null;
    url.host = '';
    url.path = '';
    return url;
  }
  if (ref.path === '' && !ref.forceQuery && ref.rawQuery === '') {
    url.rawQuery = base.rawQuery;
    if (ref.fragment === '' && !ref.forceFragment) {
      url.fragment = base.fragment;
      url.rawFragment = base.rawFragment;
      url.forceFragment = base.forceFragment;
    }
  }
  if (ref.path === '' && base.opaque !== '') {
    url.opaque = base.opaque;
    url.user = null;
    url.host = '';
    url.path = '';
    return url;
  }
  url.host = base.host;
  url.user = base.user;
  setPath(url, resolvePath(escapedPath(base), escapedPath(ref)));
  return url;
}

const defaultPorts: Record<string, string> = { http: '80', https: '443', ftp: '21', ws: '80', wss: '443' };

function splitHostPort(hostPort: string): [string, string] {
  let host = hostPort;
  let port = '';
  const colon = host.lastIndexOf(':');
  if (colon !== -1 && validOptionalPort(host.slice(colon))) {
    port = host.slice(colon + 1);
    host = host.slice(0, colon);
  }
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return [host, port];
}

const reservedForDisplay = "%/?#[]@:!$&'()*+,;=";

/**
 * Decodes %XX escapes except those of reserved and control characters; escaped bytes of non-ASCII text are decoded
 * when they form valid UTF-8 (byte string in, byte string out).
 */
function unescapeForDisplay(s: string): string {
  if (s.indexOf('%') < 0) return s;
  let out = '';
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) !== 37 || i + 2 >= s.length || !isHexChar(s.charCodeAt(i + 1)) || !isHexChar(s.charCodeAt(i + 2))) {
      out += s[i++];
      continue;
    }
    const c = (unhex(s.charCodeAt(i + 1)) << 4) | unhex(s.charCodeAt(i + 2));
    if (c < 0x80) {
      if (c < 0x20 || c === 0x7f || reservedForDisplay.indexOf(String.fromCharCode(c)) >= 0) out += s.slice(i, i + 3);
      else out += String.fromCharCode(c);
      i += 3;
      continue;
    }
    // a run of escaped bytes >= 0x80: decoded together when it is valid UTF-8
    let j = i;
    let run = '';
    while (j + 2 < s.length && s.charCodeAt(j) === 37 && isHexChar(s.charCodeAt(j + 1)) && isHexChar(s.charCodeAt(j + 2))) {
      const v = (unhex(s.charCodeAt(j + 1)) << 4) | unhex(s.charCodeAt(j + 2));
      if (v < 0x80) break;
      run += String.fromCharCode(v);
      j += 3;
    }
    out += isValidUtf8(run) ? keepReplacementChar(run, s.slice(i, j)) : s.slice(i, j);
    i = j;
  }
  return out;
}

/** The decoded run with each U+FFFD (EF BF BD) written escaped again, as System.Uri does not unescape it. */
function keepReplacementChar(run: string, escaped: string): string {
  if (run.indexOf('\xef\xbf\xbd') < 0) return run;
  let out = '';
  for (let k = 0; k < run.length; ) {
    if (run.startsWith('\xef\xbf\xbd', k)) {
      out += escaped.slice(k * 3, k * 3 + 9); // each byte of the run is three chars of the escaped text
      k += 3;
    } else {
      out += run[k++];
    }
  }
  return out;
}

/**
 * Writes a resolved URL as the .NET version does (System.Uri.ToString): the scheme and host in lower case,
 * no default port, an empty path as "/", and percent-escapes decoded except those of the characters that delimit
 * URL parts ("%2F" stays) and of control characters; non-ASCII text is written as is.
 */
function displayString(u: Url): string {
  let b = u.scheme.toLowerCase() + ':';
  if (u.opaque !== '') {
    b += u.opaque;
  } else {
    if (u.host !== '' || u.user !== null) {
      b += '//';
      if (u.user !== null) b += u.user + '@';
      const [host, port] = splitHostPort(u.host);
      const lower = toBytes(fromBytes(host).toLowerCase());
      b += u.host.startsWith('[') ? '[' + (ipv6(lower.replace(/%.*$/, '')) ?? lower) + ']' : lower;
      if (port !== '' && port !== defaultPorts[u.scheme.toLowerCase()]) b += ':' + port;
    }
    let path = escapedPath(u);
    if (path === '' && u.host !== '') path = '/';
    b += unescapeForDisplay(path);
  }
  if (u.rawQuery !== '' || u.forceQuery) b += '?' + unescapeForDisplay(u.rawQuery);
  if (u.fragment !== '' || u.forceFragment) b += '#' + unescapeForDisplay(escapedFragment(u));
  return fromBytes(b);
}

/** Parses a page URL with its own scheme and host; null for anything else. */
export function absoluteUrl(s: string): Url | null {
  if (s === '') return null;
  try {
    const u = parseUrl(toBytes(s));
    if (u.scheme === '' || (u.host === '' && u.opaque === '' && !equalFold(u.scheme, 'file'))) return null;
    return u;
  } catch (e) {
    if (e instanceof UrlError) return null;
    throw e;
  }
}

/**
 * The index of the ':' after the scheme the address starts with, when the scheme has two chars or more ("x1:",
 * "https:"): a letter, then letters, digits, '+', '-', '.'. 0 when there is none.
 */
function schemeEnd(url: string): number {
  const first = url.charCodeAt(0) | 0x20;
  if (!(first >= 97 && first <= 122)) return 0;
  for (let i = 1; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c === 58) return i >= 2 ? i : 0;
    const l = c | 0x20;
    if (!((l >= 97 && l <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46)) return 0;
  }
  return 0;
}

/**
 * The link without its scheme when it is the scheme of the page with no "//" after it ("https:/p", "https:x"), which
 * System.Uri reads as a relative link (as RFC 3986 allows for old parsers); null for any other link.
 */
function withoutPageScheme(base: Url, link: string): string | null {
  const colon = schemeEnd(link);
  if (colon === 0 || !equalFold(link.slice(0, colon), base.scheme)) return null;
  const rest = link.slice(colon + 1);
  const slashes = (rest[0] === '/' || rest[0] === '\\') && (rest[1] === '/' || rest[1] === '\\');
  if (slashes) return null;
  // "https:?q" is the query of the folder of the page, not of the page
  return rest.startsWith('?') || rest.startsWith('#') ? './' + rest : rest;
}

/** A link with its own scheme ("https://…", "mailto:…", "file:…"). "/path" and "//host/path" are relative. */
function isAbsoluteLink(link: string): boolean {
  try {
    return parseUrl(toBytes(trimSpace(link))).scheme !== '';
  } catch (e) {
    if (e instanceof UrlError) return false;
    throw e;
  }
}

/**
 * The raw attribute value with its character references decoded and made absolute against the page.
 * Percent-escapes are part of the URL and are kept. An empty link gives the page URL.
 */
export function correctLink(raw: string, pageUrl: string, base: Url | null): string {
  if (raw === '') return pageUrl;
  const link = decode(raw, true);
  if (base === null) return link;
  const trimmed = trimSpace(link);
  // as System.Uri: "https:/p" on an https page is relative, another link with a scheme stays as written (also one it
  // cannot read), and a Windows path ("c:/x") is a relative path
  const relative = withoutPageScheme(base, trimmed);
  if (relative !== null) return resolveRelative(base, relative) ?? link;
  if (schemeEnd(trimmed) > 0) return link;
  if (/^[A-Za-z]:([\\/]|$)/.test(trimmed)) return resolveRelative(base, './' + trimmed) ?? link;
  if (isAbsoluteLink(link)) return link;
  return resolveRelative(base, trimmed) ?? link;
}

/** The link resolved against base and written as System.Uri writes it; null when it cannot be resolved. */
export function resolveRelative(base: Url, link: string): string | null {
  const written = link;
  link = asSystemUri(base, link);
  if (link.startsWith('//')) {
    if (written.startsWith('//') || written.startsWith('\\/')) {
      const checked = systemUriAuthority(link, written.slice(2));
      if (checked === null) return null;
      link = checked;
    } else {
      // "/\p": a path that starts with "//", not a host; System.Uri keeps all the slashes
      const slashes = /^\/+/.exec(link)![0].length;
      const resolved = resolveRelative(base, '/' + link.slice(slashes));
      if (resolved === null || base.host === '') return resolved;
      const path = resolved.indexOf('/', resolved.indexOf('//') + 2);
      return path < 0 ? resolved : resolved.slice(0, path) + '/'.repeat(slashes - 1) + resolved.slice(path);
    }
  }
  // a control char (in the fragment too) is kept as it is, not escaped: resolved hidden, below
  const resolved = /[\x00-\x1f\x7f]/.test(link) ? null : tryResolve(base, link);
  if (resolved !== null) return resolved;

  // System.Uri reads a link that is not an absolute URL as a relative one, where net/url refuses it: with control
  // chars ("jav\tascript:x", kept as they are) or with a ':' in the first segment and no scheme before it
  // ("java script:x"). The control chars are hidden as private-use chars while it is resolved, and "./" before
  // the first segment keeps its ':' from being read as the end of a scheme.
  let hidden = '';
  let from = 0;
  for (let i = 0; i < link.length; i++) {
    const c = link.charCodeAt(i);
    if (c >= hideBase && c <= hideBase + 0x7f) return null; // the link has such chars of its own
    if (c < 0x20 || c === 0x7f) {
      hidden += link.slice(from, i) + String.fromCharCode(hideBase + c);
      from = i + 1;
    }
  }
  hidden = from === 0 ? link : hidden + link.slice(from);

  let result = hidden === link ? null : tryResolve(base, hidden);
  if (result === null && hidden !== '' && '/?#'.indexOf(hidden[0]) < 0) result = tryResolve(base, './' + hidden);
  if (result === null || from === 0) return result;

  let out = '';
  for (let i = 0; i < result.length; i++) {
    const c = result.charCodeAt(i);
    out += c >= hideBase && c <= hideBase + 0x7f ? String.fromCharCode(c - hideBase) : result[i];
  }
  return out;
}

const hideBase = 0xe000;

/**
 * A UNC path ("\\\\server\\share\\a.png") as System.Uri reads it where it is not asked for a relative link (on Windows):
 * a file URL of its own ("file://server/share/a.png"; no port, '?' and '#' are chars of the path). Null when the
 * server is not a valid host (the link stays as written), undefined when the link is no UNC path.
 */
function uncFileUrl(base: Url, link: string): string | null | undefined {
  if (!link.startsWith('\\\\')) return undefined;
  const rest = link.slice(2).replace(/\\/g, '/').replace(/^\/+/, '');
  const slash = rest.indexOf('/');
  const host = slash < 0 ? rest : rest.slice(0, slash);
  if (host === '') return undefined; // "\\\\" alone: a path
  if (host.indexOf(':') >= 0 || /[?#]/.test(host)) return null;
  const authority = systemUriAuthority('//' + host, host);
  const path = slash < 0 ? '' : rest.slice(slash).replace(/\?/g, '%3F').replace(/#/g, '%23');
  return authority === null ? null : resolveRelative(base, 'file:' + authority + path);
}

/**
 * The network-path reference ("//host/path") with its host as System.Uri reads it, or null when System.Uri takes no
 * host from it: a name of letters, digits, '-', '_', '.' and non-ASCII chars (no empty label but the last), an IPv4
 * address also in the old short, octal and hex forms ("//1" is 0.0.0.1, "//0x7f.1" 127.0.0.1), an IPv6 address
 * in brackets (its zone left out), and a port up to 65535. `written` is the authority and the rest as written, to
 * find a backslash in the authority, which System.Uri does not take.
 */
function systemUriAuthority(link: string, written: string): string | null {
  let end = 0;
  while (end < written.length && '/?#'.indexOf(written[end]) < 0) end++;
  if (written.slice(0, end).indexOf('\\') >= 0) return null;
  end = 2;
  while (end < link.length && '/?#'.indexOf(link[end]) < 0) end++;
  const at = link.lastIndexOf('@', end - 1);
  const hostStart = at >= 2 ? at + 1 : 2;
  let hostPort = link.slice(hostStart, end);
  let port = '';
  let host: string;
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close < 0) return null;
    host = hostPort.slice(1, close);
    const zone = host.indexOf('%');
    if (zone >= 0) host = host.slice(0, zone);
    const canonical = ipv6(host);
    if (canonical === null) return null;
    host = '[' + canonical + ']';
    const rest = hostPort.slice(close + 1);
    if (rest !== '' && !rest.startsWith(':')) {
      // "//[::1]x/y": what follows the address is the path
      return link.slice(0, hostStart) + host + '/' + rest + link.slice(end);
    }
    port = rest.slice(1);
  } else {
    const colon = hostPort.lastIndexOf(':');
    host = colon >= 0 ? hostPort.slice(0, colon) : hostPort;
    port = colon >= 0 ? hostPort.slice(colon + 1) : '';
    if (host === '' || host.startsWith('.') || host.indexOf('..') >= 0) return null;
    for (let i = 0; i < host.length; i++) {
      const c = host.charCodeAt(i);
      if (c < 0x80 && !isAlnumByte(c) && c !== 45 && c !== 95 && c !== 46) return null;
    }
    host = ipv4(host) ?? host;
  }
  if (!/^[0-9]*$/.test(port) || (port !== '' && Number(port) > 65535)) return null;
  hostPort = port === '' ? host : host + ':' + port;
  return link.slice(0, hostStart) + hostPort + link.slice(end);
}

/**
 * The IPv6 address written as System.Uri writes it (lower case, no leading zeros, the longest run of zero groups as
 * "::", an embedded IPv4 address dotted where it is one); null when it is none.
 */
function ipv6(address: string): string | null {
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const groups = (half: string): number[] | null => {
    if (half === '') return [];
    const out: number[] = [];
    const parts = half.split(':');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i === parts.length - 1 && part.indexOf('.') >= 0) {
        const v4 = part.split('.');
        if (v4.length !== 4 || v4.some((d) => !/^[0-9]{1,3}$/.test(d) || Number(d) > 255)) return null;
        out.push(Number(v4[0]) * 256 + Number(v4[1]), Number(v4[2]) * 256 + Number(v4[3]));
      } else if (/^[0-9A-Fa-f]{1,4}$/.test(part)) {
        out.push(parseInt(part, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  if (head === null || tail === null) return null;
  let numbers: number[];
  if (halves.length === 2) {
    if (head.length + tail.length > 7) return null;
    numbers = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    numbers = head;
  }

  const n = numbers;
  const embedded = (n[0] === 0 && n[1] === 0 && n[2] === 0 && n[3] === 0 && n[6] !== 0
      && ((n[4] === 0 && (n[5] === 0 || n[5] === 0xffff)) || (n[4] === 0xffff && n[5] === 0)))
    || (n[4] === 0 && n[5] === 0x5efe);
  const count = embedded ? 6 : 8;
  // the longest run of two zero groups or more, the first of the longest
  let bestStart = -1;
  let bestLength = 1;
  for (let i = 0; i < count; ) {
    if (n[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < count && n[j] === 0) j++;
    if (j - i > bestLength) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  let out = '';
  for (let i = 0; i < count; i++) {
    if (i === bestStart) {
      out += '::';
      i += bestLength - 1;
      continue;
    }
    if (out !== '' && !out.endsWith(':')) out += ':';
    out += n[i].toString(16);
  }
  if (embedded) {
    if (out !== '' && !out.endsWith(':')) out += ':';
    out += `${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
  }
  return out;
}

/** The host as a dotted IPv4 address when it is one in the forms inet_aton reads ("1", "1.2.3", "0x7f.1", "010.1"). */
function ipv4(host: string): string | null {
  const parts = host.split('.');
  if (parts.length > 4) return null;
  const values: number[] = [];
  for (const part of parts) {
    let value: number;
    if (/^0[xX][0-9A-Fa-f]+$/.test(part)) value = parseInt(part.slice(2), 16);
    else if (/^0[0-7]*$/.test(part)) value = part.length > 1 ? parseInt(part.slice(1), 8) : 0;
    else if (/^[1-9][0-9]*$/.test(part)) value = Number(part);
    else return null;
    values.push(value);
  }
  const last = values.length - 1;
  for (let i = 0; i < last; i++) if (values[i] > 255) return null;
  if (values[last] >= 256 ** (4 - last)) return null;
  let address = values[last];
  for (let i = 0; i < last; i++) address += values[i] * 256 ** (3 - i);
  return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join('.');
}

/** Schemes whose paths System.Uri reads with '\\' as '/'. */
const backslashSchemes = new Set(['http', 'https', 'ftp', 'file', 'ws', 'wss']);

/**
 * The relative link as System.Uri reads it: a '%' that starts no escape is a '%' of its own ("15%, 250 г" gives
 * "15%25, 250 г"), and in the path of an http(s) page a backslash is a slash ("A\\B" is "A/B", "\\x" is "/x").
 */
function asSystemUri(base: Url, link: string): string {
  let out = '';
  let from = 0;
  let inPath = backslashSchemes.has(base.scheme);
  for (let i = 0; i < link.length; i++) {
    const c = link.charCodeAt(i);
    if (c === 37) {
      if (!(i + 2 < link.length && isHexChar(link.charCodeAt(i + 1)) && isHexChar(link.charCodeAt(i + 2)))) {
        out += link.slice(from, i + 1) + '25';
        from = i + 1;
      }
    } else if (c === 63 || c === 35) {
      inPath = false;
    } else if (c === 92 && inPath) {
      out += link.slice(from, i) + '/';
      from = i + 1;
    }
  }
  return from === 0 ? link : out + link.slice(from);
}

function tryResolve(base: Url, link: string): string | null {
  try {
    return displayString(resolveReference(base, parseUrl(toBytes(link))));
  } catch (e) {
    if (e instanceof UrlError) return null;
    throw e;
  }
}

/** Everything after the first ':' of a link with the scheme (mailto, tel), or "". */
export function afterScheme(rawHref: string, scheme: string): string {
  const href = trimSpace(decode(rawHref, true));
  if (href.length < scheme.length || !equalFold(href.slice(0, scheme.length), scheme)) return '';
  const i = href.indexOf(':');
  return i >= 0 ? href.slice(i + 1) : '';
}

/**
 * The address made absolute as the .NET JSON-LD getters (and the Readability metadata) do it:
 * `Uri.TryCreate(url, UriKind.Absolute)` (not a file one) keeps it as it is, otherwise `new Uri(base, url)`, written
 * by ToString(); the address as written when that fails.
 */
export function resolveUriString(base: Url, url: string): string {
  // a file URL or a Windows path ("C:\\x"): System.Uri writes it as a file URL of its own ("file:///C:/x")
  if (/^[A-Za-z][:|][\\/]/.test(url)) return fileUrl(base, 'file:///' + url[0] + ':' + url.slice(2).replace(/\\/g, '/')) ?? url;
  const unc = uncFileUrl(base, url);
  if (unc !== undefined) return unc ?? url;
  if (/^file:[\\/]{2}/i.test(url)) {
    let rest = url.slice(5).replace(/\\/g, '/');
    if (rest === '//') return 'file:///';
    if (/^\/\/[A-Za-z][:|]$/.test(rest)) return url;
    if (/^\/\/[A-Za-z][:|]\//.test(rest)) rest = '/' + rest; // "file://C:/x": a drive, not a host
    else if (!rest.startsWith('///')) {
      const checked = systemUriAuthority(rest, rest.slice(2)); // "file://c:x" stays as it is, "file://1/x" is 0.0.0.1
      if (checked === null) return url;
      rest = checked;
    }
    if (rest.startsWith('////')) {
      // "file:////server/share": a UNC path, with a host System.Uri takes, or the address stays as it is
      rest = rest.replace(/^\/+/, '');
      if (/^[A-Za-z][:|]\//.test(rest)) return fileUrl(base, 'file:///' + rest[0] + ':' + rest.slice(2)) ?? url; // a drive
      const slash = rest.indexOf('/');
      const host = slash < 0 ? rest : rest.slice(0, slash);
      if (host.indexOf(':') >= 0 || /[?#]/.test(host) || systemUriAuthority('//' + host, host) === null) return url;
      rest = '//' + rest;
    }
    // a drive: "C:/" or "C|/" (written "C:/"); "C:" with anything else after it is no URL for System.Uri
    const drive = /^\/\/\/[A-Za-z][:|]/.exec(rest);
    if (drive !== null) {
      if (rest[5] !== '/') return url;
      rest = rest.slice(0, 4) + ':' + rest.slice(5);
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

/**
 * Whether System.Uri reads the address as an absolute http or https one (`Uri.TryCreate(url, UriKind.Absolute)` with
 * that scheme): the scheme, two slashes (or backslashes) and a host it takes.
 */
export function isSystemUriHttp(url: string): boolean {
  const colon = schemeEnd(url);
  if (colon === 0) return false;
  const scheme = url.slice(0, colon).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return false;
  const rest = url.slice(colon + 1);
  if (!((rest[0] === '/' || rest[0] === '\\') && (rest[1] === '/' || rest[1] === '\\'))) return false;
  // a backslash after the two slashes is in the host for System.Uri, which it does not take
  const after = rest.slice(2);
  return systemUriAuthority('//' + after, after) !== null;
}

/** The file URL written as System.Uri writes it: "file:///etc/x", "file://server/share". */
function fileUrl(base: Url, url: string): string | null {
  const resolved = resolveRelative(base, url);
  return resolved !== null && !resolved.startsWith('file://') ? 'file://' + resolved.slice(5) : resolved;
}
