export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|token|secret|password|passwd|credential|authorization|cookie|private[_-]?key|x-api-key)/i;

const TEXT_SECRET_PATTERNS: readonly [RegExp, string][] = [
  // Authorization header schemes
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`],
  // Common provider API key prefixes
  [/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}/g, REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  // Key-value pairs in text / JSON / URLs
  [
    /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|authorization|x-api-key)["']?\s*[:=]\s*["']?)([^"'\s,&;]+)/gi,
    `$1${REDACTED}`,
  ],
];

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function sanitizeText(input: string): string {
  let out = input;
  for (const [pattern, replacement] of TEXT_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function sanitizeKeyValueRecord(
  record: Readonly<Record<string, string>> | undefined,
  options: { readonly maskAllValues?: boolean } = {},
): Record<string, string> | undefined {
  if (!record) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (options.maskAllValues || isSensitiveKey(key)) {
      out[key] = REDACTED;
    } else {
      out[key] = sanitizeText(String(value ?? ''));
    }
  }
  return out;
}

function sanitizeInternal(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return sanitizeText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeInternal(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      out[key] = val === undefined || val === null || val === '' ? val : REDACTED;
    } else if (
      (key === 'headers' || key === 'env') &&
      val &&
      typeof val === 'object' &&
      !Array.isArray(val)
    ) {
      const nested: Record<string, unknown> = {};
      for (const [nKey, nVal] of Object.entries(val as Record<string, unknown>)) {
        if (isSensitiveKey(nKey) || key === 'headers') {
          nested[nKey] =
            nVal === undefined || nVal === null || nVal === '' ? nVal : REDACTED;
        } else {
          nested[nKey] = sanitizeInternal(nVal, seen);
        }
      }
      out[key] = nested;
    } else {
      out[key] = sanitizeInternal(val, seen);
    }
  }
  return out;
}

/**
 * Deeply redacts sensitive keys (apiKey/token/secret/password/headers/etc.)
 * and secret-like substrings from arbitrary structured payloads.
 */
export function sanitizeValue<T>(value: T): T {
  return sanitizeInternal(value, new WeakSet<object>()) as T;
}
