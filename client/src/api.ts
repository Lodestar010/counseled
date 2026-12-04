// Typed RPC client for the standalone build.
//
// Same wire shape the Space's client used: POST {action, args} to
// ./actions; the response body is the action's result JSON. Types are
// declared here, mirroring the server actions' response shapes —
// including `sources` on counsel results, which a searched answer
// fills and plain counsel leaves empty.

export type Topic =
  | "starting_out"
  | "money_costs"
  | "legal_basics"
  | "tech_ai"
  | "marketing_customers"
  | "confidence_mindset"
  | "other";

export interface Source {
  title: string;
  url: string;
}

export interface CounselResult {
  status:
    | "ok"
    | "capacity"
    | "session_limit"
    | "paced"
    | "unavailable"
    | "gate_locked";
  reply: string | null;
  planOffered: boolean;
  topic: Topic | null;
  retryAfterSeconds: number | null;
  sources?: Source[];
}

export interface GateStatus {
  answeredCount: number;
  fieldCount: number;
  percent: number;
  unlocked: boolean;
}

export interface RefineResult {
  status:
    | "ok"
    | "gate_locked"
    | "capacity"
    | "session_limit"
    | "paced"
    | "unavailable";
  editedQuestion: string | null;
  message: string | null;
  retryAfterSeconds: number | null;
  gate: GateStatus;
}

export interface Totals {
  visits: number;
  sessions: number;
  plans: number;
  counselReplies: number;
  searches: number;
  snapshotsShared: number;
  formsSubmitted: number;
  usefulYes: number;
  usefulPartly: number;
  usefulNo: number;
}

export interface Numbers {
  totals: Totals;
  today: Totals;
  capacity: { capPerDay: number; usedToday: number; remainingToday: number };
  searchCapacity: {
    capPerDay: number;
    usedToday: number;
    remainingToday: number;
  };
  topics: { value: string; count: number }[];
  confusionThemes: { value: string; count: number }[];
  who: { value: string; count: number }[];
  region: { value: string; count: number }[];
  cameWith: { value: string; count: number }[];
  purpose: { value: string; count: number }[];
  stage: { value: string; count: number }[];
  nextStep: { value: string; count: number }[];
}

export interface OkResult {
  ok: true;
}

export interface FormSubmitResult {
  ok: true;
  gate: GateStatus;
}

export interface StartSessionResult {
  counted: boolean;
}

type HistoryMessage = { role: "user" | "counselor"; text: string };

type FormPayload = {
  who?: string;
  region?: string;
  stateText?: string;
  cameWith?: string;
  purpose?: string;
  stage?: string;
  triedText?: string;
  confusionText?: string;
};

async function call<T>(action: string, args: unknown): Promise<T> {
  const res = await fetch("./actions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, args }),
  });
  if (!res.ok) {
    throw new Error(`The counselor's service answered with an error (${res.status}).`);
  }
  return (await res.json()) as T;
}

export const api = {
  recordVisit: (args: Record<string, never>) => call<OkResult>("recordVisit", args),
  startSession: (args: { sessionId: string }) =>
    call<StartSessionResult>("startSession", args),
  counsel: (args: {
    sessionId: string;
    message: string;
    history: HistoryMessage[];
  }) => call<CounselResult>("counsel", args),
  submitFeedbackForm: (args: FormPayload) =>
    call<FormSubmitResult>("submitFeedbackForm", args),
  submitAfterForm: (args: {
    nextStep?: "clear" | "sort_of" | "not_yet";
    useful?: "yes" | "partly" | "no";
    unclearText?: string;
  }) => call<OkResult>("submitAfterForm", args),
  refineQuestion: (args: {
    sessionId: string;
    question: string;
    form: FormPayload;
  }) => call<RefineResult>("refineQuestion", args),
  searchedCounsel: (args: {
    sessionId: string;
    editedQuestion: string;
    form: FormPayload;
    history: HistoryMessage[];
  }) => call<CounselResult>("searchedCounsel", args),
  shareSnapshot: (args: { topic?: Topic; useful?: "yes" | "partly" | "no" }) =>
    call<OkResult>("shareSnapshot", args),
  getNumbers: (args: Record<string, never>) => call<Numbers>("getNumbers", args),
};

// Mirrors the Space client's helper type: the resolved result of one
// of the api methods above.
export type ApiResponse<
  F,
  K extends keyof F,
> = F[K] extends (args: never) => Promise<infer R> ? R : never;
