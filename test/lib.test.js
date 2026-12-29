import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { newRequest, newFolder, row } from '../public/js/lib/model.js';
import { substitute, varMap } from '../public/js/lib/vars.js';
import { buildRequest, paramsFromUrl, urlFromParams } from '../public/js/lib/request.js';
import { parseCurl, toCurl, tokenize } from '../public/js/lib/curl.js';
import { prettyJson, jsonPath, parsePrecise } from '../public/js/lib/json.js';
import { runExtract } from '../public/js/lib/extract.js';
import { exportCollection, exportEnvironment, importCollection, importEnvironment } from '../public/js/lib/postman.js';

const env = (o) => varMap({ variables: Object.entries(o).map(([k, v]) => row(k, v, { secret: k === 'token' })) });

test('variables resolve, nest, and report what is missing', () => {
  const missing = new Set();
  assert.equal(substitute('{{ url }}/{{nope}}', env({ url: 'http://{{host}}', host: 'x' }), { missing }), 'http://x/{{nope}}');
  assert.deepEqual([...missing], ['nope']);
});

test('URL and params stay in step', () => {
  const params = paramsFromUrl('http://a/b?x=1&y#top', [row('off', '1', { enabled: false })]);
  assert.deepEqual(params.map((p) => [p.key, p.value, p.enabled]), [['x', '1', true], ['y', '', true], ['off', '1', false]]);
  assert.equal(urlFromParams('http://a/b?x=1&y#top', params), 'http://a/b?x=1&y#top');
  params[0].value = 'a&b';
  assert.equal(urlFromParams('http://a/b#top', params), 'http://a/b?x=a%26b&y#top');
});

test('build encodes the query, adds a scheme and applies auth', () => {
  const req = newRequest({ url: 'localhost:3000/p?q=a b&e=%20', auth: { type: 'bearer', token: '{{token}}' } });
  req.params = paramsFromUrl(req.url);
  const built = buildRequest(req, env({ token: 'abc' }));
  assert.equal(built.url, 'http://localhost:3000/p?q=a%20b&e=%20');
  assert.deepEqual(built.headers, [['Authorization', 'Bearer abc']]);
  req.auth = { type: 'apikey', key: 'k', value: 'v', in: 'query' };
  assert.match(buildRequest(req, env({})).url, /&k=v$/);
});

test('tokenizer handles quoting styles', () => {
  assert.deepEqual(tokenize(`curl 'a b' "c \\"d\\"" $'e\\nf' g\\ h \\\n -v`), ['curl', 'a b', 'c "d"', 'e\nf', 'g h', '-v']);
});

test('parses a browser-style cURL command', () => {
  const { request: r } = parseCurl(`curl 'https://api.test/x?a=1' -H 'Authorization: Bearer t0k' -H 'content-type: application/json' --data-raw '{"a":1}' --compressed -sk`);
  assert.equal(r.method, 'POST');
  assert.equal(r.auth.token, 't0k');
  assert.equal(r.body.type, 'json');
  assert.equal(r.body.json, '{"a":1}');
  assert.equal(r.settings.verifyTls, false);
  assert.equal(r.settings.maxRedirects, 0);
  assert.deepEqual(r.params.map((p) => p.key), ['a']);
});

test('parses form, multipart, -G and attached short options', () => {
  assert.deepEqual(parseCurl('curl -XPUT x.test -d a=1 -d b=%20').request.body.urlencoded.map((f) => f.value), ['1', ' ']);
  const m = parseCurl('curl x.test -F name=bo -F f=@a.png -uuser:pw -L');
  assert.equal(m.request.body.type, 'multipart');
  assert.equal(m.request.auth.password, 'pw');
  assert.equal(m.request.settings.maxRedirects, 10);
  assert.equal(m.warnings.length, 1);
  assert.equal(parseCurl('curl -G x.test --data-urlencode "q=a b"').request.url, 'x.test?q=a%20b');
});

test('Copy cURL hides secrets as shell variables that really expand', () => {
  const req = newRequest({ method: 'POST', url: 'http://h/x', headers: [row('X-T', "it's {{token}}!")] });
  req.body = { ...req.body, type: 'text', text: 'v={{token}} $HOME `x`' };
  const hidden = toCurl(req, env({ token: 's3cret' }));
  assert.ok(!hidden.command.includes('s3cret'));
  assert.deepEqual(hidden.secrets, ['token']);
  assert.ok(toCurl(req, env({ token: 's3cret' }), { hideSecrets: false }).command.includes('s3cret'));
  if (process.platform !== 'win32') {
    const out = execFileSync('sh', ['-c', `token=OK; curl() { printf '%s\\n' "$@"; }; ${hidden.command}`]).toString();
    assert.ok(out.includes("X-T: it's OK!"), out);
    assert.ok(out.includes('v=OK $HOME `x`'), out);
  }
  assert.match(toCurl(req, env({ token: 's' }), { shell: 'powershell' }).command, /\$\{env:token\}/);
});

test('cURL round trip', () => {
  const req = newRequest({ method: 'PATCH', url: 'http://h/x?a=1', headers: [row('X', 'y')], auth: { type: 'basic', username: 'u', password: 'p' } });
  req.params = paramsFromUrl(req.url);
  req.body = { ...req.body, type: 'json', json: '{"n": "a\'b"}' };
  const { request: back } = parseCurl(toCurl(req, env({})).command);
  assert.equal(back.method, 'PATCH');
  assert.equal(back.url, req.url);
  assert.equal(back.body.json, req.body.json);
  assert.equal(back.auth.username, 'u');
});

test('JSON keeps big numbers, and paths work', () => {
  assert.equal(prettyJson('{"id":12345678901234567890,"a":[],"s":"{,}"}'), '{\n  "id": 12345678901234567890,\n  "a": [],\n  "s": "{,}"\n}');
  assert.equal(parsePrecise('{"id":12345678901234567890}').id, '12345678901234567890');
  const v = { a: { 'b c': [1, 2] } };
  assert.equal(jsonPath(v, '$.a["b c"][-1]'), 2);
  assert.equal(jsonPath(v, 'a.b c.0'), 1);
  assert.equal(jsonPath(v, 'a.constructor'), undefined);
});

test('extract reads JSON, headers, cookies and status', () => {
  const response = { status: 201, headers: [['X-Id', '7']], cookies: [{ name: 's', value: 'c' }] };
  const rules = [['json', 'token'], ['header', 'x-id'], ['cookie', 's'], ['status', ''], ['json', 'nope']]
    .map(([source, path], i) => ({ source, path, variable: `v${i}` }));
  const out = runExtract(rules, response, '{"token":"t"}');
  assert.deepEqual(out.map((r) => r.value), ['t', '7', 'c', '201', undefined]);
  assert.ok(out[4].error);
});

test('Postman collection round trip, inherited auth, scripts warned', () => {
  const imported = importCollection({
    info: { name: 'C' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{t}}' }] },
    variable: [{ key: 't', value: '1' }],
    item: [{ name: 'F', item: [{ name: 'R', event: [{}], request: { method: 'POST', url: { raw: 'http://h/u/:id?a=1', variable: [{ key: 'id', value: '5' }] }, body: { mode: 'raw', raw: '{}', options: { raw: { language: 'json' } } } } }] }],
  });
  const r = imported.collection.items[0].items[0];
  assert.equal(r.url, 'http://h/u/5?a=1');
  assert.equal(r.auth.token, '{{t}}');
  assert.equal(imported.environment.variables[0].key, 't');
  assert.equal(imported.warnings.length, 1);
  r.extract = [{ source: 'status', path: '', variable: 's' }];
  const again = importCollection(JSON.parse(JSON.stringify(exportCollection(imported.collection)))).collection.items[0].items[0];
  for (const key of ['method', 'url', 'auth', 'body', 'params', 'extract', 'settings']) assert.deepEqual(again[key], r[key], key);
  assert.equal(exportCollection(newFolder('x')).item.length, 0);
});

test('secret values are never exported', () => {
  const out = exportEnvironment({ name: 'e', variables: [row('a', '1'), row('token', 'zzz', { secret: true })] });
  assert.ok(!JSON.stringify(out).includes('zzz'));
  assert.equal(importEnvironment(out).variables[1].secret, true);
});
