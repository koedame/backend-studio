// Client-exposure lint for the Variables screen: a var whose name carries a
// framework's public prefix (NEXT_PUBLIC_, VITE_, …) is statically inlined into
// the client bundle at build time — anyone can read it in the browser. Flag the
// ones whose name or value looks like a server secret. Pure; the host detects
// which frameworks are declared (src/frameworks.ts) and sends their prefixes.

export interface ClientPrefix {
  framework: string;
  prefix: string;
}

export interface EnvLintVar {
  key: string;
  value: string;
}

export interface PublicEnvWarning {
  key: string;
  framework: string;
  prefix: string;
  /** What looked secret: the variable name or the value shape. */
  reason: "name" | "value";
}

// Name fragments that mark a server secret. Deliberately conservative: DSN
// (Sentry) and PUBLISHABLE/ANON keys are designed for the client, so they're
// not listed.
const SECRET_NAME =
  /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|API_KEY|APIKEY|ACCESS_KEY|SERVICE_ROLE|CREDENTIAL|SIGNING_KEY|MASTER_KEY)/i;

// Value shapes that are server secrets by construction (provider-issued secret
// key prefixes, private key blocks, URLs embedding a password). Client-legit
// shapes (Google AIza keys, Supabase anon JWTs, Stripe pk_) are deliberately
// NOT matched — flagging those would be noise.
const SECRET_VALUES: RegExp[] = [
  /^sk_(live|test)_/, // Stripe secret key (pk_ is the publishable one)
  /^rk_(live|test)_/, // Stripe restricted key
  /^(ghp|gho|ghu|ghs|ghr)_(?:[A-Za-z0-9_-]|\.(?=[A-Za-z0-9_-])){20,}/, // GitHub tokens (legacy and JWT-shaped installation tokens)
  /^github_pat_/, // GitHub fine-grained PAT
  /^xox[abprs]-/, // Slack tokens
  /^(AKIA|ASIA)[A-Z0-9]{12,}/, // AWS access key id
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, // PEM private key
  /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/, // URL with userinfo password (postgres://u:p@…)
];

/** Warnings for one file's vars against the detected client prefixes. */
export function lintPublicEnv(vars: EnvLintVar[], prefixes: ClientPrefix[]): PublicEnvWarning[] {
  const out: PublicEnvWarning[] = [];
  for (const v of vars) {
    for (const p of prefixes) {
      if (!v.key.startsWith(p.prefix)) continue;
      const rest = v.key.slice(p.prefix.length);
      if (SECRET_NAME.test(rest)) {
        out.push({ key: v.key, framework: p.framework, prefix: p.prefix, reason: "name" });
      } else if (SECRET_VALUES.some((re) => re.test(v.value))) {
        out.push({ key: v.key, framework: p.framework, prefix: p.prefix, reason: "value" });
      }
      break; // first matching prefix owns the var (prefixes are deduped anyway)
    }
  }
  return out;
}

/** Human framework name for warning text (not locale-dependent). */
export const FRAMEWORK_LABEL: Record<string, string> = {
  next: "Next.js",
  sveltekit: "SvelteKit",
  nuxt: "Nuxt",
  astro: "Astro",
  remix: "Remix",
  "react-router": "React Router",
  vite: "Vite",
  cra: "Create React App",
  gatsby: "Gatsby",
  expo: "Expo",
  "vue-cli": "Vue CLI",
};
