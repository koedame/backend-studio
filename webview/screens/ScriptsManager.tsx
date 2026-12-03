import { useState } from "react";
import { SquareTerminal } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, SearchBox } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { ManifestSidebar, ManifestHead, type Manifest } from "./PackagesManager";

interface Script {
  name: string;
  command: string;
}

/** Scripts tab of the Packages area — the runnable scripts declared in the
 *  selected manifest (package.json / composer.json). Read-only: it lists them so
 *  you can see what a project's commands are; it doesn't run them. Other
 *  ecosystems (Cargo / Python / Ruby / Go) have no scripts table → empty state. */
export function ScriptsManager({ screen, tabs }: ScreenProps) {
  const listState = useAsync(() => request<{ manifests: Manifest[] }>("packages.list"), []);
  const manifests = listState.status === "ready" ? listState.data.manifests : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = (picked && manifests.find((m) => m.path === picked)) || manifests[0] || null;

  const scriptsState = useAsync(
    () =>
      active
        ? request<{ scripts: Script[] }>("packages.scripts", { manifest: active.path })
        : Promise.resolve({ scripts: [] }),
    [active?.path],
  );

  const sidebar =
    manifests.length > 1 ? <ManifestSidebar manifests={manifests} active={active} onPick={setPicked} /> : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} sidebar={sidebar}>
      {listState.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {listState.status === "error" && <ErrorState message={listState.error} />}
      {listState.status === "ready" && manifests.length === 0 && (
        <Notice
          icon={SquareTerminal}
          color="green"
          title={t("scripts.empty.title")}
          message={t("scripts.empty.hint")}
        />
      )}
      {listState.status === "ready" && active && (
        <ScriptsView key={active.path} manifest={active} state={scriptsState} />
      )}
    </ScreenFrame>
  );
}

function ScriptsView({
  manifest,
  state,
}: {
  manifest: Manifest;
  state: ReturnType<typeof useAsync<{ scripts: Script[] }>>;
}) {
  const [query, setQuery] = useState("");
  const scripts = state.status === "ready" ? state.data.scripts : [];
  const q = query.trim().toLowerCase();
  const filtered = q
    ? scripts.filter((s) => s.name.toLowerCase().includes(q) || s.command.toLowerCase().includes(q))
    : scripts;

  return (
    <div className="pkg-main">
      <ManifestHead manifest={manifest} />

      {state.status === "loading" && <Skeleton variant="rows" rows={5} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && scripts.length === 0 && (
        <Notice icon={SquareTerminal} color="slate" title={t("scripts.none.title")} message={t("scripts.none.hint")} />
      )}
      {state.status === "ready" && scripts.length > 0 && (
        <>
          <div className="list-toolbar">
            <SearchBox placeholder={t("scripts.search")} value={query} onChange={setQuery} />
            <span className="list-toolbar-count">
              {t("scripts.count", { n: filtered.length, total: scripts.length })}
            </span>
          </div>
          {filtered.length === 0 ? (
            <Notice
              icon={SquareTerminal}
              color="slate"
              title={t("scripts.noMatch")}
              message={t("scripts.noMatch.hint", { query })}
            />
          ) : (
            <div className="scripts-list">
              {filtered.map((s) => (
                <div className="script-row" key={s.name} data-script={s.name}>
                  <span className="script-name mono">{s.name}</span>
                  <code className="script-cmd mono">{s.command}</code>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
