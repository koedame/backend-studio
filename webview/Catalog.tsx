import type { ReactNode } from "react";
import { Plus, Filter, Database, Server, Globe, Inbox } from "lucide-react";
import type { Semantic } from "./screens";
import { IconWrap, StatCard, StatusBadge, SearchBox, Skeleton, ErrorState, Notice } from "./ui";

// Component catalog — the single place to see every shared part rendered with
// the design tokens, so the design system stays consistent. New shared
// components must appear here.

const SEMANTICS: Semantic[] = ["blue", "green", "orange", "red", "purple", "teal", "slate"];

export function Catalog() {
  return (
    <div className="catalog">
      <header className="catalog-head">
        <h1>Component Catalog</h1>
        <p className="muted">Shared parts rendered with the design tokens.</p>
      </header>

      <Section title="Semantic colors">
        <div className="swatches">
          {SEMANTICS.map((c) => (
            <div className="swatch" key={c}>
              <span className="swatch-chip" style={{ background: `var(--${c})` }} />
              <code>{c}</code>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Icon wrappers">
        <div className="row">
          <IconWrap icon={Database} color="blue" />
          <IconWrap icon={Server} color="green" />
          <IconWrap icon={Globe} color="purple" />
        </div>
      </Section>

      <Section title="Stat cards">
        <div className="stats-row">
          <StatCard icon={Database} color="blue" value="12,458" label="Total records" />
          <StatCard icon={Server} color="green" value="5" label="Running" />
        </div>
      </Section>

      <Section title="Status badges">
        <div className="row">
          <StatusBadge color="green" label="Active" />
          <StatusBadge color="red" label="Suspended" />
          <StatusBadge color="orange" label="Pending" />
        </div>
      </Section>

      <Section title="Buttons">
        <div className="row">
          <button type="button" className="btn primary">
            <Plus size={13} /> Primary
          </button>
          <button type="button" className="btn">
            <Filter size={13} /> Secondary
          </button>
          <button type="button" className="btn danger">
            Danger
          </button>
        </div>
      </Section>

      <Section title="Search box">
        <SearchBox placeholder="Search…" />
      </Section>

      <Section title="UI Stack — loading (shape-matched skeletons)">
        <div className="panel" style={{ padding: 16 }}>
          <Skeleton rows={4} />
        </div>
        <div style={{ marginTop: 12 }}>
          <Skeleton variant="panel" rows={3} />
        </div>
        <div style={{ marginTop: 12 }}>
          <Skeleton variant="cards" rows={3} />
        </div>
        <div style={{ marginTop: 12 }}>
          <Skeleton variant="diagram" />
        </div>
      </Section>

      <Section title="UI Stack — empty / error">
        <div className="row" style={{ alignItems: "stretch" }}>
          <div className="panel" style={{ flex: 1, minHeight: 180 }}>
            <Notice
              icon={Inbox}
              color="slate"
              title="No data yet"
              message="Empty-state copy points to the next action."
            />
          </div>
          <div className="panel" style={{ flex: 1, minHeight: 180 }}>
            <ErrorState message="Connection refused (mock)." />
          </div>
        </div>
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="catalog-section">
      <div className="side-cat">{title}</div>
      <div className="catalog-body">{children}</div>
    </section>
  );
}
