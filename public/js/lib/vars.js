export const VAR_PATTERN = /\{\{([^{}]*)\}\}/g;

/** name -> {value, secret} for the enabled variables of an environment. */
export function varMap(environment) {
  const map = new Map();
  for (const v of environment?.variables || []) {
    if (v.enabled !== false && v.key) map.set(v.key, { value: String(v.value ?? ''), secret: !!v.secret });
  }
  return map;
}

/**
 * Replace {{name}} with its value. Unknown names stay as they are and are added to `missing`.
 * `onSecret(name)` may return a placeholder to use instead of a secret value.
 */
export function substitute(text, vars, { missing, onSecret } = {}, depth = 0) {
  return String(text ?? '').replace(VAR_PATTERN, (whole, raw) => {
    const name = raw.trim();
    const found = vars.get(name);
    if (!found) {
      missing?.add(name);
      return whole;
    }
    if (found.secret && onSecret) return onSecret(name);
    return depth < 5 ? substitute(found.value, vars, { missing, onSecret }, depth + 1) : found.value;
  });
}
