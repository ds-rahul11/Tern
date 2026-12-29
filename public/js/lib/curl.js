import { newRequest, row, METHODS } from './model.js';
import { buildRequest, paramsFromUrl } from './request.js';

/** Split a shell command into words (POSIX quoting, $'…', and cmd's ^ line continuation). */
export function tokenize(text) {
  const src = text.replace(/\^\r?\n/g, ' ').replace(/\\\r?\n/g, ' ').replace(/`\r?\n/g, ' ');
  const words = [];
  let word = null;
  let i = 0;
  const add = (s) => (word = (word ?? '') + s);
  const escapes = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
      i++;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new Error('Unclosed quote in cURL command');
      add(src.slice(i + 1, end));
      i = end + 1;
    } else if (c === '$' && src[i + 1] === "'") {
      add('');
      for (i += 2; i < src.length && src[i] !== "'"; i++) {
        if (src[i] !== '\\') { add(src[i]); continue; }
        const n = src[++i];
        const hex = n === 'x' ? /^[0-9a-fA-F]{1,2}/.exec(src.slice(i + 1)) : n === 'u' ? /^[0-9a-fA-F]{1,4}/.exec(src.slice(i + 1)) : null;
        if (hex) { add(String.fromCharCode(parseInt(hex[0], 16))); i += hex[0].length; }
        else add(escapes[n] ?? `\\${n}`);
      }
      if (i >= src.length) throw new Error('Unclosed quote in cURL command');
      i++;
    } else if (c === '"') {
      add('');
      for (i++; i < src.length && src[i] !== '"'; i++) {
        if (src[i] === '\\' && '"\\$`'.includes(src[i + 1])) i++;
        add(src[i]);
      }
      if (i >= src.length) throw new Error('Unclosed quote in cURL command');
      i++;
    } else if (c === '\\') {
      add(src[i + 1] ?? '');
      i += 2;
    } else {
      add(c);
      i++;
    }
  }
  if (word !== null) words.push(word);
  return words;
}

export const looksLikeCurl = (text) => /^\s*(\$\s+)?curl(\.exe)?\s/i.test(text);

// Options that take a value which we read, and ones whose value we only need to skip.
const SHORT = { X: '--request', H: '--header', d: '--data', F: '--form', u: '--user', A: '--user-agent',
  e: '--referer', b: '--cookie', T: '--upload-file', m: '--max-time', o: '--output', x: '--proxy', w: '--write-out',
  c: '--cookie-jar', E: '--cert', K: '--config', r: '--range' };
const FLAGS = { G: '--get', I: '--head', k: '--insecure', L: '--location' };
const TAKES_VALUE = new Set([...Object.values(SHORT), '--data-raw', '--data-binary', '--data-ascii', '--data-urlencode',
  '--json', '--form-string', '--url', '--max-redirs', '--connect-timeout', '--oauth2-bearer', '--cacert', '--key',
  '--resolve', '--retry', '--cert-type', '--unix-socket', '--connect-to', '--interface', '--limit-rate']);
const IGNORED_VALUE = new Set(['--output', '--write-out', '--connect-timeout', '--retry', '--cookie-jar', '--limit-rate']);

export function parseCurl(text) {
  const words = tokenize(text.trim().replace(/^\$\s+/, ''));
  if (!/^curl(\.exe)?$/i.test(words.shift() || '')) throw new Error('Not a cURL command');

  const req = newRequest({ name: 'Imported from cURL' });
  req.settings.maxRedirects = 0; // curl does not follow redirects unless -L
  const warnings = [];
  const data = [];
  const forms = [];
  let url = '';
  let method = '';
  let get = false;
  let json = false;
  let follow = false;
  let maxRedirs = null;

  const header = (line) => {
    const m = /^([^:;]+)([:;])\s*([\s\S]*)$/.exec(line);
    if (m && (m[2] === ';' ? !m[3] : m[3])) req.headers.push(row(m[1].trim(), m[3]));
  };

  const apply = (name, value) => {
    switch (name) {
      case '--request': method = value.toUpperCase(); break;
      case '--header':
        if (value.startsWith('@')) warnings.push(`Headers file ${value.slice(1)} was not read`);
        else header(value);
        break;
      case '--data': case '--data-ascii': case '--data-binary':
        if (value.startsWith('@')) warnings.push(`File ${value.slice(1)} was not read; choose it in the Body tab`);
        else data.push(value);
        break;
      case '--data-raw': data.push(value); break;
      case '--json': json = true; data.push(value); break;
      case '--data-urlencode': {
        const m = /^([^=@]*)([=@])([\s\S]*)$/.exec(value);
        if (m && m[2] === '@') warnings.push(`File ${m[3]} was not read`);
        else if (m) data.push((m[1] ? `${m[1]}=` : '') + encodeURIComponent(m[3]));
        else data.push(encodeURIComponent(value));
        break;
      }
      case '--form': case '--form-string': {
        const eq = value.indexOf('=');
        const key = value.slice(0, eq);
        let v = value.slice(eq + 1);
        if (name === '--form' && /^[@<]/.test(v)) {
          warnings.push(`Choose the file for form field "${key}" again`);
          forms.push(row(key, '', { kind: 'file', file: null }));
        } else {
          if (name === '--form') v = v.replace(/;type=[^;]*$/, '').replace(/^"([\s\S]*)"$/, '$1');
          forms.push(row(key, v, { kind: 'text' }));
        }
        break;
      }
      case '--user': {
        const i = value.indexOf(':');
        Object.assign(req.auth, { type: 'basic', username: i < 0 ? value : value.slice(0, i), password: i < 0 ? '' : value.slice(i + 1) });
        break;
      }
      case '--oauth2-bearer': Object.assign(req.auth, { type: 'bearer', token: value }); break;
      case '--user-agent': req.headers.push(row('User-Agent', value)); break;
      case '--referer': req.headers.push(row('Referer', value)); break;
      case '--cookie':
        if (value.includes('=')) req.headers.push(row('Cookie', value));
        else warnings.push(`Cookie file ${value} was not read`);
        break;
      case '--url': url = value; break;
      case '--max-time': req.settings.timeout = Number(value) || 30; break;
      case '--max-redirs': maxRedirs = Math.max(0, Number(value) || 0); break;
      case '--upload-file':
        warnings.push(`Choose the file ${value} in the Body tab`);
        req.body.type = 'file';
        method ||= 'PUT';
        break;
      case '--get': get = true; break;
      case '--head': method ||= 'HEAD'; break;
      case '--insecure': req.settings.verifyTls = false; break;
      case '--location': follow = true; break;
      default:
        if (TAKES_VALUE.has(name) && !IGNORED_VALUE.has(name)) warnings.push(`Option ${name} is not supported`);
    }
  };

  let options = true;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (options && word === '--') options = false;
    else if (options && word.startsWith('--')) {
      const eq = word.indexOf('=');
      const name = eq < 0 ? word : word.slice(0, eq);
      apply(name, TAKES_VALUE.has(name) ? (eq < 0 ? words[++i] ?? '' : word.slice(eq + 1)) : '');
    } else if (options && word.startsWith('-') && word.length > 1) {
      for (let j = 1; j < word.length; j++) {
        const short = word[j];
        if (SHORT[short]) {
          apply(SHORT[short], word.slice(j + 1) || words[++i] || '');
          break;
        }
        if (FLAGS[short]) apply(FLAGS[short], '');
      }
    } else url = word;
  }
  if (!url) throw new Error('The cURL command has no URL');
  if (follow) req.settings.maxRedirects = maxRedirs ?? 10;

  if (get && data.length) url += (url.includes('?') ? '&' : '?') + data.join('&');
  req.url = url;
  req.params = paramsFromUrl(url);

  const typeHeader = () => req.headers.find((h) => h.key.toLowerCase() === 'content-type');
  if (forms.length) {
    req.body.type = 'multipart';
    req.body.multipart = forms;
    req.headers = req.headers.filter((h) => !(h.key.toLowerCase() === 'content-type' && /multipart/i.test(h.value)));
  } else if (data.length && !get) {
    const joined = data.join(json ? '' : '&');
    const type = typeHeader()?.value.toLowerCase() || '';
    if (json || type.includes('json') || (!type && /^\s*[[{]/.test(joined))) {
      req.body.type = 'json';
      req.body.json = joined;
      if (json && !req.headers.some((h) => h.key.toLowerCase() === 'accept')) req.headers.push(row('Accept', 'application/json'));
      // curl would label this as a form, so keep that if nothing says otherwise.
      if (!type && !json) req.headers.push(row('Content-Type', 'application/x-www-form-urlencoded'));
    } else if (type.includes('xml')) {
      Object.assign(req.body, { type: 'xml', xml: joined });
    } else if ((!type || type.includes('x-www-form-urlencoded')) && joined.split('&').every((p) => /^[^=\s{<]+=/.test(p))) {
      const decode = (s) => {
        try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; }
      };
      req.body.type = 'urlencoded';
      req.body.urlencoded = joined.split('&').map((p) => {
        const eq = p.indexOf('=');
        return row(decode(p.slice(0, eq)), decode(p.slice(eq + 1)));
      });
    } else {
      Object.assign(req.body, { type: 'text', text: joined });
      if (!type) req.headers.push(row('Content-Type', 'application/x-www-form-urlencoded'));
    }
  }

  const bearer = req.headers.find((h) => h.key.toLowerCase() === 'authorization' && /^bearer\s+/i.test(h.value));
  if (bearer) {
    Object.assign(req.auth, { type: 'bearer', token: bearer.value.replace(/^bearer\s+/i, '') });
    req.headers = req.headers.filter((h) => h !== bearer);
  }

  method ||= get ? 'GET' : forms.length || data.length ? 'POST' : 'GET';
  if (!METHODS.includes(method)) warnings.push(`Method ${method} is unusual`);
  req.method = method;
  return { request: req, warnings };
}

const shellName = (name) => name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?=\d)/, '_');

/** A command for bash/zsh or PowerShell. With hideSecrets, secret variables become shell variables. */
export function toCurl(request, vars, { hideSecrets = true, shell = 'bash' } = {}) {
  const secrets = [];
  const onSecret = hideSecrets
    ? (name) => {
        let i = secrets.indexOf(name);
        if (i < 0) i = secrets.push(name) - 1;
        return `__TERNSECRET${i}__`;
      }
    : undefined;
  const built = buildRequest(request, vars, { onSecret });
  const ps = shell === 'powershell';

  const literal = (s) => (ps ? `'${s.replace(/['‘’‚‛]/g, '$&$&')}'` : `'${s.replace(/'/g, `'\\''`)}'`);
  const q = (s) => {
    const parts = String(s).split(/__TERNSECRET(\d+)__/);
    if (parts.length === 1) return literal(parts[0]);
    if (ps) {
      // One double-quoted string, with everything but our variables escaped.
      return `"${parts.map((p, i) => (i % 2 ? `\${env:${shellName(secrets[p])}}` : p.replace(/[`$"“”„]/g, '`$&'))).join('')}"`;
    }
    return parts.map((p, i) => (i % 2 ? `"$${shellName(secrets[p])}"` : p ? literal(p) : '')).join('');
  };

  const args = [];
  const { method, body, basic, settings } = built;
  const hasBody = body.kind !== 'none';
  if (method === 'HEAD') args.push('--head');
  else if (method !== (hasBody ? 'POST' : 'GET')) args.push(`-X ${method}`);
  args.push(q(built.url));
  if (settings.maxRedirects > 0) {
    args.push('-L');
    if (settings.maxRedirects !== 10) args.push(`--max-redirs ${settings.maxRedirects}`);
  }
  if (!settings.verifyTls) args.push('-k');
  if (settings.timeout && settings.timeout !== 30000) args.push(`--max-time ${settings.timeout / 1000}`);
  if (basic) args.push(`-u ${q(`${basic.username}:${basic.password}`)}`);

  const headers = built.headers.filter(([k]) => !(basic && k.toLowerCase() === 'authorization'));
  const hasType = headers.some(([k]) => k.toLowerCase() === 'content-type');
  if ((body.kind === 'text' || body.kind === 'file') && !hasType && body.contentType) headers.push(['Content-Type', body.contentType]);
  for (const [k, v] of headers) args.push(`-H ${q(v === '' ? `${k};` : `${k}: ${v}`)}`);

  if (body.kind === 'text') args.push(`--data-raw ${q(body.text)}`);
  if (body.kind === 'urlencoded') {
    for (const [k, v] of body.fields) args.push(`--data-urlencode ${q(`${encodeURIComponent(k)}=${v}`)}`);
  }
  if (body.kind === 'file') args.push(`--data-binary ${q(`@${body.fileName || 'file'}`)}`);
  if (body.kind === 'multipart') {
    for (const p of body.parts) {
      args.push(p.fileId !== undefined ? `-F ${q(`${p.name}=@${p.fileName || 'file'}`)}` : `--form-string ${q(`${p.name}=${p.value}`)}`);
    }
  }
  const command = [ps ? 'curl.exe' : 'curl', ...args].join(ps ? ' `\n  ' : ' \\\n  ');
  return { command, secrets: secrets.map(shellName), missing: built.missing };
}
