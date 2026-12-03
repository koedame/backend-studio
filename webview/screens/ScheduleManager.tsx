import { useState, useEffect } from "react";
import type { ReactNode } from "react";
import { CalendarClock, Terminal, Github, Cloud, Triangle, Ship, TriangleAlert, Clock } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, StatusBadge, SearchBox } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t, cronHuman } from "../i18n";
import { formatDateTime, effectiveTimeZone, tzAbbrev } from "../datetime";
import { describeCron, nextRuns, type Zone } from "../cron";

type SourceKind = "crontab" | "github" | "wrangler" | "vercel" | "kubernetes";
interface ScheduledJob {
  expr: string;
  command: string;
  name: string;
  source: SourceKind;
  file: string;
  tz: string;
}
interface Indexed extends ScheduledJob {
  gi: number;
}

const SOURCE_ICON: Record<SourceKind, LucideIcon> = {
  crontab: Terminal,
  github: Github,
  wrangler: Cloud,
  vercel: Triangle,
  kubernetes: Ship,
};

const LOCALE = (typeof window !== "undefined" && window.__BACKEND_STUDIO_LOCALE__) || "en";

/** Map a declared timezone to the cron evaluator's zone: "UTC"/"local" are special,
 *  anything else is an IANA zone passed through. */
function zoneOf(tz: string): Zone {
  return tz === "UTC" ? "utc" : tz === "local" ? "local" : tz;
}

function tzLabel(tz: string): string {
  return tz === "local" ? t("schedule.tz.local") : tz;
}

function abs(d: Date): string {
  return formatDateTime(d, LOCALE);
}

/** Context for rendering a cron phrase in the display zone, with the zone label so
 *  clock-time phrases read e.g. "Daily at 12:00 JST" (matching the next-run times). */
function cronZoneCtx(job: ScheduledJob, now: Date) {
  const displayZone = effectiveTimeZone();
  return { from: now, cronZone: zoneOf(job.tz), displayZone, label: tzAbbrev(now, LOCALE, displayZone) };
}

/** Locale-aware relative time ("in 5 minutes" / "5分後") picking the largest unit. */
function rel(target: Date, now: Date): string {
  const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });
  const secs = (target.getTime() - now.getTime()) / 1000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86400],
    ["hour", 3600],
  ];
  for (const [unit, s] of units) if (Math.abs(secs) >= s) return rtf.format(Math.round(secs / s), unit);
  return rtf.format(Math.round(secs / 60), "minute");
}

export function ScheduleManager({ screen, tabs }: ScreenProps) {
  const state = useAsync(() => request<{ jobs: ScheduledJob[] }>("schedule.list"), []);
  const all: Indexed[] = state.status === "ready" ? state.data.jobs.map((j, gi) => ({ ...j, gi })) : [];
  // One "now" per mount so every row's relative/next time is computed from the same
  // instant (and the screenshot is stable).
  const [now] = useState(() => new Date());
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<number | null>(null);

  const q = query.trim().toLowerCase();
  const jobs = q
    ? all.filter((j) => [j.name, j.command, j.expr, j.source, j.file].some((s) => s.toLowerCase().includes(q)))
    : all;

  // Group by source file, preserving first-seen order.
  const groups: { file: string; source: SourceKind; jobs: Indexed[] }[] = [];
  const idx = new Map<string, number>();
  for (const j of jobs) {
    let gi = idx.get(j.file);
    if (gi === undefined) {
      gi = groups.length;
      idx.set(j.file, gi);
      groups.push({ file: j.file, source: j.source, jobs: [] });
    }
    groups[gi].jobs.push(j);
  }

  const sel = selected != null ? (all.find((j) => j.gi === selected) ?? null) : null;
  useEffect(() => {
    if (sel == null && selected != null) setSelected(null);
  }, [sel, selected]);
  const detail = sel ? <JobDetail job={sel} now={now} onClose={() => setSelected(null)} /> : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} detail={detail}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && all.length === 0 && (
        <Notice
          icon={CalendarClock}
          color="teal"
          title={t("schedule.empty.title")}
          message={t("schedule.empty.hint")}
        />
      )}
      {state.status === "ready" && all.length > 0 && (
        <>
          <div className="list-toolbar">
            <span className="list-count">{t("schedule.count", { n: jobs.length })}</span>
            <span className="spacer" />
            <SearchBox placeholder={t("schedule.search")} value={query} onChange={setQuery} />
          </div>
          {jobs.length === 0 ? (
            <Notice
              icon={CalendarClock}
              color="teal"
              title={t("schedule.noMatch")}
              message={t("schedule.noMatch.hint", { query })}
            />
          ) : (
            groups.map((g) => (
              <SourceGroup key={g.file} group={g} now={now} selected={selected} onSelect={setSelected} />
            ))
          )}
        </>
      )}
    </ScreenFrame>
  );
}

function SourceGroup({
  group,
  now,
  selected,
  onSelect,
}: {
  group: { file: string; source: SourceKind; jobs: Indexed[] };
  now: Date;
  selected: number | null;
  onSelect: (gi: number) => void;
}) {
  const Icon = SOURCE_ICON[group.source];
  return (
    <div className="panel sched-group">
      <div className="panel-header">
        <Icon size={14} color="var(--teal)" />
        <span className="name">{t(`schedule.src.${group.source}`)}</span>
        <span className="sched-file mono">{group.file}</span>
        <span className="spacer" />
        <span className="muted" style={{ fontSize: 11 }}>
          {t("schedule.count", { n: group.jobs.length })}
        </span>
      </div>
      <div className="sched-rows">
        {group.jobs.map((j) => (
          <JobRow key={j.gi} job={j} now={now} on={selected === j.gi} onSelect={() => onSelect(j.gi)} />
        ))}
      </div>
    </div>
  );
}

function JobRow({ job, now, on, onSelect }: { job: Indexed; now: Date; on: boolean; onSelect: () => void }) {
  const next = nextRuns(job.expr, now, 1, zoneOf(job.tz))[0];
  // When the expression has a pretty form, show it + the raw expr badge; otherwise
  // the raw expression IS the label (no fabricated phrase, no duplicate badge).
  const desc = describeCron(job.expr);
  // Render the phrase in the display zone (with its zone label) so "Daily at 12:00
  // JST" matches the next-run times below — the cron's own tz is just where it's
  // anchored.
  const human = cronHuman(job.expr, cronZoneCtx(job, now));
  return (
    <button
      type="button"
      className={`sched-row${on ? " selected" : ""}`}
      data-cron={job.gi}
      aria-current={on || undefined}
      onClick={onSelect}
    >
      <span className="sched-icon">
        <Clock size={13} color="var(--teal)" />
      </span>
      <div className="sched-body">
        <div className="sched-line1">
          <span className={desc ? "sched-human" : "sched-human mono"}>{human}</span>
          {desc && <span className="sched-expr mono">{job.expr}</span>}
          <span className="spacer" />
          {next ? (
            <span className="sched-next" title={abs(next)}>
              <span className="sched-next-rel">{rel(next, now)}</span>
              <span className="sched-next-abs">{abs(next)}</span>
            </span>
          ) : (
            <span className="sched-invalid" title={t("schedule.invalid")}>
              <TriangleAlert size={11} /> {t("schedule.invalid.short")}
            </span>
          )}
        </div>
        {job.command ? (
          <div className="sched-cmd mono">{job.command}</div>
        ) : job.name ? (
          <div className="sched-name">{job.name}</div>
        ) : null}
      </div>
    </button>
  );
}

/** Side panel for the clicked job: full command + source + timezone + the next runs,
 *  computed in the source's zone (or an honest "not computable"). */
function JobDetail({ job, now, onClose }: { job: Indexed; now: Date; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const runs = nextRuns(job.expr, now, 5, zoneOf(job.tz));
  const ctx = cronZoneCtx(job, now);
  const Icon = SOURCE_ICON[job.source];
  return (
    <aside className="sched-detail">
      <div className="sched-detail-head">
        <Icon size={14} color="var(--teal)" />
        <span className="sched-detail-name">{job.name || cronHuman(job.expr, ctx)}</span>
        <StatusBadge color="teal" label={t(`schedule.src.${job.source}`)} />
        <button type="button" className="sched-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="sched-detail-body">
        <Block label={t("schedule.schedule")}>
          <div className="sched-detail-human">{cronHuman(job.expr, ctx)}</div>
          <div className="sched-detail-expr mono">{job.expr}</div>
        </Block>
        <Block label={t("schedule.source")}>
          <div>{t(`schedule.src.${job.source}`)}</div>
          <div className="mono sched-detail-file">{job.file}</div>
        </Block>
        <Block label={t("schedule.tz.defined")}>
          <div className="mono" title={t("schedule.tz.defined.hint")}>
            {tzLabel(job.tz)}
          </div>
        </Block>
        <Block label={t("schedule.command")}>
          {job.command ? (
            <pre className="sched-detail-cmd mono">{job.command}</pre>
          ) : (
            <div className="muted">{t("schedule.noCommand")}</div>
          )}
        </Block>
        <Block label={t("schedule.upcoming")}>
          {runs.length > 0 ? (
            <ol className="sched-runs">
              {runs.map((r, i) => (
                <li key={i}>
                  <span className="sched-run-abs mono">{abs(r)}</span>
                  <span className="sched-run-rel">{rel(r, now)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <div className="muted">{t("schedule.nextNone")}</div>
          )}
        </Block>
      </div>
    </aside>
  );
}

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="sched-block">
      <div className="sched-block-head">{label}</div>
      {children}
    </div>
  );
}
