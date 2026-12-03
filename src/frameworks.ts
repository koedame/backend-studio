// Web-framework detection from npm manifest dependencies. Shared by the Routes
// area (which file-convention router to scan) and the Variables screen's
// client-exposure lint (which env prefix the bundler inlines into client code).
// Detection is honest: a framework is reported only when its package is actually
// declared in a manifest — never guessed from directory names alone.

export type FrameworkId =
  | "next"
  | "sveltekit"
  | "nuxt"
  | "astro"
  | "remix"
  | "react-router"
  | "hono"
  | "vite"
  | "cra"
  | "gatsby"
  | "expo"
  | "vue-cli";

/** Dependency names (regular or dev) that mark each framework. */
const FRAMEWORK_PACKAGES: Array<[FrameworkId, string[]]> = [
  ["next", ["next"]],
  ["sveltekit", ["@sveltejs/kit"]],
  ["nuxt", ["nuxt", "nuxt3"]],
  ["astro", ["astro"]],
  ["remix", ["@remix-run/react", "@remix-run/node", "@remix-run/serve"]],
  ["react-router", ["@react-router/dev"]],
  ["hono", ["hono"]],
  ["vite", ["vite"]],
  ["cra", ["react-scripts"]],
  ["gatsby", ["gatsby"]],
  ["expo", ["expo"]],
  ["vue-cli", ["@vue/cli-service"]],
];

/** Frameworks declared by a set of dependency names, in table order. */
export function detectFrameworks(depNames: Iterable<string>): FrameworkId[] {
  const names = new Set(depNames);
  const out: FrameworkId[] = [];
  for (const [id, pkgs] of FRAMEWORK_PACKAGES) {
    if (pkgs.some((p) => names.has(p))) out.push(id);
  }
  return out;
}

/** Env-var prefix each framework's build statically inlines into the client
 *  bundle. Anything with this prefix ships to the browser, readable by anyone.
 *  (SvelteKit's prefix is configurable via `kit.env.publicPrefix`; the default
 *  is linted.) Frameworks without a public-prefix convention are absent. */
export const CLIENT_ENV_PREFIXES: Partial<Record<FrameworkId, string>> = {
  next: "NEXT_PUBLIC_",
  sveltekit: "PUBLIC_",
  nuxt: "NUXT_PUBLIC_",
  astro: "PUBLIC_",
  vite: "VITE_",
  cra: "REACT_APP_",
  gatsby: "GATSBY_",
  expo: "EXPO_PUBLIC_",
  "vue-cli": "VUE_APP_",
};

export interface ClientPrefix {
  framework: FrameworkId;
  prefix: string;
}

/** Client-exposed prefixes for the detected frameworks, deduped by prefix (e.g.
 *  SvelteKit + Astro both use PUBLIC_ — one entry wins, first in table order). */
export function clientPrefixes(frameworks: FrameworkId[]): ClientPrefix[] {
  const seen = new Set<string>();
  const out: ClientPrefix[] = [];
  for (const fw of frameworks) {
    const prefix = CLIENT_ENV_PREFIXES[fw];
    if (!prefix || seen.has(prefix)) continue;
    seen.add(prefix);
    out.push({ framework: fw, prefix });
  }
  return out;
}
