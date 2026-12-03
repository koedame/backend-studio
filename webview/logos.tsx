import { Database } from "lucide-react";

// Connection badge for the switcher: a brand-coloured monogram square for the
// database engine, with a small corner pill for the hosting provider (Neon,
// PlanetScale, AWS, …). These are original colour-coded marks (a quick visual
// cue), not the vendors' logos. Engine is keyed off the connection `kind`;
// provider is detected host-side (src/providers.ts) and passed in.

interface Spec {
  label: string;
  color: string;
  bg: string;
}

const ENGINE: Record<string, Spec> = {
  postgres: { label: "Pg", color: "#6fb1e0", bg: "#16263c" },
  mysql: { label: "My", color: "#8ecbe6", bg: "#122d39" },
  mariadb: { label: "Ma", color: "#c79b6e", bg: "#2f2417" },
  sqlite: { label: "Sl", color: "#74a9cc", bg: "#122636" },
  sqlserver: { label: "Ss", color: "#e07a7a", bg: "#331818" },
  oracle: { label: "Or", color: "#e76a6a", bg: "#331818" },
  mongodb: { label: "Mo", color: "#6fcb8e", bg: "#143324" },
  redis: { label: "Re", color: "#e0846a", bg: "#332014" },
  cockroach: { label: "Cr", color: "#a98df0", bg: "#1f1740" },
};

const PROVIDER: Record<string, Spec> = {
  neon: { label: "N", color: "#34e0ae", bg: "#0c2c24" },
  planetscale: { label: "PS", color: "#d8dce4", bg: "#26282f" },
  supabase: { label: "Sb", color: "#4ed39a", bg: "#0f3224" },
  aws: { label: "AWS", color: "#f0a24e", bg: "#332512" },
  gcp: { label: "GCP", color: "#6a9ff0", bg: "#142440" },
  azure: { label: "Az", color: "#4e9fe0", bg: "#122440" },
  cockroach: { label: "CR", color: "#a98df0", bg: "#1f1740" },
  timescale: { label: "TS", color: "#e0a84e", bg: "#332812" },
  render: { label: "Rn", color: "#6fd0dc", bg: "#123036" },
  railway: { label: "Rw", color: "#b89df0", bg: "#1f1740" },
  fly: { label: "Fly", color: "#a98df0", bg: "#1f1740" },
  digitalocean: { label: "DO", color: "#6a9ff0", bg: "#142440" },
  heroku: { label: "Hk", color: "#b89df0", bg: "#1f1740" },
};

/** Normalize a connection `kind` to an engine key. Defaults to postgres (the
 *  default kind) so an unspecified connection still shows a sensible badge. */
export function engineKey(kind?: string): string {
  const k = (kind ?? "").toLowerCase();
  if (k.includes("maria")) return "mariadb";
  if (k.includes("mysql")) return "mysql";
  if (k.includes("sqlite")) return "sqlite";
  if (k.includes("sql server") || k.includes("sqlserver") || k.includes("mssql")) return "sqlserver";
  if (k.includes("oracle")) return "oracle";
  if (k.includes("mongo")) return "mongodb";
  if (k.includes("redis")) return "redis";
  if (k.includes("cockroach")) return "cockroach";
  return "postgres";
}

/** Engine monogram + provider corner pill for one connection. */
export function ConnIcon({ kind, provider }: { kind?: string; provider?: string }) {
  const eng = ENGINE[engineKey(kind)];
  const prov = provider ? PROVIDER[provider] : undefined;
  return (
    <span className="conn-icon" title={[kind, provider].filter(Boolean).join(" · ")}>
      <span className="conn-engine" style={{ color: eng.color, background: eng.bg }}>
        {eng.label}
      </span>
      {prov && (
        <span className="conn-provider" style={{ color: prov.color, background: prov.bg }}>
          {prov.label}
        </span>
      )}
    </span>
  );
}

/** Fallback used where there's no specific connection (generic DB glyph). */
export function GenericDbIcon({ size = 14 }: { size?: number }) {
  return <Database size={size} />;
}
