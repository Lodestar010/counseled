import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

// Standalone replacements for the Space runtime's field metadata: the
// spreads below only ever carried the field's name onto the element.
const FIELDS = {
  counsel: { message: { name: "message" } },
  refineQuestion: { question: { name: "question" } },
  submitFeedbackForm: { confusionText: { name: "confusionText" } },
} as const;

// Standalone replacement for the Space runtime's safe-area scrim: a
// strip painted in the page background across the top safe area.
function SafeAreaTopScrim({ backgroundColor }: { backgroundColor: string }) {
  return (
    <div
      aria-hidden="true"
      style={{
        height: "env(safe-area-inset-top, 0px)",
        backgroundColor,
      }}
    />
  );
}

type Numbers = ApiResponse<typeof api, "getNumbers">;
type CounselResult = ApiResponse<typeof api, "counsel">;
type RefineResult = ApiResponse<typeof api, "refineQuestion">;
type GateStatus = RefineResult["gate"];

type Topic =
  | "starting_out"
  | "money_costs"
  | "legal_basics"
  | "tech_ai"
  | "marketing_customers"
  | "confidence_mindset"
  | "other";
type Who = "just_starting" | "running_small" | "student" | "just_curious";
type CameWith = "idea" | "problem" | "decision" | "learning_ai";
type NextStep = "clear" | "sort_of" | "not_yet";
type Useful = "yes" | "partly" | "no";

// The general form's answers, kept on the visitor's device. They are the
// context the counselor edits a searched question with, and their
// completion is what unlocks searched answers.
type FormAnswers = {
  who: Who | null;
  cameWith: CameWith | null;
  nextStep: NextStep | null;
  useful: Useful | null;
  confusion: string;
};

const EMPTY_ANSWERS: FormAnswers = {
  who: null,
  cameWith: null,
  nextStep: null,
  useful: null,
  confusion: "",
};

// Mirrors the server's count: the written line counts when it has text.
function answeredCount(a: FormAnswers): number {
  let n = 0;
  if (a.who) n += 1;
  if (a.cameWith) n += 1;
  if (a.nextStep) n += 1;
  if (a.useful) n += 1;
  if (a.confusion.trim().length > 0) n += 1;
  return n;
}

function gateFromAnswers(a: FormAnswers): GateStatus {
  const n = answeredCount(a);
  return {
    answeredCount: n,
    fieldCount: 5,
    percent: Math.round((n / 5) * 100),
    unlocked: n >= 4,
  };
}

function formPayload(a: FormAnswers) {
  return {
    ...(a.who ? { who: a.who } : {}),
    ...(a.cameWith ? { cameWith: a.cameWith } : {}),
    ...(a.nextStep ? { nextStep: a.nextStep } : {}),
    ...(a.useful ? { useful: a.useful } : {}),
    ...(a.confusion.trim() ? { confusionText: a.confusion.trim() } : {}),
  };
}

function loadAnswers(): FormAnswers {
  try {
    const raw = localStorage.getItem(FORM_ANSWERS_KEY);
    if (!raw) return EMPTY_ANSWERS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_ANSWERS;
    const p = parsed as Partial<FormAnswers>;
    return {
      who: typeof p.who === "string" ? (p.who as Who) : null,
      cameWith: typeof p.cameWith === "string" ? (p.cameWith as CameWith) : null,
      nextStep: typeof p.nextStep === "string" ? (p.nextStep as NextStep) : null,
      useful: typeof p.useful === "string" ? (p.useful as Useful) : null,
      confusion: typeof p.confusion === "string" ? p.confusion : "",
    };
  } catch {
    return EMPTY_ANSWERS;
  }
}

type Message = {
  role: "user" | "counselor";
  text: string;
  // Present only on searched answers: the sources the answer ran on,
  // shown under the reply. Kept on-device with the rest of the thread.
  sources?: { title: string; url: string }[];
};

const THREAD_KEY = "counseled-thread-v1";
const SESSION_KEY = "counseled-session-v1";
const PLAN_KEY = "counseled-plan-v1";
const PLAN_TOPIC_KEY = "counseled-plan-topic-v1";
const SHARED_KEY = "counseled-shared-plan-v1";
const TAPPED_KEY = "counseled-tapped-v1";
const FORM_KEY = "counseled-form-done-v1";
const FORM_ANSWERS_KEY = "counseled-form-answers-v1";
const VISIT_KEY = "counseled-visit-counted";

const TOPIC_LABELS: Record<string, string> = {
  starting_out: "Getting started",
  money_costs: "Money & costs",
  legal_basics: "Legal basics",
  tech_ai: "Technology & AI",
  marketing_customers: "Finding customers",
  confidence_mindset: "Confidence & mindset",
  other: "Something else",
};

const THEME_LABELS: Record<string, string> = {
  where_to_start: "Not knowing where to start",
  too_much_information: "Too much information at once",
  money_worries: "Money worries",
  legal_fear: "Legal worries",
  tech_overwhelm: "Technology overwhelm",
  fear_of_mistakes: "Fear of getting it wrong",
  no_time: "No time",
  other: "Something else",
};

const WHO_LABELS: Record<string, string> = {
  just_starting: "Just starting out",
  running_small: "Running something small",
  student: "Student",
  just_curious: "Just curious",
};

const CAME_LABELS: Record<string, string> = {
  idea: "An idea",
  problem: "A problem",
  decision: "A decision",
  learning_ai: "Learning AI itself",
};

const NEXT_LABELS: Record<string, string> = {
  clear: "Yes — clear",
  sort_of: "Sort of",
  not_yet: "Not yet",
};

const STARTERS = [
  "I have an idea but don't know where to start",
  "How much does it cost to start a small business?",
  "What is AI, in plain words?",
  "I'm stuck on a decision and keep going back and forth",
];

function newSessionId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `s-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

function loadThread(): Message[] {
  try {
    const raw = localStorage.getItem(THREAD_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is Message =>
          typeof m === "object" &&
          m !== null &&
          ((m as Message).role === "user" ||
            (m as Message).role === "counselor") &&
          typeof (m as Message).text === "string",
      )
      .map((m) => {
        const sources = (m as Message).sources;
        if (
          Array.isArray(sources) &&
          sources.every(
            (s) =>
              typeof s === "object" &&
              s !== null &&
              typeof (s as { title: unknown }).title === "string" &&
              typeof (s as { url: unknown }).url === "string",
          )
        ) {
          return { ...m, sources };
        }
        return { role: m.role, text: m.text };
      });
  } catch {
    return [];
  }
}

function getOrCreateSessionId(): string {
  try {
    const existing = localStorage.getItem(SESSION_KEY);
    if (existing) return existing;
    const id = newSessionId();
    localStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    return newSessionId();
  }
}

function label(map: Record<string, string>, value: string): string {
  return map[value] ?? value;
}

export function App() {
  const [view, setView] = useState<"counsel" | "numbers" | "about">("counsel");
  const numbers = useQuery({
    queryKey: ["numbers"],
    queryFn: () => api.getNumbers({}),
  });

  return (
    <div className="min-h-screen bg-[var(--bg)] font-[family-name:var(--font-body)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <nav
        aria-label="Site sections"
        className="mx-auto flex w-full max-w-3xl gap-2 px-4 pt-4"
      >
        {(
          [
            ["counsel", "Counsel"],
            ["numbers", "The numbers"],
            ["about", "About & terms"],
          ] as const
        ).map(([key, text]) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            aria-pressed={view === key}
            className={`min-h-11 flex-1 border-b-2 px-2 py-2 text-sm font-medium ${
              view === key
                ? "border-[var(--accent)] text-[var(--accent)]"
                : "border-[var(--border)] text-[var(--dim)]"
            }`}
          >
            {text}
          </button>
        ))}
      </nav>

      <main className="mx-auto w-full max-w-3xl px-4 pb-16">
        {view === "counsel" && (
          <CounselView
            remaining={numbers.data?.capacity.remainingToday}
            searchCapacity={numbers.data?.searchCapacity}
          />
        )}
        {view === "numbers" && (
          <NumbersView
            data={numbers.data}
            isPending={numbers.isPending}
            isError={numbers.isError}
            onGoCounsel={() => setView("counsel")}
          />
        )}
        {view === "about" && <AboutView />}
      </main>
    </div>
  );
}

function CounselView({
  remaining,
  searchCapacity,
}: {
  remaining: number | undefined;
  searchCapacity: Numbers["searchCapacity"] | undefined;
}) {
  const queryClient = useQueryClient();
  const [thread, setThread] = useState<Message[]>(() => loadThread());
  const [sessionId, setSessionId] = useState<string>(() =>
    getOrCreateSessionId(),
  );
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [plan, setPlan] = useState<string | null>(() => {
    try {
      return localStorage.getItem(PLAN_KEY);
    } catch {
      return null;
    }
  });
  const [planTopic, setPlanTopic] = useState<Topic | null>(() => {
    try {
      const raw = localStorage.getItem(PLAN_TOPIC_KEY);
      return raw && raw in TOPIC_LABELS ? (raw as Topic) : null;
    } catch {
      return null;
    }
  });
  const [sharedPlan, setSharedPlan] = useState<string | null>(() => {
    try {
      return localStorage.getItem(SHARED_KEY);
    } catch {
      return null;
    }
  });
  const [tapped, setTapped] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TAPPED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [confirmClear, setConfirmClear] = useState(false);
  const [answers, setAnswers] = useState<FormAnswers>(() => loadAnswers());
  const [searchDraft, setSearchDraft] = useState("");
  const [originalQuestion, setOriginalQuestion] = useState<string | null>(null);
  const [editedQuestion, setEditedQuestion] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const startedRef = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLElement>(null);

  const gate = gateFromAnswers(answers);
  const searchUsedUp =
    searchCapacity !== undefined && searchCapacity.remainingToday <= 0;

  function updateAnswers(next: FormAnswers) {
    setAnswers(next);
    try {
      localStorage.setItem(FORM_ANSWERS_KEY, JSON.stringify(next));
    } catch {
      // Non-fatal: the on-screen answers still drive the gate this visit.
    }
  }

  // Count one anonymous visit per browser session.
  useEffect(() => {
    try {
      if (!sessionStorage.getItem(VISIT_KEY)) {
        sessionStorage.setItem(VISIT_KEY, "1");
        void api.recordVisit({});
      }
    } catch {
      // Counting is best-effort; the counsel itself never depends on it.
    }
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [thread]);

  const hasCounselorReply = thread.some((m) => m.role === "counselor");
  const dayUsedUp = remaining !== undefined && remaining <= 0;

  // Applies one counsel-style result to the thread. Returns false when
  // the call was paced and nothing was appended, so the caller keeps the
  // visitor's text where it is.
  function applyCounselResult(
    userText: string,
    history: Message[],
    result: CounselResult,
    pacedMessage: string,
  ): boolean {
    if (result.status === "paced") {
      setNotice(pacedMessage);
      return false;
    }
    setNotice(null);
    setSendError(null);
    const next: Message[] = [...history, { role: "user", text: userText }];
    if (result.reply) {
      const replyMessage: Message = { role: "counselor", text: result.reply };
      if (result.sources && result.sources.length > 0) {
        replyMessage.sources = result.sources;
      }
      next.push(replyMessage);
    }
    setThread(next);
    try {
      localStorage.setItem(THREAD_KEY, JSON.stringify(next));
    } catch {
      // Private-mode storage failures leave the on-screen thread intact.
    }
    if (result.planOffered && result.reply) {
      setPlan(result.reply);
      setPlanTopic(result.topic ?? null);
      try {
        localStorage.setItem(PLAN_KEY, result.reply);
        if (result.topic) {
          localStorage.setItem(PLAN_TOPIC_KEY, result.topic);
        } else {
          localStorage.removeItem(PLAN_TOPIC_KEY);
        }
      } catch {
        // Same as above.
      }
    }
    void queryClient.invalidateQueries({ queryKey: ["numbers"] });
    return true;
  }

  const counselMutation = useMutation({
    mutationFn: async (vars: { message: string; history: Message[] }) => {
      if (!startedRef.current) {
        startedRef.current = true;
        await api.startSession({ sessionId });
      }
      return api.counsel({
        sessionId,
        message: vars.message,
        history: vars.history.map((m) => ({ role: m.role, text: m.text })),
      });
    },
    onSuccess: (result: CounselResult, vars) => {
      const applied = applyCounselResult(
        vars.message,
        vars.history,
        result,
        `One moment — the counselor answers everyone in turn. Give it about ${result.retryAfterSeconds ?? 4} seconds and send again; your words are still in the box below.`,
      );
      if (applied) setDraft("");
    },
    onError: (error) => {
      setSendError(
        error instanceof Error
          ? error.message
          : "Something went wrong sending that. Please try again.",
      );
    },
  });

  const refineMutation = useMutation({
    mutationFn: async (vars: { question: string }) => {
      if (!startedRef.current) {
        startedRef.current = true;
        await api.startSession({ sessionId });
      }
      return api.refineQuestion({
        sessionId,
        question: vars.question,
        form: formPayload(answers),
      });
    },
    onSuccess: (result: RefineResult, vars) => {
      if (result.status === "paced") {
        setSearchNotice(
          `One moment — the counselor answers everyone in turn. Give it about ${result.retryAfterSeconds ?? 4} seconds and try again; your question is still in the box.`,
        );
        return;
      }
      if (result.status === "ok" && result.editedQuestion) {
        setSearchNotice(null);
        setOriginalQuestion(vars.question);
        setEditedQuestion(result.editedQuestion);
        return;
      }
      setSearchNotice(
        result.message ??
          "The question couldn't be shaped just now. Please try again.",
      );
    },
    onError: (error) => {
      setSearchNotice(
        error instanceof Error
          ? error.message
          : "Something went wrong shaping that question. Please try again.",
      );
    },
  });

  const searchedMutation = useMutation({
    mutationFn: async (vars: { editedQuestion: string }) => {
      if (!startedRef.current) {
        startedRef.current = true;
        await api.startSession({ sessionId });
      }
      return api.searchedCounsel({
        sessionId,
        editedQuestion: vars.editedQuestion,
        form: formPayload(answers),
        history: thread.map((m) => ({ role: m.role, text: m.text })),
      });
    },
    onSuccess: (result: CounselResult, vars) => {
      const applied = applyCounselResult(
        vars.editedQuestion,
        thread,
        result,
        `One moment — give it about ${result.retryAfterSeconds ?? 4} seconds and run the searched answer again; the edited question is still here.`,
      );
      if (applied) {
        setEditedQuestion(null);
        setOriginalQuestion(null);
        setSearchDraft("");
        setSearchNotice(null);
      }
    },
    onError: (error) => {
      setSearchNotice(
        error instanceof Error
          ? error.message
          : "Something went wrong running that searched answer. Please try again.",
      );
    },
  });

  const usefulnessMutation = useMutation({
    mutationFn: async (rating: "yes" | "partly" | "no") =>
      api.recordUsefulness({ rating }),
    onSuccess: () => {
      setTapped(true);
      try {
        localStorage.setItem(TAPPED_KEY, "1");
      } catch {
        // Non-fatal.
      }
      void queryClient.invalidateQueries({ queryKey: ["numbers"] });
    },
    onError: (error) => {
      setNotice(
        error instanceof Error
          ? error.message
          : "That tap didn't go through — thank you for trying.",
      );
    },
  });

  const shareMutation = useMutation({
    // Sharing sends only the pattern: the shared count (always), the
    // plan's topic when the counselor classified that reply, and the
    // visitor's usefulness answer from the general form when they gave
    // one. The plan text itself never leaves this device — the planText
    // argument is used only to remember, locally, which plan was shared.
    mutationFn: async (planText: string) => {
      void planText;
      return api.shareSnapshot({
        ...(planTopic ? { topic: planTopic } : {}),
        ...(answers.useful ? { useful: answers.useful } : {}),
      });
    },
    onSuccess: (_data, planText) => {
      setSharedPlan(planText);
      try {
        localStorage.setItem(SHARED_KEY, planText);
      } catch {
        // Non-fatal.
      }
      void queryClient.invalidateQueries({ queryKey: ["numbers"] });
    },
    onError: (error) => {
      setNotice(
        error instanceof Error
          ? error.message
          : "Sharing didn't go through. Your copy is still saved on this device.",
      );
    },
  });

  function send(message: string) {
    const text = message.trim();
    if (!text || counselMutation.isPending) return;
    setNotice(null);
    setSendError(null);
    counselMutation.mutate({ message: text, history: thread });
  }

  function startFresh() {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    const id = newSessionId();
    setThread([]);
    setPlan(null);
    setPlanTopic(null);
    setSharedPlan(null);
    setTapped(false);
    setDraft("");
    setNotice(null);
    setSendError(null);
    setConfirmClear(false);
    setAnswers(EMPTY_ANSWERS);
    setSearchDraft("");
    setOriginalQuestion(null);
    setEditedQuestion(null);
    setSearchNotice(null);
    setSessionId(id);
    startedRef.current = false;
    try {
      localStorage.removeItem(THREAD_KEY);
      localStorage.removeItem(PLAN_KEY);
      localStorage.removeItem(PLAN_TOPIC_KEY);
      localStorage.removeItem(SHARED_KEY);
      localStorage.removeItem(TAPPED_KEY);
      localStorage.removeItem(FORM_KEY);
      localStorage.removeItem(FORM_ANSWERS_KEY);
      localStorage.setItem(SESSION_KEY, id);
    } catch {
      // Non-fatal.
    }
  }

  function saveCopy() {
    if (!plan) return;
    const blob = new Blob(
      [`CounselEd — your plan\n\n${plan}\n`],
      { type: "text/plain" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "counseled-plan.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <header className="pt-8 pb-6">
        <h1 className="font-[family-name:var(--font-display)] text-3xl leading-tight sm:text-4xl">
          Answers and options, for people starting out.
        </h1>
        <p className="mt-3 max-w-xl text-base text-[var(--dim)]">
          CounselEd is a free counselor for beginners — bring an idea, a
          problem, a decision, or a question about AI itself, and leave with
          a next step. No account, no paywall.
        </p>
        <p className="mt-4 inline-block rounded-full bg-[var(--accent-soft)] px-3 py-1 text-sm font-medium text-[var(--accent)]">
          {dayUsedUp
            ? "Free — today's free capacity is used up; the counselor returns tomorrow"
            : remaining !== undefined
              ? `Free — runs on free-tier capacity only · ${remaining} of today's answers left`
              : "Free — runs on free-tier capacity only"}
        </p>
        <p className="mt-3 text-sm text-[var(--dim)]">
          Your conversation stays on your device. The site keeps counts and
          patterns only — never your words.
        </p>
        <p className="mt-5 max-w-xl text-base">
          <strong className="font-semibold">What free means for this build:</strong>{" "}
          basic counsel is free for everyone — no account, no form, nothing
          to pay, ever. Searched answers run on a smaller daily allowance —
          30 a day, the free search tier's real allowance — so they ask one
          thing in exchange: the general form below, filled in to 75%.
          Nothing here can bill anyone — when a day's free capacity is used
          up, the counselor says so and closes until tomorrow. And there is
          nothing here to breach: no accounts, no passwords, no stored
          conversations.
        </p>
      </header>

      <section aria-label="Conversation with the counselor">
        {thread.length === 0 ? (
          <div className="border-y border-[var(--border)] py-6">
            <p className="font-[family-name:var(--font-display)] text-lg">
              Where are you stuck? Ask in your own words — or start with one
              of these:
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  disabled={counselMutation.isPending}
                  className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-left text-base disabled:opacity-50"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5 border-y border-[var(--border)] py-6">
            {thread.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] rounded-[var(--radius)] bg-[var(--accent-soft)] px-4 py-3">
                    <p className="whitespace-pre-wrap text-base">{m.text}</p>
                  </div>
                </div>
              ) : (
                <div key={i} className="max-w-[92%]">
                  <p className="text-xs font-semibold tracking-wide text-[var(--accent)] uppercase">
                    CounselEd
                  </p>
                  <p className="mt-1 font-[family-name:var(--font-display)] text-lg whitespace-pre-wrap">
                    {m.text}
                  </p>
                  {m.sources && m.sources.length > 0 && (
                    <div className="mt-3">
                      <p className="text-xs font-semibold tracking-wide text-[var(--dim)] uppercase">
                        Sources for this answer
                      </p>
                      <ul className="mt-1 flex flex-col gap-1">
                        {m.sources.map((s, j) => (
                          <li key={j} className="text-sm">
                            <a
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[var(--accent)] underline"
                            >
                              {s.title}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ),
            )}
            {counselMutation.isPending && (
              <p className="text-sm text-[var(--dim)]">
                The counselor is thinking…
              </p>
            )}
            <div ref={endRef} />
          </div>
        )}

        {notice && (
          <p
            role="status"
            className="mt-4 rounded-[var(--radius)] bg-[var(--ochre-soft)] px-4 py-3 text-base text-[var(--ochre)]"
          >
            {notice}
          </p>
        )}
        {sendError && (
          <p role="alert" className="mt-4 text-base text-red-700 dark:text-red-400">
            {sendError}
          </p>
        )}

        <form
          className="mt-5"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft);
          }}
        >
          <label htmlFor="counsel-message" className="text-sm font-medium">
            Ask the counselor
          </label>
          <textarea
            id="counsel-message"
            {...FIELDS.counsel.message}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            placeholder="Type your question in your own words…"
            className="mt-2 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base"
          />
          <div className="mt-3 flex items-center gap-3">
            <button
              type="submit"
              disabled={counselMutation.isPending || draft.trim().length === 0}
              className="min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-6 py-2 text-base font-semibold text-white disabled:opacity-50 dark:text-[#101613]"
            >
              {counselMutation.isPending ? "Asking…" : "Ask"}
            </button>
            {thread.length > 0 && (
              <button
                type="button"
                onClick={startFresh}
                className="min-h-11 px-3 py-2 text-sm text-[var(--dim)] underline"
              >
                {confirmClear
                  ? "Tap again to clear this conversation"
                  : "Start a new conversation"}
              </button>
            )}
          </div>
        </form>
      </section>

      {hasCounselorReply && !tapped && (
        <section
          aria-label="Was this useful"
          className="mt-10 border-t border-[var(--border)] pt-6"
        >
          <p className="font-[family-name:var(--font-display)] text-lg">
            Was this useful?
          </p>
          <div className="mt-3 flex gap-2">
            {(
              [
                ["yes", "Yes"],
                ["partly", "Partly"],
                ["no", "No"],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                disabled={usefulnessMutation.isPending}
                onClick={() => usefulnessMutation.mutate(value)}
                className="min-h-11 flex-1 rounded-[var(--radius)] border border-[var(--ochre)] bg-[var(--ochre-soft)] px-4 py-2 text-base font-medium text-[var(--ochre)] disabled:opacity-50"
              >
                {text}
              </button>
            ))}
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">
            One tap, counted anonymously. It's the number CounselEd's future
            runs on.
          </p>
        </section>
      )}
      {hasCounselorReply && tapped && (
        <p className="mt-10 border-t border-[var(--border)] pt-6 text-base text-[var(--dim)]">
          Thank you — your tap is counted on the numbers page.
        </p>
      )}

      {plan && (
        <section
          aria-label="Your plan"
          className="mt-10 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5"
        >
          <h2 className="font-[family-name:var(--font-display)] text-xl">
            Your next step
          </h2>
          <p className="mt-2 font-[family-name:var(--font-display)] text-lg whitespace-pre-wrap">
            {plan}
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              onClick={saveCopy}
              className="min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-4 py-2 text-base font-medium text-white dark:text-[#101613]"
            >
              Save a copy on this device
            </button>
            {sharedPlan === plan ? (
              <p className="flex min-h-11 items-center px-2 text-base text-[var(--accent)]">
                Shared — thank you. Only the pattern was counted; your words
                stayed on this device.
              </p>
            ) : (
              <button
                type="button"
                disabled={shareMutation.isPending}
                onClick={() => shareMutation.mutate(plan)}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--accent)] px-4 py-2 text-base font-medium text-[var(--accent)] disabled:opacity-50"
              >
                {shareMutation.isPending
                  ? "Sharing…"
                  : "Share the pattern with CounselEd"}
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                formRef.current?.scrollIntoView({ behavior: "smooth" })
              }
              className="min-h-11 px-3 py-2 text-base text-[var(--dim)] underline"
            >
              Answer the general form
            </button>
          </div>
          <p className="mt-3 text-sm text-[var(--dim)]">
            Sharing is your choice, never a default. Sharing sends only the
            pattern — a count of one shared snapshot, the plan's topic when
            the counselor classified that reply, and whether it helped when
            you answered that question on the general form — counted
            anonymously. Your plan's words are never sent and never stored.
          </p>
        </section>
      )}

      <div ref={formRef}>
        <GeneralForm
          answers={answers}
          onChange={updateAnswers}
          gate={gate}
          onGoSearch={() =>
            searchRef.current?.scrollIntoView({ behavior: "smooth" })
          }
        />
      </div>

      <section
        ref={searchRef}
        aria-label="Searched answers"
        className="mt-10 border-t border-[var(--border)] pt-6"
      >
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          Searched answers
        </h2>
        <p className="mt-2 max-w-xl text-base text-[var(--dim)]">
          The counsel above is free for everyone — no form, no account. A
          searched answer goes further and costs more to run, so it asks
          one thing in exchange: the general form above, filled in to at
          least 75% — four of its five questions. Then the counselor takes
          your question and your form answers and edits your question into
          a well-rounded one. You see the edited question first, and that
          question — not your rough draft — is what the searched answer
          runs on.
        </p>
        {searchCapacity !== undefined && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            {searchUsedUp
              ? `Today's ${searchCapacity.capPerDay} searched answers are used up — they return tomorrow. Basic counsel above stays open.`
              : `${searchCapacity.remainingToday} of today's ${searchCapacity.capPerDay} searched answers left.`}
          </p>
        )}

        {!gate.unlocked ? (
          <div className="mt-4">
            <p className="text-base">
              Your general form is at {gate.percent}% — {gate.answeredCount}{" "}
              of {gate.fieldCount} questions answered. Searched answers
              unlock at 75%.
            </p>
            <button
              type="button"
              onClick={() =>
                formRef.current?.scrollIntoView({ behavior: "smooth" })
              }
              className="mt-3 min-h-11 rounded-[var(--radius)] border border-[var(--accent)] px-5 py-2 text-base font-medium text-[var(--accent)]"
            >
              Go to the general form
            </button>
          </div>
        ) : editedQuestion ? (
          <div className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
            <h3 className="font-[family-name:var(--font-display)] text-xl">
              Your question, edited by the counselor
            </h3>
            {originalQuestion && (
              <p className="mt-3 text-sm text-[var(--dim)]">
                You asked: “{originalQuestion}”
              </p>
            )}
            <p className="mt-2 font-[family-name:var(--font-display)] text-lg">
              {editedQuestion}
            </p>
            <p className="mt-3 text-sm text-[var(--dim)]">
              This edited question is the one the searched answer runs on.
              It joins the conversation above, so the answer lands where
              you're already reading.
            </p>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={searchedMutation.isPending}
                onClick={() =>
                  searchedMutation.mutate({ editedQuestion })
                }
                className="min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-5 py-2 text-base font-semibold text-white disabled:opacity-50 dark:text-[#101613]"
              >
                {searchedMutation.isPending
                  ? "Running the searched answer…"
                  : "Run the searched answer"}
              </button>
              <button
                type="button"
                disabled={searchedMutation.isPending}
                onClick={() => {
                  setEditedQuestion(null);
                  setOriginalQuestion(null);
                  setSearchNotice(null);
                }}
                className="min-h-11 px-3 py-2 text-base text-[var(--dim)] underline disabled:opacity-50"
              >
                Start over with a different question
              </button>
            </div>
          </div>
        ) : (
          <form
            className="mt-4"
            onSubmit={(e) => {
              e.preventDefault();
              const q = searchDraft.trim();
              if (!q || refineMutation.isPending) return;
              setSearchNotice(null);
              refineMutation.mutate({ question: q });
            }}
          >
            <label htmlFor="search-question" className="text-sm font-medium">
              Your question, in your own words — the counselor will shape it
            </label>
            <textarea
              id="search-question"
              {...FIELDS.refineQuestion.question}
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              rows={3}
              placeholder="Ask it roughly — shaping it is the counselor's job…"
              className="mt-2 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base"
            />
            <button
              type="submit"
              disabled={
                refineMutation.isPending || searchDraft.trim().length === 0
              }
              className="mt-3 min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-6 py-2 text-base font-semibold text-white disabled:opacity-50 dark:text-[#101613]"
            >
              {refineMutation.isPending
                ? "Shaping your question…"
                : "Shape my question"}
            </button>
          </form>
        )}

        {searchNotice && (
          <p
            role="status"
            className="mt-4 rounded-[var(--radius)] bg-[var(--ochre-soft)] px-4 py-3 text-base text-[var(--ochre)]"
          >
            {searchNotice}
          </p>
        )}
      </section>
    </div>
  );
}

function ChipGroup(props: {
  legend: string;
  options: readonly (readonly [string, string])[];
  value: string | null;
  onChange: (value: string) => void;
}) {
  return (
    <fieldset>
      <legend className="text-base font-medium">{props.legend}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {props.options.map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={props.value === value}
            onClick={() => props.onChange(value)}
            className={`min-h-11 rounded-full border px-4 py-2 text-base ${
              props.value === value
                ? "border-[var(--accent)] bg-[var(--accent)] text-white dark:text-[#101613]"
                : "border-[var(--border)] bg-[var(--surface)]"
            }`}
          >
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function GeneralForm({
  answers,
  onChange,
  gate,
  onGoSearch,
}: {
  answers: FormAnswers;
  onChange: (next: FormAnswers) => void;
  gate: GateStatus;
  onGoSearch: () => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const submitMutation = useMutation({
    mutationFn: async () => api.submitFeedbackForm(formPayload(answers)),
    onSuccess: (result) => {
      setSavedNote(
        result.gate.unlocked
          ? `Saved — your form is at ${result.gate.percent}%, and searched answers are unlocked.`
          : `Saved — your form is at ${result.gate.percent}%. Searched answers unlock at 75% (four of five).`,
      );
      void queryClient.invalidateQueries({ queryKey: ["numbers"] });
    },
    onError: (err) => {
      setError(
        err instanceof Error
          ? err.message
          : "That didn't go through. Please try again.",
      );
    },
  });

  return (
    <section
      aria-label="The general form"
      className="mt-10 border-t border-[var(--border)] pt-6"
    >
      <h2 className="font-[family-name:var(--font-display)] text-2xl">
        The general form
      </h2>
      <p className="mt-2 text-base text-[var(--dim)]">
        Five quick questions, all taps and one optional line. No name, no
        email — the answers are counted as patterns, worth nothing to sell
        and a great deal to steer by. Basic counsel never asks for this
        form. It does two jobs: it shows what beginners actually struggle
        with, and at 75% — four of five answered — it unlocks searched
        answers, because your answers are the context the counselor uses
        to shape your question into a well-rounded one.
      </p>
      <p className="mt-3 text-base font-medium" role="status">
        {gate.answeredCount} of {gate.fieldCount} answered — {gate.percent}%
        {gate.unlocked
          ? " · Searched answers are unlocked."
          : " · Searched answers unlock at 75%."}
      </p>
      {gate.unlocked && (
        <button
          type="button"
          onClick={onGoSearch}
          className="mt-2 min-h-11 px-1 py-2 text-base text-[var(--accent)] underline"
        >
          Go to searched answers
        </button>
      )}
      <form
        className="mt-6 flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (answeredCount(answers) === 0) {
            setError(
              "Tap at least one answer first — the form saves at any completion, and searched answers unlock at four of five.",
            );
            return;
          }
          setError(null);
          setSavedNote(null);
          submitMutation.mutate();
        }}
      >
        <ChipGroup
          legend="1. What best describes you?"
          options={[
            ["just_starting", "Just starting out"],
            ["running_small", "Running something small"],
            ["student", "Student"],
            ["just_curious", "Just curious"],
          ]}
          value={answers.who}
          onChange={(v) => onChange({ ...answers, who: v as Who })}
        />
        <ChipGroup
          legend="2. What did you come in with?"
          options={[
            ["idea", "An idea"],
            ["problem", "A problem"],
            ["decision", "A decision"],
            ["learning_ai", "Learning AI itself"],
          ]}
          value={answers.cameWith}
          onChange={(v) => onChange({ ...answers, cameWith: v as CameWith })}
        />
        <ChipGroup
          legend="3. Do you have a next step now?"
          options={[
            ["clear", "Yes — clear"],
            ["sort_of", "Sort of"],
            ["not_yet", "Not yet"],
          ]}
          value={answers.nextStep}
          onChange={(v) => onChange({ ...answers, nextStep: v as NextStep })}
        />
        <div>
          <label htmlFor="confusion-line" className="text-base font-medium">
            4. What was the most confusing part?{" "}
            <span className="font-normal text-[var(--dim)]">(optional)</span>
          </label>
          <input
            id="confusion-line"
            type="text"
            {...FIELDS.submitFeedbackForm.confusionText}
            value={answers.confusion}
            onChange={(e) => onChange({ ...answers, confusion: e.target.value })}
            placeholder="One line is plenty"
            className="mt-2 min-h-11 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base"
          />
          <p className="mt-2 text-sm text-[var(--dim)]">
            This line is counted into a theme — where beginners get stuck —
            and then discarded. The line itself is never stored or shown.
            When you ask for a searched answer, the counselor may use it,
            once, to shape your question; it is not kept then either.
          </p>
        </div>
        <ChipGroup
          legend="5. Was this useful?"
          options={[
            ["yes", "Yes"],
            ["partly", "Partly"],
            ["no", "No"],
          ]}
          value={answers.useful}
          onChange={(v) => onChange({ ...answers, useful: v as Useful })}
        />
        {error && (
          <p role="alert" className="text-base text-red-700 dark:text-red-400">
            {error}
          </p>
        )}
        {savedNote && (
          <p role="status" className="text-base text-[var(--accent)]">
            {savedNote}
          </p>
        )}
        <div>
          <button
            type="submit"
            disabled={submitMutation.isPending}
            className="min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-6 py-2 text-base font-semibold text-white disabled:opacity-50 dark:text-[#101613]"
          >
            {submitMutation.isPending ? "Saving…" : "Save answers"}
          </button>
        </div>
      </form>
    </section>
  );
}

function StatBlock({ labelText, value }: { labelText: string; value: number }) {
  return (
    <div className="border-t-2 border-[var(--accent)] pt-3">
      <p className="font-[family-name:var(--font-display)] text-4xl">{value}</p>
      <p className="mt-1 text-sm text-[var(--dim)]">{labelText}</p>
    </div>
  );
}

function BreakdownList({
  title,
  rows,
  labels,
}: {
  title: string;
  rows: { value: string; count: number }[];
  labels: Record<string, string>;
}) {
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((r) => r.count), 1);
  return (
    <div>
      <h3 className="font-[family-name:var(--font-display)] text-xl">{title}</h3>
      <ul className="mt-3 flex flex-col gap-2">
        {rows.map((r) => (
          <li key={r.value} className="flex items-center gap-3">
            <span className="w-44 shrink-0 text-base">
              {label(labels, r.value)}
            </span>
            <span
              aria-hidden
              className="h-3 rounded bg-[var(--accent)]"
              style={{ width: `${Math.max(4, (r.count / max) * 40)}%` }}
            />
            <span className="text-base font-medium">{r.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NumbersView({
  data,
  isPending,
  isError,
  onGoCounsel,
}: {
  data: Numbers | undefined;
  isPending: boolean;
  isError: boolean;
  onGoCounsel: () => void;
}) {
  if (isPending) {
    return <p className="pt-10 text-base text-[var(--dim)]">Loading the numbers…</p>;
  }
  if (isError || !data) {
    return (
      <p className="pt-10 text-base text-[var(--dim)]">
        The numbers couldn't load just now. The counselor is unaffected —
        please try this page again in a moment.
      </p>
    );
  }
  const t = data.totals;
  const taps = t.usefulYes + t.usefulPartly + t.usefulNo;
  const pct = (n: number) => (taps > 0 ? Math.round((n / taps) * 100) : 0);
  const nothingYet =
    t.visits === 0 && t.sessions === 0 && t.counselReplies === 0;

  return (
    <div className="pt-8">
      <h1 className="font-[family-name:var(--font-display)] text-3xl leading-tight sm:text-4xl">
        The numbers, in the open
      </h1>
      <p className="mt-3 max-w-xl text-base text-[var(--dim)]">
        Everything CounselEd learns, it learns in patterns: counts and
        themes, never anyone's words. This page is that learning, live — the
        same page anyone can check, including a university, when the time
        comes.
      </p>

      {nothingYet && (
        <div className="mt-6 rounded-[var(--radius)] bg-[var(--accent-soft)] px-4 py-4">
          <p className="text-base">
            Nothing counted yet — the counters start with the first real
            visitor, and everything here will be real because it's counted
            as it happens.
          </p>
          <button
            type="button"
            onClick={onGoCounsel}
            className="mt-3 min-h-11 rounded-[var(--radius)] bg-[var(--accent)] px-5 py-2 text-base font-medium text-white dark:text-[#101613]"
          >
            Be the first conversation
          </button>
        </div>
      )}

      <section aria-label="Totals" className="mt-8 grid grid-cols-2 gap-5 sm:grid-cols-3">
        <StatBlock labelText="Visits" value={t.visits} />
        <StatBlock labelText="Conversations started" value={t.sessions} />
        <StatBlock labelText="Answers given" value={t.counselReplies} />
        <StatBlock labelText="Searched answers given" value={t.searches} />
        <StatBlock labelText="Plans made" value={t.plans} />
        <StatBlock labelText="Snapshots shared by choice" value={t.snapshotsShared} />
        <StatBlock labelText="Feedback forms answered" value={t.formsSubmitted} />
      </section>

      <section aria-label="Usefulness" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          Was it useful?
        </h2>
        {taps === 0 ? (
          <p className="mt-2 text-base text-[var(--dim)]">
            No usefulness taps yet. After a conversation, one tap — yes,
            partly, or no — is the measure this service steers by.
          </p>
        ) : (
          <div className="mt-3">
            <div
              aria-hidden
              className="flex h-4 w-full overflow-hidden rounded"
            >
              <div
                className="bg-[var(--accent)]"
                style={{ width: `${pct(t.usefulYes)}%` }}
              />
              <div
                className="bg-[var(--ochre)]"
                style={{ width: `${pct(t.usefulPartly)}%` }}
              />
              <div
                className="bg-[var(--border)]"
                style={{ width: `${pct(t.usefulNo)}%` }}
              />
            </div>
            <p className="mt-2 text-base">
              Yes {pct(t.usefulYes)}% · Partly {pct(t.usefulPartly)}% · No{" "}
              {pct(t.usefulNo)}% — from {taps} {taps === 1 ? "tap" : "taps"}
            </p>
          </div>
        )}
      </section>

      <section aria-label="Today" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">Today</h2>
        <p className="mt-2 text-base">
          {data.today.counselReplies} answers given ·{" "}
          {data.capacity.remainingToday} of today's {data.capacity.capPerDay}{" "}
          free-capacity answers left. When the day's capacity is used up,
          the counselor closes honestly until tomorrow — it never quietly
          starts spending money.
        </p>
        <p className="mt-2 text-base">
          {data.today.searches} searched answers given ·{" "}
          {data.searchCapacity.remainingToday} of today's{" "}
          {data.searchCapacity.capPerDay} searched answers left. That cap
          is the free search tier's real allowance: the free tier provides
          1,000 search credits a month, one basic search runs per searched
          answer, so 30 a day keeps the month inside that pool. Each
          searched answer runs on a question the counselor shaped from the
          visitor's own question and their general-form answers.
        </p>
      </section>

      <section aria-label="Patterns" className="mt-10 flex flex-col gap-8">
        <BreakdownList
          title="What people are bringing"
          rows={data.topics}
          labels={TOPIC_LABELS}
        />
        <BreakdownList
          title="Where beginners get stuck — themes"
          rows={data.confusionThemes}
          labels={THEME_LABELS}
        />
        <BreakdownList title="Who's coming" rows={data.who} labels={WHO_LABELS} />
        <BreakdownList
          title="What they come in with"
          rows={data.cameWith}
          labels={CAME_LABELS}
        />
        <BreakdownList
          title="Do they leave with a next step?"
          rows={data.nextStep}
          labels={NEXT_LABELS}
        />
      </section>

      <p className="mt-10 border-t border-[var(--border)] pt-5 text-sm text-[var(--dim)]">
        How to read this page: conversations are never stored, so there is
        nothing here to quote anyone with. The written lines from the
        feedback form are counted into themes and discarded — the themes
        above are all that remains of them.
      </p>
    </div>
  );
}

function AboutView() {
  return (
    <div className="pt-8">
      <h1 className="font-[family-name:var(--font-display)] text-3xl leading-tight sm:text-4xl">
        About CounselEd
      </h1>
      <p className="mt-3 max-w-xl text-base text-[var(--dim)]">
        A free AI counselor for beginners and confused people who care about
        what they're doing. Answers and options first; a plan when you're
        ready for one.
      </p>

      <section aria-label="Settled decisions" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          Pilot decisions — settled
        </h2>
        <dl className="mt-4 flex flex-col gap-4">
          {[
            ["Name", "CounselEd — Answers and Options."],
            ["Home", "Its own solo site — this page. Anyone walks in; no account, no paywall."],
            ["First audience", "LinkedIn."],
            [
              "University timing",
              "Not yet. Once the working site is live, data is coming in, and the data shows it's useful — soon afterwards. The numbers page is the evidence that timing runs on.",
            ],
            [
              "Launch order",
              "Pilot first, then the owner's copy approval, then public — the site and the open-source repo together.",
            ],
            [
              "Search gate",
              "Basic counsel is free and ungated for everyone. Searched answers unlock when the general form is filled in to 75% — four of its five questions — and the counselor edits the visitor's question using the form's context into a well-rounded question, shown to the visitor; that edited question is what the searched answer runs on.",
            ],
          ].map(([term, def]) => (
            <div key={term} className="border-t border-[var(--border)] pt-3">
              <dt className="text-sm font-semibold tracking-wide uppercase">
                {term}
              </dt>
              <dd className="mt-1 text-base">{def}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-label="What free means for this build" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          What free means for this build
        </h2>
        <div className="mt-3 flex flex-col gap-3 text-base">
          <p>
            Free means the service runs only on free capacity, at an AI
            service level: the counselor's answers and the searched answers
            both draw on daily allowances that cost nothing and cannot bill
            anyone. When an allowance is used up, that part of the service
            says so honestly and closes until tomorrow.
          </p>
          <p>
            Basic counsel is free and ungated — anyone can ask, no form, no
            account. Searched answers are gated by the general form at 75%
            completion. That is not a paywall: the form's context is what
            lets the counselor turn a rough question into a well-rounded
            one, and searched answers are the scarcer resource, so the
            exchange is stated here, upfront — the form's answers, counted
            as patterns, in return for the search.
          </p>
          <p>
            Security here is by design, not by patch: there are no accounts
            to take over, no passwords to leak, and no stored conversations
            to breach. The gate is a quality filter; the pacing and the
            daily caps are the actual security.
          </p>
          <p>
            In this build, a searched answer runs a live web search on
            the edited question and answers from the sources it finds,
            which are shown with the answer. The gate, the edited
            question, and the daily search cap — 30 searched answers a
            day, the free search tier's real allowance — are the deal:
            the form's context shapes the question, and the search runs
            on that question alone.
          </p>
        </div>
      </section>

      <section aria-label="How the free service runs" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          How the free service runs
        </h2>
        <div className="mt-3 flex flex-col gap-3 text-base">
          <p>
            The counselor runs on free-tier capacity only. No paid access is
            attached anywhere as a fallback, so the service cannot spend
            money on its own: when the day's free capacity is used up, the
            counselor says so in its own voice and closes until tomorrow.
            The worst case is a closed door for the day — never a bill.
          </p>
          <p>
            Fair-use pacing answers everyone in turn, so one visitor — or
            one script — can't use up the day for everyone else. And there
            is nothing here worth stealing: no accounts, no passwords, and
            no stored conversations.
          </p>
          <p>
            Searched answers have their own, smaller daily allowance: 30 a
            day. That is the free search tier's real allowance — Tavily's
            free tier provides 1,000 search credits a month, and one basic
            search runs per searched answer, so 30 a day keeps the month
            inside that pool. Each one runs on a question the counselor
            edited from the visitor's question and their general-form
            answers — the edited question is shown to the visitor before
            anything runs on it.
          </p>
          <p>
            CounselEd carries the standing support line:{" "}
            <em>Support this work with Bitcoin.</em> Voluntary, and never a
            condition of getting help.
          </p>
        </div>
      </section>

      <section aria-label="Open source and licensing" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          Open source & licensing
        </h2>
        <div className="mt-3 flex flex-col gap-3 text-base">
          <p>
            The site is the front door. The software itself is open source
            under Apache 2.0,{" "}
            <a
              href="https://github.com/Lodestar010/counseled"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--accent)] underline"
            >
              published on GitHub
            </a>{" "}
            at launch — after the owner's copy approval, not during the
            pilot — so anyone can run their own. Apache 2.0 gives away the
            code, not the name: someone else's copy is their copy, never
            CounselEd.
          </p>
          <p>
            The paid work is the licensed version: CounselEd brought inside
            a company's own systems, enhanced and customized. Counsel free,
            implementation billed.
          </p>
          <p>
            CounselEd has asked Muse to sponsor the free tier's running
            capacity — credited here, in the flow of the service's own
            words, rather than in any advertisement or placement.
          </p>
        </div>
      </section>

      <section aria-label="Privacy" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          Privacy
        </h2>
        <p className="mt-3 text-base">
          Your conversations stay on your device — this page keeps your
          thread in your own browser, and the counselor's answers are never
          stored on the server. What the site keeps is patterns: anonymous
          counts, topic and theme tallies, and form answers as categories.
          That holds even for a snapshot you choose to share: only the
          pattern travels — a count of one shared snapshot, its topic when
          the counselor classified that reply, and whether it helped when
          you answered that question on the general form — counted
          anonymously. The snapshot's words never leave your device.
        </p>
      </section>

      <section aria-label="Terms of use" className="mt-10">
        <h2 className="font-[family-name:var(--font-display)] text-2xl">
          CounselEd — Terms of Use
        </h2>
        <div className="mt-3 flex flex-col gap-3 text-base">
          <p>
            CounselEd is a free counselor for learning and planning. It
            listens, searches, and suggests next steps — and when a plan
            takes shape, it tells you plainly what that plan will cost you
            in money and in time.
          </p>
          <p>
            What CounselEd is not. CounselEd is not a lawyer, accountant,
            doctor, or any other licensed professional, and its answers are
            education and information — not professional advice. For a live
            case, a filing, a diagnosis, or any decision with legal,
            medical, or financial consequences, a licensed professional in
            your state is the step. CounselEd will help you understand the
            territory and prepare your questions; the decision stays with
            you and your professional.
          </p>
          <p>
            Free, with fair use. CounselEd is free to use, with no account.
            Fair use means human use: one message at a time, up to about
            1,000 words per message, at a pace the service can sustain for
            everyone. Automated bulk use, scraping, and attempts to overload
            the service are not fair use, and access that breaks these terms
            may be limited or ended.
          </p>
          <p>
            Your conversations are yours. Your sessions and dialogue are
            stored on your own device. We do not keep your conversations,
            sell them, or share them. If you clear your device storage, they
            are gone — we cannot recover them for you.
          </p>
          <p>
            When you ask for a searched answer, your edited question — never your conversation — is sent to our search provider to find the sources. We chose a provider whose terms let us switch off storage and training use of those questions, and that switch is off.
          </p>
          <p>
            No promises. CounselEd works from sources it shows you, and it
            can still be wrong. Check anything important against the source
            before you act on it. CounselEd is provided as-is, without
            warranties of any kind.
          </p>
          <p>
            Liability. To the fullest extent the law allows, CounselEd and
            its owner are not liable for damages arising from use of the
            service or reliance on its answers. Nothing in these terms
            limits liability that cannot be limited by law.
          </p>
          <p>
            CounselEd is free to use. If you'd like it brought inside your
            own systems — a private model installation, configured to your
            work, or a complete stack built out into something deeper and
            larger — we license that work, and we're here for you. It runs
            on your own setup and stays yours to own. Ours stays free;
            yours is your own.
          </p>
          <p>
            Changes. These terms may be updated; the current version always
            lives at this page, and using CounselEd after an update means
            accepting the updated terms.
          </p>
        </div>
      </section>
    </div>
  );
}
