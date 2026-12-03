// A focused HCL2 (Terraform) reader. It does NOT evaluate HCL — it extracts the
// structure Backend Studio visualizes: top-level blocks (resource / data /
// variable / output / module / provider / locals), their labels, top-level
// attributes, and the references between them (for the dependency graph).
//
// The hard part is finding block boundaries correctly, so the scanner skips over
// strings (with `${…}` / `%{…}` interpolation that may nest quotes and braces),
// comments (`#`, `//`, `/* */`) and heredocs (`<<TAG` / `<<-TAG`) — anywhere a
// stray `{`/`}` could otherwise throw off brace counting. References are then
// matched by a gated scan (only addresses that resolve to a declared node count),
// so a `aws_vpc.main` mentioned in prose can't invent an edge.

export interface HclBlock {
  /** Block keyword: resource / data / variable / output / module / provider / locals / terraform / … */
  type: string;
  /** Quoted/bare labels after the keyword (e.g. ["aws_instance", "web"]). */
  labels: string[];
  /** Raw body text between the braces (used for attribute + reference extraction). */
  body: string;
}

const isIdentStart = (c: string) => /[A-Za-z_]/.test(c);

/** Skip from an opening `"` (at i) to just past the closing `"`, honoring `\"`
 *  escapes and `${…}` / `%{…}` interpolation (which can contain nested strings
 *  and braces — `"${join(",", x)}"`). Returns the index after the closing quote. */
function skipString(s: string, i: number): number {
  i++; // past opening quote
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === '"') return i + 1;
    if ((c === "$" || c === "%") && s[i + 1] === "{") {
      i = skipInterp(s, i + 2);
      continue;
    }
    i++;
  }
  return i; // unterminated
}

/** Skip a `${…}` / `%{…}` interpolation body from just-after-`{` to just-past the
 *  matching `}`, descending into nested strings and braces. */
function skipInterp(s: string, i: number): number {
  let depth = 1;
  while (i < s.length && depth > 0) {
    const c = s[i];
    if (c === '"') {
      i = skipString(s, i);
      continue;
    }
    if (c === "{") {
      depth++;
      i++;
      continue;
    }
    if (c === "}") {
      depth--;
      i++;
      continue;
    }
    i++;
  }
  return i;
}

/** Skip a comment starting at i (`#…`, `//…`, `/* … *​/`); returns i unchanged if
 *  there is no comment there. */
function skipComment(s: string, i: number): number {
  if (s[i] === "#" || (s[i] === "/" && s[i + 1] === "/")) {
    const nl = s.indexOf("\n", i);
    return nl === -1 ? s.length : nl;
  }
  if (s[i] === "/" && s[i + 1] === "*") {
    const end = s.indexOf("*/", i + 2);
    return end === -1 ? s.length : end + 2;
  }
  return i;
}

/** Skip a heredoc (`<<TAG` / `<<-TAG`) from the `<<` at i to the end of the
 *  terminator line. Returns i unchanged if it isn't actually a heredoc. */
function skipHeredoc(s: string, i: number): number {
  const m = /^<<-?([A-Za-z_][A-Za-z0-9_]*)/.exec(s.slice(i, i + 64));
  if (!m) return i;
  const tag = m[1];
  let j = s.indexOf("\n", i);
  if (j === -1) return s.length;
  const term = new RegExp(`^\\s*${tag}\\s*$`);
  while (j < s.length) {
    const nl = s.indexOf("\n", j + 1);
    const line = s.slice(j + 1, nl === -1 ? s.length : nl);
    if (term.test(line)) return nl === -1 ? s.length : nl;
    if (nl === -1) return s.length;
    j = nl;
  }
  return s.length;
}

/** From an opening `{` at i, return the index just past the matching `}`, skipping
 *  strings / comments / heredocs so their braces don't affect the depth count. */
function skipBraces(s: string, i: number): number {
  let depth = 0;
  while (i < s.length) {
    const c = s[i];
    const cm = skipComment(s, i);
    if (cm !== i) {
      i = cm;
      continue;
    }
    if (c === '"') {
      i = skipString(s, i);
      continue;
    }
    if (c === "<" && s[i + 1] === "<") {
      const h = skipHeredoc(s, i);
      if (h !== i) {
        i = h;
        continue;
      }
    }
    if (c === "{") {
      depth++;
      i++;
      continue;
    }
    if (c === "}") {
      depth--;
      i++;
      if (depth === 0) return i;
      continue;
    }
    i++;
  }
  return i;
}

/** Skip whitespace and comments from i; returns the next significant index. */
function skipTrivia(s: string, i: number): number {
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    const cm = skipComment(s, i);
    if (cm === i) return i;
    i = cm;
  }
}

const unquote = (v: string): string => (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"' ? v.slice(1, -1) : v);

/** Top-level blocks in an HCL document. Nested blocks stay inside `body`. */
export function scanBlocks(text: string): HclBlock[] {
  const blocks: HclBlock[] = [];
  let i = 0;
  while (i < text.length) {
    i = skipTrivia(text, i);
    if (i >= text.length) break;
    if (!isIdentStart(text[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++;
    const type = text.slice(i, j);
    i = j;
    // Labels: quoted strings or bare identifiers up to the opening brace.
    const labels: string[] = [];
    for (;;) {
      i = skipTrivia(text, i);
      if (i >= text.length || text[i] === "{") break;
      if (text[i] === '"') {
        const e = skipString(text, i);
        labels.push(unquote(text.slice(i, e)));
        i = e;
        continue;
      }
      if (isIdentStart(text[i])) {
        let k = i;
        while (k < text.length && /[A-Za-z0-9_]/.test(text[k])) k++;
        labels.push(text.slice(i, k));
        i = k;
        continue;
      }
      break; // unexpected token — not a block we understand
    }
    if (text[i] !== "{") continue;
    const bodyStart = i + 1;
    i = skipBraces(text, i);
    blocks.push({ type, labels, body: text.slice(bodyStart, i - 1) });
  }
  return blocks;
}

/** Read a value token from i: to the end of the line at bracket/brace/paren depth
 *  0, spanning strings / heredocs / multi-line collections. Returns the raw text. */
function readValue(s: string, i: number): { value: string; end: number } {
  const start = i;
  let depth = 0;
  while (i < s.length) {
    const c = s[i];
    const cm = skipComment(s, i);
    if (cm !== i) {
      if (depth === 0) break;
      i = cm;
      continue;
    }
    if (c === '"') {
      i = skipString(s, i);
      continue;
    }
    if (c === "<" && s[i + 1] === "<") {
      const h = skipHeredoc(s, i);
      if (h !== i) {
        i = h;
        continue;
      }
    }
    if (c === "[" || c === "{" || c === "(") {
      depth++;
      i++;
      continue;
    }
    if (c === "]" || c === "}" || c === ")") {
      if (depth === 0) break;
      depth--;
      i++;
      continue;
    }
    if (c === "\n" && depth === 0) break;
    i++;
  }
  return { value: s.slice(start, i).trim(), end: i };
}

/** Top-level `key = value` attributes of a block body (nested blocks skipped).
 *  Values are raw text; quoted scalars are unquoted. Used for variable/output/
 *  module metadata (type / default / description / value / source). */
export function topLevelAttrs(body: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  while (i < body.length) {
    i = skipTrivia(body, i);
    if (i >= body.length) break;
    if (!isIdentStart(body[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j < body.length && /[A-Za-z0-9_-]/.test(body[j])) j++;
    const key = body.slice(i, j);
    const after = skipTrivia(body, j);
    if (body[after] === "=") {
      const { value, end } = readValue(body, after + 1);
      attrs[key] = unquote(value);
      i = end;
    } else if (body[after] !== "{" && body.slice(j, after).includes("\n")) {
      // `key` alone on its line: neither an attribute nor a block header. The next
      // token starts a new line, so read on from there.
      i = after;
    } else if (body[after] === "{" || body[after] === '"' || isIdentStart(body[after] ?? "")) {
      // nested block: `key { … }` or `key "label" { … }` — skip its body. HCL puts
      // a block's `{` on the header line, so a line without one is neither a block
      // nor an attribute: skip past the whole line (not one character), which keeps
      // the scan linear in the size of the body.
      let k = after;
      while (k < body.length && body[k] !== "{") {
        if (body[k] === '"') {
          k = skipString(body, k);
          continue;
        }
        if (body[k] === "\n") break;
        k++;
      }
      i = body[k] === "{" ? skipBraces(body, k) : k;
    } else {
      i = after + 1;
    }
  }
  return attrs;
}

// Special reference prefixes that aren't resources. `var`/`local`/`module`/`each`/
// `count`/`path`/`self`/`terraform` are HCL builtins or input/module references.
const REF_RE =
  /\b(data\.[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*|module\.[A-Za-z_][A-Za-z0-9_]*|var\.[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*)/g;

/** Candidate reference addresses found anywhere in a body (resource `type.name`,
 *  `data.type.name`, `module.x`, `var.x`). The caller gates these against the set
 *  of declared node ids, so prose mentions don't become edges. */
export function extractRefs(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(REF_RE)) {
    const tok = m[1];
    if (tok.startsWith("data.")) {
      out.add(tok.split(".").slice(0, 3).join("."));
    } else if (tok.startsWith("module.")) {
      out.add(tok.split(".").slice(0, 2).join("."));
    } else if (tok.startsWith("var.")) {
      out.add(tok.split(".").slice(0, 2).join("."));
    } else {
      // resource ref: first two segments (type.name). Drop builtins.
      const [head] = tok.split(".");
      if (["local", "each", "count", "path", "self", "terraform"].includes(head)) continue;
      out.add(tok.split(".").slice(0, 2).join("."));
    }
  }
  return [...out];
}
