// OpenAPI / Swagger spec adapter for the Routes area — a declared route source
// (vs file conventions and code-defined routers). The host finds and parses
// candidate spec files (JSON/YAML) and hands the document in; this maps
// paths × operations onto the shared Route model. Pure.

import type { Route } from "./routes.ts";

const OPERATIONS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** OpenAPI templating → shared display form: `{id}` → `:id`. */
function normalizePath(p: string): string {
  return (
    "/" +
    p
      .replace(/\{([^{}]+)\}/g, ":$1")
      .split("/")
      .filter(Boolean)
      .join("/")
  );
}

/** Routes declared by an OpenAPI 3 / Swagger 2 document, or null when the
 *  object isn't one (no version marker or no paths). Swagger 2's `basePath`
 *  prefixes every path; OpenAPI 3 `servers` URLs are not applied (they may be
 *  absolute URLs of other hosts — guessing a prefix from them would lie). */
export function openapiRoutes(doc: unknown, file: string): Route[] | null {
  if (!isObj(doc)) return null;
  const version = doc.openapi ?? doc.swagger;
  if (typeof version !== "string" || !isObj(doc.paths)) return null;
  const base = typeof doc.swagger === "string" && typeof doc.basePath === "string" ? doc.basePath : "";
  const out: Route[] = [];
  for (const [rawPath, item] of Object.entries(doc.paths)) {
    if (!isObj(item)) continue;
    const methods = OPERATIONS.filter((op) => isObj(item[op])).map((op) => op.toUpperCase());
    out.push({
      path: normalizePath(base + rawPath),
      kind: "api",
      file,
      methods,
      methodsKnown: true,
      warnings: [],
    });
  }
  return out;
}
