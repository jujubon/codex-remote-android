export type ExperimentSource = "local" | "remote" | "fleet";
export type ExperimentOperation = "pause" | "resume" | "hold" | "allow" | "end";

export interface ExperimentItem {
  id: string;
  source: ExperimentSource;
  kind: "cooperative" | "observed" | "detected" | "fleet";
  /** Present only for a measured counter, never for process counts. */
  progressUnit?: string;
  progressNote?: string;
  title: string;
  project: string;
  /** Display only. Never used to identify a run or authorize an action. */
  projectTitle?: string;
  displayTitle?: string;
  purpose?: string;
  helper?: boolean;
  parentTitle?: string;
  state: string;
  badge: string;
  detail: string;
  resources?: string;
  checkpointAt?: number;
  advice: string;
  current: number;
  total: number;
  held: boolean;
  active: boolean;
  actions: ExperimentOperation[];
  target?: string;
  pending?: string;
  receipt?: string;
  applied?: boolean;
  at?: number;
}

export interface ExperimentInventory {
  ok: true;
  source: ExperimentSource;
  checkedAt: number;
  available: boolean;
  incomplete: boolean;
  message: string;
  discovery?: "ok" | "partial" | "unavailable";
  rows: ExperimentItem[];
}

export type ExperimentRequest =
  | { source: ExperimentSource; op: "list" }
  | { source: "local" | "remote"; op: ExperimentOperation; id: string; target: string; confirmed: true; endConfirmation?: string };

export interface ExperimentReceipt {
  ok: boolean;
  message: string;
  receipt?: string;
}
