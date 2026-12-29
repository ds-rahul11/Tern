import { jsonPath, parsePrecise } from './json.js';

/** Apply the Extract rules to a response. Returns [{variable, value} | {variable, error}]. */
export function runExtract(rules, response, bodyText) {
  let parsed;
  return (rules || []).filter((r) => r.enabled !== false && r.variable).map((rule) => {
    const variable = rule.variable.trim();
    try {
      let value;
      if (rule.source === 'status') value = response.status;
      else if (rule.source === 'header') {
        const name = rule.path.trim().toLowerCase();
        value = response.headers.find(([k]) => k.toLowerCase() === name)?.[1];
      } else if (rule.source === 'cookie') {
        value = response.cookies.findLast((c) => c.name === rule.path.trim())?.value;
      } else {
        parsed ??= { value: parsePrecise(bodyText) };
        value = jsonPath(parsed.value, rule.path);
      }
      if (value === undefined) return { variable, error: `nothing found at "${rule.path}"` };
      return { variable, value: typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value) };
    } catch (e) {
      return { variable, error: e instanceof SyntaxError ? 'the response is not JSON' : e.message };
    }
  });
}

export const looksSecret = (name) => /token|secret|passw|api[_-]?key|auth|session|cookie/i.test(name);
