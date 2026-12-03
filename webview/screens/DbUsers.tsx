import { Users } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { roleAttributes, type DbRole, type RoleAttr } from "../db-users";

const TONE_COLOR: Record<RoleAttr["tone"], string> = { danger: "red", warn: "orange", info: "blue", muted: "slate" };

/** The Database area's "Users" tab: the connection's roles (\du), login users
 *  first, with their privilege attributes. Read-only. */
export function DbUsers({ screen, tabs, context, connection }: ScreenProps) {
  const state = useAsync(() => request<{ users: DbRole[] }>("db.users", { connection }), [connection]);
  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton rows={6} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && state.data.users.length === 0 && (
        <Notice icon={Users} color="slate" title={t("dbusers.empty.title")} message={t("dbusers.empty.hint")} />
      )}
      {state.status === "ready" && state.data.users.length > 0 && <RoleTable users={state.data.users} />}
    </ScreenFrame>
  );
}

function RoleTable({ users }: { users: DbRole[] }) {
  return (
    <div className="panel">
      <table>
        <thead>
          <tr>
            <th>{t("dbusers.col.name")}</th>
            <th>{t("dbusers.col.attrs")}</th>
            <th>{t("dbusers.col.memberOf")}</th>
            <th>{t("dbusers.col.validUntil")}</th>
            <th>{t("dbusers.col.connLimit")}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.name}>
              <td className="mono">{u.name}</td>
              <td>
                <div className="role-attrs">
                  {roleAttributes(u).map((a) => (
                    <span
                      className="role-attr"
                      key={a.key}
                      style={{ background: `var(--${TONE_COLOR[a.tone]}-bg)`, color: `var(--${TONE_COLOR[a.tone]})` }}
                    >
                      {t(`dbusers.attr.${a.key}`)}
                    </span>
                  ))}
                </div>
              </td>
              <td className="mono muted">{u.memberOf.length ? u.memberOf.join(", ") : "—"}</td>
              <td className="mono muted">{u.validUntil || "—"}</td>
              <td className="mono muted">{u.connLimit < 0 ? t("dbusers.unlimited") : String(u.connLimit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
