// Pure derivation of which attribute badges a role shows, kept out of the React
// component so the "what privileges are surfaced" spec is unit tested.

export interface DbRole {
  name: string;
  superuser: boolean;
  canLogin: boolean;
  createDb: boolean;
  createRole: boolean;
  replication: boolean;
  connLimit: number;
  validUntil: string;
  memberOf: string[];
}

/** `tone` maps to a semantic color: superuser is `danger` because it's the most
 *  powerful (and risky) attribute; capability grants are `warn`. */
export interface RoleAttr {
  key: string;
  tone: "danger" | "warn" | "info" | "muted";
}

/** Badges for a role: a login indicator first (group roles can't log in), then
 *  each granted capability. Order is stable so the table reads consistently. */
export function roleAttributes(r: DbRole): RoleAttr[] {
  const attrs: RoleAttr[] = [r.canLogin ? { key: "login", tone: "info" } : { key: "noLogin", tone: "muted" }];
  if (r.superuser) attrs.push({ key: "superuser", tone: "danger" });
  if (r.createDb) attrs.push({ key: "createDb", tone: "warn" });
  if (r.createRole) attrs.push({ key: "createRole", tone: "warn" });
  if (r.replication) attrs.push({ key: "replication", tone: "info" });
  return attrs;
}
