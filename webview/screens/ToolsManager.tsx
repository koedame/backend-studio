import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Database,
  Container,
  Package,
  GitBranch,
  CalendarClock,
  Cloud,
  Layers,
  Route,
  Languages,
  Bot,
  ArrowLeft,
  Wand2,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import type { Area } from "../screens";
import { request } from "../bridge";
import { getConfig } from "../config";
import { t, areaLabel } from "../i18n";
import { Field, SelectField, type VarGroup } from "../ui";
import { ConnIcon } from "../logos";

type Step =
  | "home"
  | "database"
  | "container"
  | "packages"
  | "cicd"
  | "schedule"
  | "platform"
  | "iac"
  | "routes"
  | "i18n"
  | "agent";
type EnableTool = "packages" | "cicd" | "schedule" | "platform" | "iac" | "routes" | "i18n" | "agent";

// File-backed tools that need no configuration: "adding" them just enables the
// tool (a slot in `tools`); they discover their data from project files. The
// confirm step reuses the tool's own list channel to show what was detected.
const ENABLE_TOOLS: Record<
  EnableTool,
  {
    icon: LucideIcon;
    color: string;
    channel: string;
    count: (r: unknown) => number;
  }
> = {
  packages: {
    icon: Package,
    color: "purple",
    channel: "packages.list",
    count: (r) => (r as { manifests?: unknown[] })?.manifests?.length ?? 0,
  },
  cicd: {
    icon: GitBranch,
    color: "slate",
    channel: "cicd.list",
    count: (r) => (r as { workflows?: unknown[] })?.workflows?.length ?? 0,
  },
  schedule: {
    icon: CalendarClock,
    color: "teal",
    channel: "schedule.list",
    count: (r) => (r as { jobs?: unknown[] })?.jobs?.length ?? 0,
  },
  platform: {
    icon: Cloud,
    color: "blue",
    channel: "platform.list",
    count: (r) => (r as { configs?: unknown[] })?.configs?.length ?? 0,
  },
  iac: {
    icon: Layers,
    color: "purple",
    channel: "iac.list",
    count: (r) => (r as { stacks?: unknown[] })?.stacks?.length ?? 0,
  },
  routes: {
    icon: Route,
    color: "green",
    channel: "routes.list",
    count: (r) => (r as { routers?: unknown[] })?.routers?.length ?? 0,
  },
  i18n: {
    icon: Languages,
    color: "teal",
    channel: "i18n.list",
    count: (r) => (r as { catalogs?: unknown[] })?.catalogs?.length ?? 0,
  },
  agent: {
    icon: Bot,
    color: "orange",
    channel: "agent.config",
    count: (r) => {
      const c = r as { hooks?: unknown[]; extensions?: unknown[] };
      return (c?.hooks?.length ?? 0) + (c?.extensions?.length ?? 0);
    },
  },
};
const KINDS = ["PostgreSQL", "MySQL", "MariaDB", "SQLite", "SQL Server"];
// Default port per server engine; SQLite has none (it's a file).
const DEFAULT_PORT: Record<string, string> = {
  PostgreSQL: "5432",
  MySQL: "3306",
  MariaDB: "3306",
  "SQL Server": "1433",
};

/** The Tools screen: manage which tools the project shows. The landing lists the
 *  active tools (each removable) and an Add picker. Adding writes the tool into
 *  .backend.yml (the only path that creates the file); removing drops it and its
 *  config. The file watcher reloads the webview either way. */
export function ToolsManager({ areas }: { areas: Area[] }) {
  const [step, setStep] = useState<Step>("home");
  const title = step === "home" ? "tool.manage.title" : `tool.${step}.title`;
  return (
    <div className="workbench">
      <div className="topbar">
        {step !== "home" && (
          <button type="button" className="add-back" onClick={() => setStep("home")}>
            <ArrowLeft size={14} /> {t("tool.back")}
          </button>
        )}
        <span className="title">{t(title)}</span>
      </div>
      <div className="body">
        <main className="main">
          {step === "home" && <ToolsHome areas={areas} onAdd={setStep} />}
          {step === "database" && <DatabaseForm />}
          {step === "container" && <ContainerForm />}
          {(step === "packages" ||
            step === "cicd" ||
            step === "schedule" ||
            step === "platform" ||
            step === "iac" ||
            step === "routes" ||
            step === "i18n" ||
            step === "agent") && <EnableToolForm tool={step} />}
        </main>
      </div>
    </div>
  );
}

/** What removing a tool would delete from .backend.yml — built from the (public)
 *  config so the confirm step names it ("removes Database and its 2 connections").
 *  File-backed tools (packages, cicd) have no config, so the list is empty. */
function removalSummary(toolId: string, config: BackendConfig): string[] {
  if (toolId === "database") {
    const conns = config.database?.connections ?? [];
    const out: string[] = [];
    if (conns.length)
      out.push(t("tool.remove.connections", { n: conns.length, names: conns.map((c) => c.name).join(", ") }));
    if (config.database?.migrations?.dir)
      out.push(t("tool.remove.migrations", { tool: config.database.migrations.tool || "—" }));
    return out;
  }
  if (toolId === "containers" && config.containers?.compose) {
    return [t("tool.remove.compose", { path: config.containers.compose })];
  }
  return [];
}

function ToolsHome({ areas, onAdd }: { areas: Area[]; onAdd: (s: Step) => void }) {
  const config = getConfig();
  // Variables (env) is always-on and foundational, so it's not listed as removable.
  const removable = areas.filter((a) => a.id !== "env");
  const [confirm, setConfirm] = useState<string | null>(null);
  // Per-connection removal (database tool) — config-driven, so it works even when
  // a connection is unreachable (unlike the Connection tab, which needs db.info).
  const [confirmConn, setConfirmConn] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const remove = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      await request("tool.remove", { tool: id });
      // success: the host wrote .backend.yml; the file watcher reloads the webview.
    } catch (e) {
      setError(String(e));
      setBusy(false);
      setConfirm(null);
    }
  };

  const removeConn = async (name: string) => {
    setBusy(true);
    setError("");
    try {
      await request("tool.removeConnection", { name });
      // success: the host wrote .backend.yml; the file watcher reloads the webview.
    } catch (e) {
      setError(String(e));
      setBusy(false);
      setConfirmConn(null);
    }
  };

  if (confirm) {
    const area = removable.find((a) => a.id === confirm);
    if (area) {
      return (
        <ConfirmRemove
          area={area}
          lines={removalSummary(confirm, config)}
          busy={busy}
          error={error}
          onCancel={() => {
            setConfirm(null);
            setError("");
          }}
          onConfirm={() => remove(confirm)}
        />
      );
    }
  }

  return (
    <div className="tools-home">
      <section className="tools-section">
        <h3 className="tools-section-head">{t("tool.active")}</h3>
        {removable.length === 0 ? (
          <p className="tools-active-empty">{t("tool.active.empty")}</p>
        ) : (
          <div className="tool-rows">
            {removable.map((a) => {
              const Icon = a.icon;
              const meta = removalSummary(a.id, config)[0];
              // Database with several connections: list each so one can be removed
              // on its own (the row's Remove still drops the whole tool).
              const conns = a.id === "database" ? (config.database?.connections ?? []) : [];
              return (
                <div key={a.id}>
                  <div className="tool-row" data-tool={a.id}>
                    <Icon size={16} color={`var(--${a.color})`} />
                    <span className="tool-row-name">{areaLabel(a.id)}</span>
                    {meta && <span className="tool-row-meta">{meta}</span>}
                    <button type="button" className="tool-remove" onClick={() => setConfirm(a.id)}>
                      <Trash2 size={13} /> {t("tool.remove")}
                    </button>
                  </div>
                  {conns.length >= 2 && (
                    <div className="tool-conn-list">
                      {conns.map((c) => (
                        <ConnRow
                          key={c.name}
                          conn={c}
                          busy={busy}
                          confirming={confirmConn === c.name}
                          onAsk={() => {
                            setConfirmConn(c.name);
                            setError("");
                          }}
                          onCancel={() => setConfirmConn(null)}
                          onConfirm={() => removeConn(c.name)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <p className="tools-active-note">{t("tool.alwaysOn")}</p>
      </section>
      <section className="tools-section">
        <h3 className="tools-section-head">{t("tool.addHeading")}</h3>
        <Picker onPick={onAdd} />
      </section>
    </div>
  );
}

/** One database connection in the Tools list, with its own delete (inline
 *  confirm). Removing the named connection leaves the others; the host removes the
 *  whole Database tool only if it was the last one. */
function ConnRow({
  conn,
  busy,
  confirming,
  onAsk,
  onCancel,
  onConfirm,
}: {
  conn: { name: string; kind?: string; provider?: string };
  busy: boolean;
  confirming: boolean;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="tool-conn-row" data-conn={conn.name}>
      <ConnIcon kind={conn.kind} provider={conn.provider} />
      <span className="tool-conn-name">{conn.name || "—"}</span>
      {confirming ? (
        <span className="tool-conn-confirm">
          <span className="tool-conn-msg">{t("conn.delete.confirm", { name: conn.name })}</span>
          <button type="button" className="btn-danger" disabled={busy} onClick={onConfirm}>
            {t("tool.remove")}
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>
            {t("tool.cancel")}
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="tool-conn-del"
          data-del-conn={conn.name}
          title={t("conn.delete")}
          onClick={onAsk}
        >
          <Trash2 size={12} />
        </button>
      )}
    </div>
  );
}

function ConfirmRemove({
  area,
  lines,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  area: Area;
  lines: string[];
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const Icon = area.icon;
  return (
    <div className="tool-confirm" data-confirm={area.id}>
      <div className="tool-confirm-head">
        <span className="tool-confirm-icon">
          <TriangleAlert size={18} />
        </span>
        <h3>{t("tool.remove.confirm", { name: areaLabel(area.id) })}</h3>
      </div>
      <p className="tool-confirm-lead">{t("tool.remove.lead")}</p>
      <div className="tool-confirm-card">
        <div className="tool-confirm-tool">
          <Icon size={15} color={`var(--${area.color})`} /> {areaLabel(area.id)}
        </div>
        {lines.length > 0 && (
          <ul className="tool-confirm-lines">
            {lines.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        )}
      </div>
      {error && <div className="add-error">{error}</div>}
      <div className="add-actions">
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          {t("tool.cancel")}
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>
          {t("tool.remove")}
        </button>
      </div>
    </div>
  );
}

function Picker({ onPick }: { onPick: (s: Step) => void }) {
  return (
    <div className="add-picker">
      <button type="button" className="add-card" data-pick="database" onClick={() => onPick("database")}>
        <Database size={28} color="var(--blue)" />
        <span className="add-card-title">{t("tool.database.title")}</span>
        <span className="add-card-desc">{t("tool.database.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="container" onClick={() => onPick("container")}>
        <Container size={28} color="var(--orange)" />
        <span className="add-card-title">{t("tool.container.title")}</span>
        <span className="add-card-desc">{t("tool.container.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="packages" onClick={() => onPick("packages")}>
        <Package size={28} color="var(--purple)" />
        <span className="add-card-title">{t("tool.packages.title")}</span>
        <span className="add-card-desc">{t("tool.packages.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="cicd" onClick={() => onPick("cicd")}>
        <GitBranch size={28} color="var(--slate)" />
        <span className="add-card-title">{t("tool.cicd.title")}</span>
        <span className="add-card-desc">{t("tool.cicd.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="schedule" onClick={() => onPick("schedule")}>
        <CalendarClock size={28} color="var(--teal)" />
        <span className="add-card-title">{t("tool.schedule.title")}</span>
        <span className="add-card-desc">{t("tool.schedule.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="platform" onClick={() => onPick("platform")}>
        <Cloud size={28} color="var(--blue)" />
        <span className="add-card-title">{t("tool.platform.title")}</span>
        <span className="add-card-desc">{t("tool.platform.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="iac" onClick={() => onPick("iac")}>
        <Layers size={28} color="var(--purple)" />
        <span className="add-card-title">{t("tool.iac.title")}</span>
        <span className="add-card-desc">{t("tool.iac.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="routes" onClick={() => onPick("routes")}>
        <Route size={28} color="var(--green)" />
        <span className="add-card-title">{t("tool.routes.title")}</span>
        <span className="add-card-desc">{t("tool.routes.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="i18n" onClick={() => onPick("i18n")}>
        <Languages size={28} color="var(--teal)" />
        <span className="add-card-title">{t("tool.i18n.title")}</span>
        <span className="add-card-desc">{t("tool.i18n.desc")}</span>
      </button>
      <button type="button" className="add-card" data-pick="agent" onClick={() => onPick("agent")}>
        <Bot size={28} color="var(--orange)" />
        <span className="add-card-title">{t("tool.agent.title")}</span>
        <span className="add-card-desc">{t("tool.agent.desc")}</span>
      </button>
    </div>
  );
}

/** Confirm step for a file-backed tool (Packages / CI/CD). There's nothing to
 *  configure, so it shows what was detected (manifests / workflows) and an Add
 *  button that enables the tool in .backend.yml. The watcher then reloads. */
function EnableToolForm({ tool }: { tool: EnableTool }) {
  const meta = ENABLE_TOOLS[tool];
  const Icon = meta.icon;
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    request(meta.channel)
      .then((r) => setCount(meta.count(r)))
      .catch(() => setCount(0));
  }, [meta]);

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await request("tool.add", { type: tool });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const detected =
    count === null
      ? t("tool.enable.detecting")
      : count > 0
        ? t(`tool.${tool}.found`, { n: count })
        : t(`tool.${tool}.none`);

  return (
    <div className="add-form add-enable">
      <div className="add-enable-head">
        <Icon size={24} color={`var(--${meta.color})`} />
        <div>
          <h3>{t(`tool.${tool}.title`)}</h3>
          <p>{t(`tool.${tool}.desc`)}</p>
        </div>
      </div>
      <div className="add-enable-detected">{detected}</div>
      {error && <div className="add-error">{error}</div>}
      <div className="add-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={submit}>
          {t("tool.submit")}
        </button>
      </div>
    </div>
  );
}

interface DetectedConn {
  name?: string;
  kind?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  file?: string;
  url?: string;
}

/** One-line address for a detected connection so the chooser can tell several apart
 *  (where it points — never the password). */
function detectedSummary(c: DetectedConn): string {
  if (c.file) return String(c.file);
  if (c.url) return String(c.url);
  const hostport = [c.host, c.port].filter(Boolean).join(":");
  return c.database ? `${hostport}/${c.database}` : hostport;
}

function DatabaseForm() {
  const [mode, setMode] = useState<"fields" | "url">("fields");
  const [v, setV] = useState({
    name: "",
    kind: "PostgreSQL",
    host: "",
    port: "5432",
    user: "",
    password: "",
    database: "",
    file: "",
    url: "",
  });
  const set = (k: keyof typeof v) => (val: string) => setV((s) => ({ ...s, [k]: val }));
  // Switching engine resets the port to that engine's default (SQLite has none).
  const setKind = (kind: string) => setV((s) => ({ ...s, kind, port: DEFAULT_PORT[kind] ?? s.port }));
  const isSqlite = v.kind === "SQLite";
  // Env var names grouped by file, for the per-field `${file::VAR}` picker.
  const [varGroups, setVarGroups] = useState<VarGroup[]>([]);
  // When detection finds more than one connection, the candidates are shown so the
  // user picks which values to use (instead of silently taking the first).
  const [candidates, setCandidates] = useState<DetectedConn[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    request<{ groups: VarGroup[] }>("env.fileVars")
      .then((r) => setVarGroups(r.groups))
      .catch(() => undefined);
  }, []);

  // Prefill the editable fields from one detected connection.
  const fill = (c: DetectedConn) => {
    setMode("fields");
    setV((s) => ({
      ...s,
      name: String(c.name ?? ""),
      kind: String(c.kind ?? "PostgreSQL"),
      host: String(c.host ?? ""),
      port: c.port != null ? String(c.port) : "",
      user: String(c.user ?? ""),
      password: String(c.password ?? ""),
      database: String(c.database ?? ""),
      file: String(c.file ?? ""),
      url: "",
    }));
  };

  const detect = async () => {
    setError("");
    try {
      const found = (await request<{ database: DetectedConn[] }>("tool.detect")).database ?? [];
      if (found.length === 0) {
        setCandidates([]);
        setPicked(null);
        setError(t("tool.detect.none"));
        return;
      }
      if (found.length === 1) {
        setCandidates([]);
        setPicked(null);
        fill(found[0]);
        return;
      }
      setCandidates(found);
      setPicked(null);
    } catch (e) {
      setError(String(e));
    }
  };

  const choose = (i: number) => {
    setPicked(i);
    fill(candidates[i]);
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    // A port set to a `${…}` reference is kept as a string (the host resolves it to
    // a number); a literal port is stored as a number.
    const port = v.port ? (v.port.includes("${") ? v.port : Number(v.port)) : undefined;
    const connection =
      mode === "url"
        ? { name: v.name, kind: v.kind, url: v.url }
        : isSqlite
          ? { name: v.name, kind: v.kind, file: v.file }
          : {
              name: v.name,
              kind: v.kind,
              host: v.host,
              port,
              user: v.user,
              password: v.password,
              database: v.database,
            };
    try {
      await request("tool.add", { type: "database", connection });
      // success: the host wrote .backend.yml; the file watcher reloads the webview.
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="add-form">
      <div className="add-mode">
        <button type="button" className={mode === "fields" ? "active" : ""} onClick={() => setMode("fields")}>
          {t("tool.db.fields")}
        </button>
        <button type="button" className={mode === "url" ? "active" : ""} onClick={() => setMode("url")}>
          {t("tool.db.url")}
        </button>
        <span className="spacer" />
        <button type="button" className="add-detect" onClick={detect}>
          <Wand2 size={13} /> {t("tool.detect")}
        </button>
      </div>
      {candidates.length > 1 && (
        <div className="add-detected" data-detected>
          <div className="add-detected-head">{t("tool.detect.choose", { n: candidates.length })}</div>
          {candidates.map((c, i) => (
            <button
              key={i}
              type="button"
              className={`add-detected-option${picked === i ? " selected" : ""}`}
              data-detected-option={i}
              onClick={() => choose(i)}
            >
              <span className="add-detected-name">{c.name || detectedSummary(c)}</span>
              <span className="add-detected-kind">{String(c.kind ?? "PostgreSQL")}</span>
              <span className="add-detected-addr mono">{detectedSummary(c)}</span>
            </button>
          ))}
        </div>
      )}
      <Field label={t("tool.db.name")} value={v.name} onChange={set("name")} placeholder="Local" />
      <SelectField label={t("tool.db.kind")} value={v.kind} onChange={setKind} options={KINDS} />
      {mode === "fields" ? (
        isSqlite ? (
          <Field
            label={t("tool.db.file")}
            value={v.file}
            onChange={set("file")}
            placeholder="./app.db"
            hint={t("tool.db.fileHint")}
            vars={varGroups}
          />
        ) : (
          <>
            <Field
              label={t("tool.db.host")}
              value={v.host}
              onChange={set("host")}
              placeholder="localhost"
              vars={varGroups}
            />
            <Field
              label={t("tool.db.port")}
              value={v.port}
              onChange={set("port")}
              placeholder={DEFAULT_PORT[v.kind] ?? "5432"}
              vars={varGroups}
            />
            <Field
              label={t("tool.db.user")}
              value={v.user}
              onChange={set("user")}
              placeholder="postgres"
              vars={varGroups}
            />
            <Field
              label={t("tool.db.password")}
              value={v.password}
              onChange={set("password")}
              placeholder="${PGPASSWORD}"
              hint={t("tool.db.secretHint")}
              vars={varGroups}
            />
            <Field
              label={t("tool.db.database")}
              value={v.database}
              onChange={set("database")}
              placeholder="app"
              vars={varGroups}
            />
          </>
        )
      ) : (
        <Field
          label={t("tool.db.urlLabel")}
          value={v.url}
          onChange={set("url")}
          placeholder="postgres://app:${PGPASSWORD}@localhost:5432/app"
          hint={t("tool.db.secretHint")}
          vars={varGroups}
        />
      )}
      {error && <div className="add-error">{error}</div>}
      <div className="add-actions">
        <button type="button" className="btn primary" disabled={busy || !v.name.trim()} onClick={submit}>
          {t("tool.submit")}
        </button>
      </div>
    </div>
  );
}

function ContainerForm() {
  const [compose, setCompose] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const detect = async () => {
    setError("");
    try {
      const d = await request<{ compose: string }>("tool.detect");
      if (d.compose) setCompose(d.compose);
      else setError(t("tool.detect.none"));
    } catch (e) {
      setError(String(e));
    }
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await request("tool.add", { type: "container", compose });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="add-form">
      <div className="add-mode">
        <span className="spacer" />
        <button type="button" className="add-detect" onClick={detect}>
          <Wand2 size={13} /> {t("tool.detect")}
        </button>
      </div>
      <Field
        label={t("tool.container.compose")}
        value={compose}
        onChange={setCompose}
        placeholder="docker-compose.yml"
      />
      {error && <div className="add-error">{error}</div>}
      <div className="add-actions">
        <button type="button" className="btn primary" disabled={busy || !compose.trim()} onClick={submit}>
          {t("tool.submit")}
        </button>
      </div>
    </div>
  );
}
