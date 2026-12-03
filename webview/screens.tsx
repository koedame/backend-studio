import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Database,
  Package,
  Globe,
  Container,
  Settings,
  Server,
  Key,
  Network,
  GitFork,
  ScrollText,
  GitBranch,
  ArrowUpDown,
  Plug,
  SlidersHorizontal,
  Users,
  SquareTerminal,
  CalendarClock,
  GitCompare,
  Cloud,
  Layers,
  Workflow,
  Boxes,
  ArrowRightLeft,
  Route,
  Languages,
  Tags,
  Bot,
  Webhook,
  Sparkles,
} from "lucide-react";

export type Semantic = "blue" | "green" | "orange" | "red" | "purple" | "teal" | "slate";

/** A tab = one tool screen. Identified by `id` (impl key + i18n `screen.<id>` /
 *  `tab.<id>`). */
export interface Screen {
  id: string;
  icon: LucideIcon;
  color: Semantic;
}

/** Props every screen receives. `tabs` is the area's tab strip; `context` is
 *  area-level chrome (e.g. the Database connection switcher) shown in the top
 *  bar; `connection` is the active DB connection name (Database area tabs);
 *  `stack`/`onStack` are the active IaC stack and its setter, shared across the
 *  Infrastructure area's tabs (Graph / Resources / Inputs & Outputs). */
export interface ScreenProps {
  screen: Screen;
  tabs?: ReactNode;
  context?: ReactNode;
  connection?: string;
  stack?: string;
  onStack?: (file: string) => void;
}

/** Domains group areas in the activity bar (object-based IA: what you work on). */
export type Domain = "data" | "runtime" | "config" | "code" | "ship";
export const DOMAINS: Domain[] = ["data", "runtime", "config", "code", "ship"];

/** An area is one activity-bar item. It hosts one or more tabs that are facets
 *  of the same object (e.g. a database: Data / Schema / Migrations). Single-tab
 *  areas render without a tab bar. */
export interface Area extends Screen {
  domain: Domain;
  tabs: Screen[];
}

const tab = (id: string, icon: LucideIcon, color: Semantic): Screen => ({ id, icon, color });

// Object-based IA: same-object screens are
// consolidated into one area with tabs; areas are grouped by domain. Screens
// from docs/design-system.md §7; icons/colors per §6.2. Labels via i18n.
export const AREAS: Area[] = [
  {
    id: "database",
    icon: Database,
    color: "blue",
    domain: "data",
    tabs: [
      tab("database", Database, "blue"),
      tab("erd", GitFork, "purple"),
      tab("migration", ArrowUpDown, "orange"),
      tab("drift", GitCompare, "orange"),
      tab("connection", Plug, "teal"),
      tab("dbusers", Users, "teal"),
      tab("dbsettings", SlidersHorizontal, "slate"),
      tab("sqllog", ScrollText, "slate"),
    ],
  },
  {
    id: "containers",
    icon: Container,
    color: "orange",
    domain: "runtime",
    tabs: [tab("docker", Container, "orange"), tab("infra", Network, "blue"), tab("clogs", ScrollText, "slate")],
  },
  { id: "routes", icon: Route, color: "green", domain: "runtime", tabs: [tab("routes", Route, "green")] },
  { id: "logs", icon: ScrollText, color: "slate", domain: "runtime", tabs: [tab("logs", ScrollText, "slate")] },
  { id: "api", icon: Globe, color: "green", domain: "runtime", tabs: [tab("api", Globe, "green")] },
  { id: "env", icon: Key, color: "teal", domain: "config", tabs: [tab("env", Key, "teal")] },
  { id: "server", icon: Server, color: "blue", domain: "config", tabs: [tab("server", Server, "blue")] },
  {
    id: "platform",
    icon: Cloud,
    color: "blue",
    domain: "config",
    tabs: [tab("platform", Cloud, "blue"), tab("platformgraph", Workflow, "purple")],
  },
  {
    id: "iac",
    icon: Layers,
    color: "purple",
    domain: "config",
    tabs: [
      tab("iacgraph", Workflow, "purple"),
      tab("iacresources", Boxes, "blue"),
      tab("iacio", ArrowRightLeft, "teal"),
    ],
  },
  {
    id: "packages",
    icon: Package,
    color: "purple",
    domain: "code",
    tabs: [tab("packages", Package, "purple"), tab("versions", Tags, "blue"), tab("scripts", SquareTerminal, "green")],
  },
  { id: "i18n", icon: Languages, color: "teal", domain: "code", tabs: [tab("i18n", Languages, "teal")] },
  {
    id: "cicd",
    icon: GitBranch,
    color: "slate",
    domain: "ship",
    tabs: [tab("cicd", GitBranch, "slate"), tab("cicdgraph", Workflow, "purple")],
  },
  {
    id: "schedule",
    icon: CalendarClock,
    color: "teal",
    domain: "ship",
    tabs: [tab("schedule", CalendarClock, "teal")],
  },
  {
    id: "agent",
    icon: Bot,
    color: "orange",
    domain: "config",
    tabs: [tab("agenthooks", Webhook, "orange"), tab("agentext", Sparkles, "purple")],
  },
];

// Backend Studio's own settings (extension preferences like UI language) — NOT
// the project's .backend.yml. App-level, so it sits pinned at the bottom of the
// activity bar rather than among the per-project tool areas.
export const SETTINGS_SCREEN: Screen = { id: "settings", icon: Settings, color: "slate" };
