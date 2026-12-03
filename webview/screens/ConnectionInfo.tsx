import { Database as DbIcon, Lock, LockOpen, Network } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";

interface DbInfo {
  descriptor: {
    kind: string;
    host: string;
    port: number;
    user: string;
    database: string;
    ssl: boolean;
    sslVerification: "none" | "chain" | "full";
    ssh: boolean;
    sshHostKey: "pinned" | "known_hosts" | "";
    envFile: string;
  };
  serverVersion: string;
}

/** The Database area's "Connection" tab: the active connection's non-secret
 *  descriptor + live server settings. (Removing a connection lives in the Tools
 *  screen, which is config-driven so it works even when this connection is down.) */
export function ConnectionInfo({ screen, tabs, context, connection }: ScreenProps) {
  const state = useAsync(() => request<DbInfo>("db.info", { connection }), [connection]);
  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="panel" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && <Panel info={state.data} />}
    </ScreenFrame>
  );
}

function Panel({ info }: { info: DbInfo }) {
  const d = info.descriptor;
  return (
    <div className="panel">
      <div className="panel-header">
        <DbIcon size={16} color="var(--blue)" />
        <span className="name">{t("db.info.title")}</span>
        <span className="spacer" />
        {d.ssh && (
          <span className="conn-badge" style={{ color: "var(--orange)" }}>
            <Network size={11} /> SSH
          </span>
        )}
        <span
          className="conn-badge"
          data-tls={d.ssl ? d.sslVerification : "off"}
          style={{ color: d.sslVerification === "full" ? "var(--green)" : "var(--orange)" }}
          title={t(tlsKey(d))}
        >
          {d.ssl ? <Lock size={11} /> : <LockOpen size={11} />} TLS
        </span>
        <span className="muted" style={{ fontSize: 11 }}>
          {d.kind} {info.serverVersion}
        </span>
      </div>
      <div className="conn-info">
        <Row k={t("db.info.host")} v={`${d.host}:${d.port}`} />
        <Row k={t("db.info.user")} v={d.user || "—"} />
        <Row k={t("db.info.database")} v={d.database || "—"} />
        <Row k={t("db.info.tls")} v={t(tlsKey(d))} />
        {d.ssh && <Row k={t("db.info.sshHostKey")} v={t(`db.info.sshHostKey.${d.sshHostKey || "known_hosts"}`)} />}
        {d.envFile && <Row k={t("db.info.envFile")} v={d.envFile} />}
      </div>
    </div>
  );
}

/** i18n key describing what the connection's TLS setting checks. */
function tlsKey(d: DbInfo["descriptor"]): string {
  if (!d.ssl) return "db.info.tls.off";
  return `db.info.tls.${d.sslVerification}`;
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="conn-row">
      <span className="conn-k">{k}</span>
      <span className="mono muted">{v}</span>
    </div>
  );
}
