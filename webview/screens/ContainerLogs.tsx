import { useState } from "react";
import { ScrollText } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t, uiLocale } from "../i18n";
import { formatTimeOfDay } from "../datetime";

interface Container {
  id: string;
  name: string;
  state: string;
}
interface LogLine {
  ts: string;
  text: string;
  stream: "out" | "err";
}

/** The Containers area's "Logs" tab: pick a container in the sidebar, read the
 *  tail of its `docker logs` (read-only). */
export function ContainerLogs({ screen, tabs }: ScreenProps) {
  const list = useAsync(() => request<{ containers: Container[] }>("docker.ps"), []);
  const containers = list.status === "ready" ? list.data.containers : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = picked ?? containers[0]?.id ?? null;

  return (
    <ScreenFrame
      screen={screen}
      tabs={tabs}
      sidebar={
        containers.length > 0 ? <Sidebar containers={containers} active={active} onPick={setPicked} /> : undefined
      }
    >
      {list.status === "loading" && <Skeleton rows={10} />}
      {list.status === "error" && <ErrorState message={list.error} />}
      {list.status === "ready" && containers.length === 0 && (
        <Notice icon={ScrollText} color="slate" title={t("clogs.empty.title")} message={t("clogs.empty.hint")} />
      )}
      {list.status === "ready" && active && <LogView id={active} />}
    </ScreenFrame>
  );
}

function Sidebar({
  containers,
  active,
  onPick,
}: {
  containers: Container[];
  active: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <>
      <div className="side-cat">{t("clogs.containers")}</div>
      {containers.map((c) => (
        <button
          type="button"
          className={c.id === active ? "side-item active" : "side-item"}
          key={c.id}
          onClick={() => onPick(c.id)}
        >
          <span className="dot" style={{ background: `var(--${c.state === "running" ? "green" : "slate"})` }} />
          <span className="clog-side-name">{c.name}</span>
        </button>
      ))}
    </>
  );
}

function LogView({ id }: { id: string }) {
  const state = useAsync(() => request<{ lines: LogLine[] }>("docker.logs", { id }), [id]);
  if (state.status === "loading") return <Skeleton rows={12} />;
  if (state.status === "error") return <ErrorState message={state.error} />;
  if (state.data.lines.length === 0) {
    return <Notice icon={ScrollText} color="slate" title={t("clogs.noLogs.title")} message={t("clogs.noLogs.hint")} />;
  }
  // Don't color by stream: many images (e.g. Postgres) write all logs to stderr,
  // so stderr ≠ error. Severity isn't reliably knowable, so render uniformly.
  return (
    <div className="clog">
      {state.data.lines.map((l, i) => (
        <div className="clog-line" key={i}>
          <span className="clog-ts mono">{fmtTs(l.ts)}</span>
          <span className="clog-text mono">{l.text}</span>
        </div>
      ))}
    </div>
  );
}

/** docker --timestamps emits RFC3339Nano (UTC). Show HH:MM:SS in the user's
 *  display zone; fall back to a raw slice if the stamp doesn't parse. */
function fmtTs(ts: string): string {
  const d = new Date(ts);
  if (!Number.isNaN(d.getTime())) return formatTimeOfDay(d, uiLocale());
  const m = ts.match(/T(\d{2}:\d{2}:\d{2})/);
  return m ? m[1] : ts;
}
