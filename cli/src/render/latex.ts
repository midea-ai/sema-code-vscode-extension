/**
 * Pure LaTeX-to-Unicode terminal math renderer (D1-04).
 * Converts common LaTeX symbols, fractions, roots, and super/subscripts into
 * readable terminal text without DOM/KaTeX dependencies.
 */

const GREEK_MAP: Readonly<Record<string, string>> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const SYMBOL_MAP: Readonly<Record<string, string>> = {
  pm: '±',
  mp: '∓',
  times: '×',
  div: '÷',
  cdot: '·',
  cdots: '⋯',
  ldots: '…',
  dots: '…',
  vdots: '⋮',
  ddots: '⋱',
  ast: '∗',
  star: '⋆',
  circ: '∘',
  bullet: '•',
  oplus: '⊕',
  otimes: '⊗',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  propto: '∝',
  ll: '≪',
  gg: '≫',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  sum: '∑',
  prod: '∏',
  coprod: '∐',
  int: '∫',
  iint: '∬',
  iiint: '∭',
  oint: '∮',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  setminus: '∖',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  lnot: '¬',
  land: '∧',
  wedge: '∧',
  lor: '∨',
  vee: '∨',
  therefore: '∴',
  because: '∵',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  gets: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  implies: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  iff: '⇔',
  mapsto: '↦',
  uparrow: '↑',
  downarrow: '↓',
  angle: '∠',
  degree: '°',
  perp: '⊥',
  parallel: '∥',
  triangle: '△',
  lfloor: '⌊',
  rfloor: '⌋',
  lceil: '⌈',
  rceil: '⌉',
  langle: '⟨',
  rangle: '⟩',
  hbar: 'ℏ',
  ell: 'ℓ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ',
};

const BLACKBOARD_MAP: Readonly<Record<string, string>> = {
  R: 'ℝ',
  N: 'ℕ',
  Z: 'ℤ',
  Q: 'ℚ',
  C: 'ℂ',
  P: 'ℙ',
  E: '𝔼',
};

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  a: 'ᵃ',
  b: 'ᵇ',
  c: 'ᶜ',
  d: 'ᵈ',
  e: 'ᵉ',
  f: 'ᶠ',
  g: 'ᵍ',
  h: 'ʰ',
  j: 'ʲ',
  k: 'ᵏ',
  l: 'ˡ',
  m: 'ᵐ',
  o: 'ᵒ',
  p: 'ᵖ',
  r: 'ʳ',
  s: 'ˢ',
  t: 'ᵗ',
  u: 'ᵘ',
  v: 'ᵛ',
  w: 'ʷ',
  x: 'ˣ',
  y: 'ʸ',
  z: 'ᶻ',
  T: 'ᵀ',
  '*': '⁎',
};

const SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  h: 'ₕ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  u: 'ᵤ',
  v: 'ᵥ',
  x: 'ₓ',
};

const SIZING_COMMANDS = new Set([
  'left',
  'right',
  'big',
  'Big',
  'bigg',
  'Bigg',
  'bigl',
  'bigr',
  'Bigl',
  'Bigr',
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'limits',
  'nolimits',
]);

const UNWRAP_TEXT_COMMANDS = new Set([
  'text',
  'textrm',
  'textbf',
  'textit',
  'mathrm',
  'mathbf',
  'mathit',
  'mathsf',
  'mathtt',
  'mathcal',
  'mathfrak',
  'operatorname',
  'boldsymbol',
  'bm',
  'hat',
  'bar',
  'vec',
  'tilde',
  'overline',
  'underline',
]);

function readBracedGroup(
  src: string,
  startIdx: number,
): { content: string; endIdx: number } | null {
  let i = startIdx;
  while (i < src.length && src[i] === ' ') i++;
  if (i >= src.length || src[i] !== '{') return null;
  let depth = 0;
  const start = i + 1;
  for (; i < src.length; i++) {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 1;
      continue;
    }
    if (src[i] === '{') {
      depth += 1;
    } else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return { content: src.slice(start, i), endIdx: i + 1 };
      }
    }
  }
  return null;
}

function readBracketGroup(
  src: string,
  startIdx: number,
): { content: string; endIdx: number } | null {
  let i = startIdx;
  while (i < src.length && src[i] === ' ') i++;
  if (i >= src.length || src[i] !== '[') return null;
  const close = src.indexOf(']', i + 1);
  if (close < 0) return null;
  return { content: src.slice(i + 1, close), endIdx: close + 1 };
}

function needsFractionParens(s: string): boolean {
  const trimmed = s.trim();
  if (trimmed.length <= 1) return false;
  // Single identifier or number doesn't need parens
  if (/^[A-Za-z0-9α-ωΑ-Ω.]+$/.test(trimmed)) return false;
  return true;
}

function convertScripts(
  src: string,
  marker: '^' | '_',
  map: Readonly<Record<string, string>>,
): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    if (src[i] !== marker) {
      out += src[i];
      i += 1;
      continue;
    }
    // Check braced group: ^{...} or _{...}
    if (i + 1 < src.length && src[i + 1] === '{') {
      const grp = readBracedGroup(src, i + 1);
      if (grp) {
        const inner = renderLatexToUnicode(grp.content).trim();
        const mapped = mapAllChars(inner, map);
        if (mapped !== null) {
          out += mapped;
        } else {
          out += inner.length === 1 ? `${marker}${inner}` : `${marker}(${inner})`;
        }
        i = grp.endIdx;
        continue;
      }
    }
    // Single character after ^ or _
    if (i + 1 < src.length) {
      const ch = src[i + 1];
      const mapped = map[ch];
      if (mapped !== undefined) {
        out += mapped;
      } else {
        out += `${marker}${ch}`;
      }
      i += 2;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

function mapAllChars(
  text: string,
  map: Readonly<Record<string, string>>,
): string | null {
  if (!text) return '';
  let result = '';
  for (const ch of text) {
    if (ch === ' ') continue;
    const mapped = map[ch];
    if (mapped === undefined) return null;
    result += mapped;
  }
  return result;
}

/**
 * Converts a LaTeX math expression (without surrounding `$` / `$$`) into
 * readable Unicode terminal text.
 */
export function renderLatexToUnicode(expr: string): string {
  let s = expr.trim();
  if (!s) return '';

  // Handle common degree shorthand ^\circ before general command expansion
  s = s.replace(/\^\s*\\circ\b/g, '°');

  // Expand structural commands (\frac, \sqrt, \mathbb, \text, etc.)
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '\\') {
      out += s[i];
      i += 1;
      continue;
    }

    // Escaped punctuation or spacing commands
    if (i + 1 < s.length && !/[A-Za-z]/.test(s[i + 1])) {
      const next = s[i + 1];
      if (next === ',' || next === ';' || next === ':' || next === ' ') {
        out += ' ';
      } else if (next === '!') {
        // Negative thin space -> omit
      } else if (next === '\\') {
        out += '; ';
      } else {
        out += next;
      }
      i += 2;
      continue;
    }

    // Read command name
    let end = i + 1;
    while (end < s.length && /[A-Za-z]/.test(s[end])) end += 1;
    const cmd = s.slice(i + 1, end);

    if (cmd === 'quad') {
      out += ' ';
      i = end;
      continue;
    }
    if (cmd === 'qquad') {
      out += '  ';
      i = end;
      continue;
    }
    if (SIZING_COMMANDS.has(cmd)) {
      i = end;
      continue;
    }

    if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
      const num = readBracedGroup(s, end);
      if (num) {
        const den = readBracedGroup(s, num.endIdx);
        if (den) {
          const nStr = renderLatexToUnicode(num.content);
          const dStr = renderLatexToUnicode(den.content);
          const nOut = needsFractionParens(nStr) ? `(${nStr})` : nStr;
          const dOut = needsFractionParens(dStr) ? `(${dStr})` : dStr;
          out += `${nOut}/${dOut}`;
          i = den.endIdx;
          continue;
        }
      }
    }

    if (cmd === 'sqrt') {
      const degree = readBracketGroup(s, end);
      const bodyStart = degree ? degree.endIdx : end;
      const body = readBracedGroup(s, bodyStart);
      if (body) {
        const inner = renderLatexToUnicode(body.content);
        const bodyText = inner.length === 1 ? inner : `(${inner})`;
        if (degree) {
          const degText = renderLatexToUnicode(degree.content).trim();
          if (degText === '3') {
            out += `∛${bodyText}`;
          } else if (degText === '4') {
            out += `∜${bodyText}`;
          } else {
            const supDeg = mapAllChars(degText, SUPERSCRIPT_MAP) ?? degText;
            out += `${supDeg}√${bodyText}`;
          }
        } else {
          out += `√${bodyText}`;
        }
        i = body.endIdx;
        continue;
      }
    }

    if (cmd === 'mathbb') {
      const grp = readBracedGroup(s, end);
      if (grp) {
        const key = grp.content.trim();
        out += BLACKBOARD_MAP[key] ?? renderLatexToUnicode(key);
        i = grp.endIdx;
        continue;
      }
    }

    if (UNWRAP_TEXT_COMMANDS.has(cmd)) {
      const grp = readBracedGroup(s, end);
      if (grp) {
        out += cmd === 'text' || cmd === 'textrm' || cmd === 'textbf'
          ? grp.content
          : renderLatexToUnicode(grp.content);
        i = grp.endIdx;
        continue;
      }
    }

    if (GREEK_MAP[cmd] !== undefined) {
      out += GREEK_MAP[cmd];
      i = end;
      continue;
    }

    if (SYMBOL_MAP[cmd] !== undefined) {
      out += SYMBOL_MAP[cmd];
      i = end;
      continue;
    }

    // Common named math functions (\sin, \cos, \log, \lim, \max, \min, etc.)
    out += cmd;
    i = end;
  }

  // Convert superscripts and subscripts after commands are resolved
  out = convertScripts(out, '^', SUPERSCRIPT_MAP);
  out = convertScripts(out, '_', SUBSCRIPT_MAP);

  // Clean up remaining non-escaped grouping braces and normalize spacing
  out = out.replace(/[ \t]{2,}/g, ' ').trim();
  return out;
}
