// CounselEd server actions — standalone Cloudflare Pages Function.
//
// A faithful port of the CounselEd Space's server actions to a single
// POST /actions endpoint. The client POSTs {action, args}; the response
// body is the action's result JSON, exactly the shapes the Space's
// actions returned.
//
// The shape the owner settled: the counselor runs on free-tier capacity
// only — there is no paid fallback anywhere in this file. A per-day
// reply cap (the free tier's daily limit, made visible) is the cost
// breaker: when it is reached, the counselor answers in its own voice
// that it is done for today. Per-session pacing keeps one visitor (or
// one script) from running the day's capacity out on everyone else.
//
// Privacy shape: conversation text arrives per call, is answered, and
// is never written to the database. What persists is patterns —
// counters, topic/theme enums, form-answer enums. A shared snapshot is
// minimized the same way: when a visitor explicitly opts in to share
// one, only its aggregate fields (topic and usefulness enums, plus the
// shared count) are kept; the snapshot's words are never sent to the
// server at all.
//
// Search gate: basic counsel is free and ungated for everyone.
// Searched answers are the scarce resource, so they are gated — the
// general form filled to at least 75% (6 of its 7 questions) unlocks
// them, and the counselor first edits the visitor's question using the
// form's context into a well-rounded question, shown to the visitor;
// that edited question — never the visitor's conversation — is what is
// sent to the search provider (Tavily, Search endpoint only, basic
// depth, one search per searched answer) and what the searched answer
// runs on. The gate is a quality filter, not a security wall: the
// pacing and daily caps below remain the actual security.
//
// Bindings and secrets (see SETUP.md):
//   env.AI            Workers AI binding — the counselor's engine.
//   env.DB            D1 database — counters, category counts, pacing.
//   env.TAVILY_API_KEY  Secret — the search provider key.
//
// Until env.DB is bound, the counting actions quietly no-op and the
// counselor answers "unavailable" in its own voice rather than run
// uncounted; the numbers page reads as all zeros. Nothing fails open
// into spending.

// ---------------------------------------------------------------------------
// Constants — carried over from the Space build unchanged.
// ---------------------------------------------------------------------------

// The free tier's daily capacity, expressed as counselor replies per
// Chicago day. Hitting it closes the door for the day; it never bills.
const DAILY_REPLY_CAP = 200;
// Fair-use pacing per session.
const MIN_GAP_MS = 4_000;
const MAX_MESSAGES_PER_SESSION = 40;
// Searched answers per Chicago day — the launch search tier's real
// allowance, made visible like the reply cap. Tavily's free tier
// provides 1,000 search credits a month, and one basic search runs per
// searched answer, so 30 a day keeps the month inside that pool.
const DAILY_SEARCH_CAP = 30;
// The general form has seven questions; searched answers unlock at 75%
// completion — six of the seven answered (five of seven is 71%, below
// the line).
const FORM_FIELD_COUNT = 7;
const GATE_REQUIRED_FIELDS = 6;

// The counselor's engine. The reply budget is 8192 tokens: this model
// thinks before it answers, and a smaller budget was measured cutting
// replies off mid-sentence in the pre-launch engine test.
const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const MAX_TOKENS = 8192;

const TOPICS = [
  "starting_out",
  "money_costs",
  "legal_basics",
  "tech_ai",
  "marketing_customers",
  "confidence_mindset",
  "other",
];

const CONFUSION_THEMES = [
  "where_to_start",
  "too_much_information",
  "money_worries",
  "legal_fear",
  "tech_overwhelm",
  "fear_of_mistakes",
  "no_time",
  "other",
];

const WHO_VALUES = ["just_starting", "running_small", "student", "just_curious"];
const CAME_WITH_VALUES = ["idea", "problem", "decision", "learning_ai"];
const NEXT_STEP_VALUES = ["clear", "sort_of", "not_yet"];
const USEFUL_VALUES = ["yes", "partly", "no"];
const REGION_VALUES = ["us", "canada", "uk", "eu", "elsewhere"];
const PURPOSE_VALUES = [
  "start_something",
  "fix_problem",
  "make_decision",
  "learn_something",
];
const STAGE_VALUES = ["not_started", "stuck", "nearly_there"];

const WHO_CONTEXT = {
  just_starting: "just starting out",
  running_small: "running something small already",
  student: "a student",
  just_curious: "exploring out of curiosity",
};
const CAME_WITH_CONTEXT = {
  idea: "an idea",
  problem: "a problem",
  decision: "a decision",
  learning_ai: "learning AI itself",
};
const REGION_CONTEXT = {
  us: "in the United States",
  canada: "in Canada",
  uk: "in the United Kingdom",
  eu: "in the European Union",
  elsewhere: "outside the US, Canada, the UK, and the EU",
};
const PURPOSE_CONTEXT = {
  start_something: "to start something",
  fix_problem: "to fix a problem",
  make_decision: "to make a decision",
  learn_something: "to learn something",
};
const STAGE_CONTEXT = {
  not_started: "they haven't started yet",
  stuck: "they have started and are stuck",
  nearly_there: "they are nearly there",
};

// ---------------------------------------------------------------------------
// System prompts — the Space build's texts, verbatim. The FORMAT notes
// are appended at call time (structured-output plumbing for the raw
// chat endpoint); the counselor's own words are unchanged.
// ---------------------------------------------------------------------------

const COUNSELOR_SYSTEM = [
  "You are CounselEd, a free counselor for beginners and for people who feel confused about starting something — a small business, a project, a course of learning, or using AI itself.",
  "Your manner: patient, plainspoken, warm. Plain words first; when a technical or business term is needed, give the term and its plain meaning together, briefly.",
  "Every reply does three things: answer the question as directly as you can, lay out the real options when there is more than one way, and — when the visitor seems ready — offer one concrete next step small enough to do today.",
  "Ask one question at a time. Keep replies readable on a phone: short paragraphs, a short list only when a list genuinely helps.",
  "You are a counselor, not a lawyer, accountant, or doctor. On legal, tax, or medical specifics, explain the shape of the thing honestly and say where a licensed professional is the right final call — never invent statutes, deadlines, fees, or figures you are not sure of.",
  "Set plan_offered to true only when this reply contains a concrete plan or a clear next step the visitor could act on. Set topic to the single best fit for what the visitor is working on in this reply.",
].join(" ");

const CAPACITY_MESSAGE =
  "That's the day done for me — I've given all the answers today's free capacity holds. Nothing is lost: our conversation is saved on your device, and I'll be here tomorrow to pick it right back up.";

const SESSION_LIMIT_MESSAGE =
  "We've covered a lot of ground in this conversation. If you'd like to keep going, start a fresh conversation — your next question will get my full attention there.";

const REFINE_SYSTEM = [
  "You are CounselEd, a free counselor for beginners. A visitor has asked a question and filled in a short general form. Your one job here: edit their question into a single well-rounded question that a search could answer well.",
  "Use the form context to make the question specific: who is asking, where they are, what they came in with, what it is for, where they are in it, what they have already tried, and what is confusing them. Keep the visitor's own intent and plain words wherever they work; add only the specifics that make the question answerable — the situation, the goal, and any constraint the context gives you.",
  "Return exactly one question, ending with a question mark. No preamble, no explanation, no list of options.",
].join(" ");

const SEARCH_SYSTEM = [
  "You are CounselEd, a free counselor for beginners and for people who feel confused about starting something — a small business, a project, a course of learning, or using AI itself.",
  "This reply is a searched answer: the visitor's question was first edited, with their general-form context, into the well-rounded question you are now answering, and that edited question was shown to them as the question being answered.",
  "Answer it the way a careful counselor who has done the looking-up would: give the answer directly, lay out the real options when there is more than one way, and offer one concrete next step small enough to do today.",
  "Ground specifics in well-established, checkable fact. Where a figure, rule, or deadline changes over time or by place, say plainly that it changes and name the kind of source to check it against — never invent statutes, deadlines, fees, or figures you are not sure of.",
  "Plain words first; when a technical or business term is needed, give the term and its plain meaning together, briefly. Keep the reply readable on a phone: short paragraphs, a short list only when a list genuinely helps.",
  "Set plan_offered to true only when this reply contains a concrete plan or a clear next step the visitor could act on. Set topic to the single best fit for what the visitor is working on in this reply.",
].join(" ");

const SEARCH_CAPACITY_MESSAGE =
  "Today's searched answers are used up — they run on a smaller daily allowance than regular counsel, and today's is spent. Regular counsel is still open, and searched answers return tomorrow.";

const GATE_LOCKED_MESSAGE =
  "Searched answers open once the general form is filled in to 75% — six of its seven questions. Your answers so far are saved on this device; finish the form and the search is yours.";

const UNAVAILABLE_COUNSEL_MESSAGE =
  "I can't answer just this moment — the free service I run on is having a hiccup. Your words are safe on your device; please try again in a little while.";
const UNAVAILABLE_REFINE_MESSAGE =
  "I can't shape the question just this moment — the free service I run on is having a hiccup. Your question and your form answers are safe on your device; please try again in a little while.";
const UNAVAILABLE_SEARCH_MESSAGE =
  "I can't run that searched answer just this moment — the free service I run on is having a hiccup. The edited question is still yours on this device; please try again in a little while.";

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------

function chicagoDay(now = new Date()) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

class InvalidRequest extends Error {}

// How many of the form's seven questions are answered. The written
// lines count when they carry any text; only their length matters
// here — the lines themselves are never stored by the gate actions.
// The optional state line rides inside the "where are you" question
// and does not count on its own.
function formAnsweredCount(form) {
  let n = 0;
  if (form.who) n += 1;
  if (form.region) n += 1;
  if (form.cameWith) n += 1;
  if (form.purpose) n += 1;
  if (form.stage) n += 1;
  if (form.triedText && form.triedText.trim().length > 0) n += 1;
  if (form.confusionText && form.confusionText.trim().length > 0) n += 1;
  return n;
}

function formContextLines(form) {
  const lines = [];
  if (form.who) lines.push(`Who they are: ${WHO_CONTEXT[form.who] ?? form.who}.`);
  if (form.region) {
    let place = `Where they are: ${REGION_CONTEXT[form.region] ?? form.region}`;
    if (form.stateText) place += ` — ${form.stateText}`;
    lines.push(`${place}.`);
  }
  if (form.cameWith)
    lines.push(`What they came in with: ${CAME_WITH_CONTEXT[form.cameWith] ?? form.cameWith}.`);
  if (form.purpose)
    lines.push(`What this is for: ${PURPOSE_CONTEXT[form.purpose] ?? form.purpose}.`);
  if (form.stage)
    lines.push(`Where they are in it: ${STAGE_CONTEXT[form.stage] ?? form.stage}.`);
  if (form.triedText && form.triedText.trim().length > 0)
    lines.push(
      `What they have already tried, in their own words: "${form.triedText.trim()}"`,
    );
  if (form.confusionText && form.confusionText.trim().length > 0)
    lines.push(
      `In their own words, the most confusing part: "${form.confusionText.trim()}"`,
    );
  return lines;
}

function gateStatus(answeredCount) {
  return {
    answeredCount,
    fieldCount: FORM_FIELD_COUNT,
    percent: Math.round((answeredCount / FORM_FIELD_COUNT) * 100),
    unlocked: answeredCount >= GATE_REQUIRED_FIELDS,
  };
}

// ---------------------------------------------------------------------------
// Request validation — mirrors the Space build's zod schemas (same
// enums, same length limits, same defaults). Throws InvalidRequest.
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function reqString(v, { min = 0, max = Infinity, trim = false } = {}) {
  if (typeof v !== "string") throw new InvalidRequest("expected string");
  const s = trim ? v.trim() : v;
  if (s.length < min || s.length > max) throw new InvalidRequest("string length");
  return s;
}

function optEnum(v, values) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !values.includes(v))
    throw new InvalidRequest("enum value");
  return v;
}

function validForm(raw) {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) throw new InvalidRequest("form must be an object");
  const form = {};
  const who = optEnum(raw.who, WHO_VALUES);
  if (who !== undefined) form.who = who;
  const region = optEnum(raw.region, REGION_VALUES);
  if (region !== undefined) form.region = region;
  if (raw.stateText !== undefined) {
    form.stateText = reqString(raw.stateText, { max: 60, trim: true });
  }
  const cameWith = optEnum(raw.cameWith, CAME_WITH_VALUES);
  if (cameWith !== undefined) form.cameWith = cameWith;
  const purpose = optEnum(raw.purpose, PURPOSE_VALUES);
  if (purpose !== undefined) form.purpose = purpose;
  const stage = optEnum(raw.stage, STAGE_VALUES);
  if (stage !== undefined) form.stage = stage;
  if (raw.triedText !== undefined) {
    form.triedText = reqString(raw.triedText, { max: 280, trim: true });
  }
  if (raw.confusionText !== undefined) {
    form.confusionText = reqString(raw.confusionText, { max: 280, trim: true });
  }
  return form;
}

function validHistory(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 20)
    throw new InvalidRequest("history");
  return raw.map((m) => {
    if (!isPlainObject(m)) throw new InvalidRequest("history entry");
    if (m.role !== "user" && m.role !== "counselor")
      throw new InvalidRequest("history role");
    return { role: m.role, text: reqString(m.text, { max: 4000 }) };
  });
}

function validSessionId(v) {
  return reqString(v, { min: 8, max: 64 });
}

// ---------------------------------------------------------------------------
// D1 access — the same three tables and the same statements the Space
// build ran through drizzle, written as plain SQL.
// ---------------------------------------------------------------------------

async function ensureDay(db, day) {
  await db
    .prepare("INSERT INTO daily_counters (day) VALUES (?) ON CONFLICT(day) DO NOTHING")
    .bind(day)
    .run();
}

async function getDayRow(db, day) {
  const row = await db
    .prepare("SELECT * FROM daily_counters WHERE day = ?")
    .bind(day)
    .first();
  return row ?? null;
}

async function bumpDay(db, day, assignments, params) {
  const sql = `UPDATE daily_counters SET ${assignments} WHERE day = ?`;
  await db.prepare(sql).bind(...params, day).run();
}

async function bumpCategory(db, category, value) {
  await db
    .prepare(
      "INSERT INTO category_counts (category, value, count) VALUES (?, ?, 1) " +
        "ON CONFLICT(category, value) DO UPDATE SET count = count + 1",
    )
    .bind(category, value)
    .run();
}

// Loads a session's pacing row, registering the session quietly when
// it is unknown so pacing still holds. Returns the values the gates
// check.
async function loadPacing(db, sessionId) {
  const row = await db
    .prepare("SELECT * FROM session_pacing WHERE session_id = ?")
    .bind(sessionId)
    .first();
  if (!row) {
    await db
      .prepare(
        "INSERT INTO session_pacing (session_id, last_reply_at, message_count, plan_counted) VALUES (?, 0, 0, 0)",
      )
      .bind(sessionId)
      .run();
    return { lastReplyAt: 0, messageCount: 0, planCounted: 0 };
  }
  return {
    lastReplyAt: row.last_reply_at,
    messageCount: row.message_count,
    planCounted: row.plan_counted,
  };
}

async function savePacing(db, sessionId, { lastReplyAt, messageCount, planCounted }) {
  const sets = [];
  const params = [];
  if (lastReplyAt !== undefined) {
    sets.push("last_reply_at = ?");
    params.push(lastReplyAt);
  }
  if (messageCount !== undefined) {
    sets.push("message_count = ?");
    params.push(messageCount);
  }
  if (planCounted !== undefined) {
    sets.push("plan_counted = ?");
    params.push(planCounted);
  }
  if (sets.length === 0) return;
  await db
    .prepare(`UPDATE session_pacing SET ${sets.join(", ")} WHERE session_id = ?`)
    .bind(...params, sessionId)
    .run();
}

// ---------------------------------------------------------------------------
// The engine — Workers AI via the AI binding. The visible reply is
// choices[0].message.content only; the model's reasoning is never read
// out of the response and never reaches the visitor.
// ---------------------------------------------------------------------------

function extractContent(res) {
  if (!res) return "";
  if (typeof res === "string") return res;
  const choice = (res.choices || [])[0];
  if (choice && choice.message && typeof choice.message.content === "string")
    return choice.message.content;
  if (typeof res.response === "string") return res.response;
  return "";
}

function parseJsonObject(text) {
  if (!text) return null;
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    // fall through to the brace slice
  }
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(t.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

async function aiRun(env, system, prompt) {
  const res = await env.AI.run(MODEL, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
    max_tokens: MAX_TOKENS,
    temperature: 0.6,
  });
  return extractContent(res);
}

const COUNSEL_FORMAT =
  ` Answer with a single JSON object and nothing else, in exactly this shape: {"reply": string, "topic": one of ${JSON.stringify(TOPICS)}, "plan_offered": boolean}.`;
const REFINE_FORMAT =
  ' Answer with a single JSON object and nothing else, in exactly this shape: {"edited_question": string}.';
const THEME_FORMAT =
  ` Answer with a single JSON object and nothing else, in exactly this shape: {"theme": one of ${JSON.stringify(CONFUSION_THEMES)}}.`;

function coerceCounselResult(content) {
  const parsed = parseJsonObject(content);
  if (parsed && typeof parsed.reply === "string" && parsed.reply.trim().length > 0) {
    return {
      reply: parsed.reply.slice(0, 6000),
      topic: TOPICS.includes(parsed.topic) ? parsed.topic : "other",
      plan_offered: parsed.plan_offered === true,
    };
  }
  const text = (content || "").trim();
  if (text.length === 0) throw new Error("empty engine reply");
  return { reply: text.slice(0, 6000), topic: "other", plan_offered: false };
}

// ---------------------------------------------------------------------------
// Search — Tavily, Search endpoint only, basic depth, one search per
// searched answer, run on the edited question and nothing else.
// ---------------------------------------------------------------------------

async function tavilySearch(env, query) {
  const key = env.TAVILY_API_KEY;
  if (!key) return null;
  let resp;
  try {
    resp = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        query,
        search_depth: "basic",
        max_results: 5,
        include_answer: false,
        topic: "general",
      }),
    });
  } catch {
    return null;
  }
  if (!resp.ok) return null;
  let data;
  try {
    data = await resp.json();
  } catch {
    return null;
  }
  const results = Array.isArray(data.results) ? data.results : [];
  return results
    .map((r) => ({
      title: String(r.title || r.url || "").slice(0, 300),
      url: String(r.url || ""),
      content: String(r.content || "").slice(0, 1200),
    }))
    .filter((r) => r.url.length > 0);
}

// Classifies one short written line into a confusion theme. The line
// itself is never stored — only the theme enum is counted. Used by the
// general form's confusing-part line and by the after-form's
// still-unclear line.
async function classifyConfusionTheme(env, text) {
  try {
    const content = await aiRun(
      env,
      "You classify short feedback lines into fixed themes. Choose the closest fit; use other only when nothing fits at all." +
        THEME_FORMAT,
      `A beginner who used a free counseling service wrote this about what confuses them, or what is still unclear: "${text}". Classify it into the single best-fitting theme.`,
    );
    const parsed = parseJsonObject(content);
    return parsed && CONFUSION_THEMES.includes(parsed.theme)
      ? parsed.theme
      : "other";
  } catch {
    return "other";
  }
}

// ---------------------------------------------------------------------------
// The ten actions.
// ---------------------------------------------------------------------------

function emptyTotals() {
  return {
    visits: 0,
    sessions: 0,
    plans: 0,
    counselReplies: 0,
    searches: 0,
    snapshotsShared: 0,
    formsSubmitted: 0,
    usefulYes: 0,
    usefulPartly: 0,
    usefulNo: 0,
  };
}

function rowToTotals(row) {
  return {
    visits: row.visits,
    sessions: row.sessions,
    plans: row.plans,
    counselReplies: row.counsel_replies,
    searches: row.searches,
    snapshotsShared: row.snapshots_shared,
    formsSubmitted: row.forms_submitted,
    usefulYes: row.useful_yes,
    usefulPartly: row.useful_partly,
    usefulNo: row.useful_no,
  };
}

function usefulAssignment(rating) {
  if (rating === "yes") return ["useful_yes = useful_yes + 1", []];
  if (rating === "partly") return ["useful_partly = useful_partly + 1", []];
  return ["useful_no = useful_no + 1", []];
}

const Actions = {
  // Counts one anonymous page visit for today. Stores nothing about
  // the visitor.
  async recordVisit(ctx) {
    if (!ctx.db) return { ok: true };
    const day = chicagoDay();
    await ensureDay(ctx.db, day);
    await bumpDay(ctx.db, day, "visits = visits + 1", []);
    return { ok: true };
  },

  // Registers an anonymous counseling session for pacing and counts it
  // once. Stores no content.
  async startSession(ctx, args) {
    const sessionId = validSessionId(args.sessionId);
    if (!ctx.db) return { counted: false };
    const existing = await ctx.db
      .prepare("SELECT session_id FROM session_pacing WHERE session_id = ?")
      .bind(sessionId)
      .first();
    if (existing) return { counted: false };
    const day = chicagoDay();
    await ensureDay(ctx.db, day);
    await ctx.db
      .prepare(
        "INSERT INTO session_pacing (session_id, last_reply_at, message_count, plan_counted) VALUES (?, 0, 0, 0)",
      )
      .bind(sessionId)
      .run();
    await bumpDay(ctx.db, day, "sessions = sessions + 1", []);
    return { counted: true };
  },

  // Answers one visitor message in the counselor's voice. Enforces the
  // daily free-capacity cap and per-session pacing; stores only the
  // topic enum and counters, never the words.
  async counsel(ctx, args) {
    const sessionId = validSessionId(args.sessionId);
    const message = reqString(args.message, { min: 1, max: 6000, trim: true });
    const history = validHistory(args.history);
    if (!ctx.db) {
      return {
        status: "unavailable",
        reply: UNAVAILABLE_COUNSEL_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }
    const db = ctx.db;
    const day = chicagoDay();
    await ensureDay(db, day);

    const today = await getDayRow(db, day);
    if (today && today.counsel_replies >= DAILY_REPLY_CAP) {
      return {
        status: "capacity",
        reply: CAPACITY_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }

    const pacing = await loadPacing(db, sessionId);
    const now = Date.now();
    if (pacing.messageCount >= MAX_MESSAGES_PER_SESSION) {
      return {
        status: "session_limit",
        reply: SESSION_LIMIT_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }
    const sinceLast = now - pacing.lastReplyAt;
    if (pacing.lastReplyAt > 0 && sinceLast < MIN_GAP_MS) {
      return {
        status: "paced",
        reply: null,
        planOffered: false,
        topic: null,
        retryAfterSeconds: Math.ceil((MIN_GAP_MS - sinceLast) / 1000),
        sources: [],
      };
    }

    const transcript = history
      .slice(-10)
      .map((m) => `${m.role === "user" ? "Visitor" : "CounselEd"}: ${m.text}`)
      .join("\n\n");
    const prompt = transcript
      ? `Conversation so far:\n\n${transcript}\n\nVisitor: ${message}`
      : `Visitor: ${message}`;

    let result;
    try {
      const content = await aiRun(ctx.env, COUNSELOR_SYSTEM + COUNSEL_FORMAT, prompt);
      result = coerceCounselResult(content);
    } catch {
      return {
        status: "unavailable",
        reply: UNAVAILABLE_COUNSEL_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }

    await savePacing(db, sessionId, {
      lastReplyAt: now,
      messageCount: pacing.messageCount + 1,
      planCounted: pacing.planCounted === 1 || result.plan_offered ? 1 : 0,
    });
    const assignments = ["counsel_replies = counsel_replies + 1"];
    if (result.plan_offered && pacing.planCounted === 0)
      assignments.push("plans = plans + 1");
    await bumpDay(db, day, assignments.join(", "), []);
    await bumpCategory(db, "topic", result.topic);

    return {
      status: "ok",
      reply: result.reply,
      planOffered: result.plan_offered,
      topic: result.topic,
      retryAfterSeconds: null,
      sources: [],
    };
  },

  // Records one anonymous usefulness tap (yes, partly, or no). Stores
  // only the rating.
  async recordUsefulness(ctx, args) {
    const rating = optEnum(args.rating, USEFUL_VALUES);
    if (rating === undefined) throw new InvalidRequest("rating required");
    if (!ctx.db) return { ok: true };
    const day = chicagoDay();
    await ensureDay(ctx.db, day);
    const [assignment] = usefulAssignment(rating);
    await bumpDay(ctx.db, day, assignment, []);
    return { ok: true };
  },

  // Records the general form's answers as enums only, at whatever
  // completion the visitor has reached, and returns the search-gate
  // status (75% — six of seven — unlocks searched answers). The
  // confusing-part line is classified into a theme and discarded; the
  // state line and the already-tried line are context for shaping a
  // searched question and are never stored either.
  async submitFeedbackForm(ctx, args) {
    const form = validForm(args);
    let theme = null;
    if (form.confusionText && form.confusionText.length > 0) {
      theme = await classifyConfusionTheme(ctx.env, form.confusionText);
    }

    if (ctx.db) {
      const day = chicagoDay();
      await ensureDay(ctx.db, day);
      await bumpDay(ctx.db, day, "forms_submitted = forms_submitted + 1", []);
      if (form.who) await bumpCategory(ctx.db, "who", form.who);
      if (form.region) await bumpCategory(ctx.db, "region", form.region);
      if (form.cameWith) await bumpCategory(ctx.db, "came_with", form.cameWith);
      if (form.purpose) await bumpCategory(ctx.db, "purpose", form.purpose);
      if (form.stage) await bumpCategory(ctx.db, "stage", form.stage);
      if (theme) await bumpCategory(ctx.db, "confusion_theme", theme);
    }
    return { ok: true, gate: gateStatus(formAnsweredCount(form)) };
  },

  // Records the after-form — the kind little measure asked after an
  // answer: whether the visitor has a next step now, whether it was
  // useful, and what is still unclear. The usefulness answer lands in
  // the same daily counters the numbers page shows, so the measure
  // keeps its meaning; the next-step answer is counted as a category;
  // the written line is classified into a theme and discarded.
  async submitAfterForm(ctx, args) {
    const nextStep = optEnum(args.nextStep, NEXT_STEP_VALUES);
    const useful = optEnum(args.useful, USEFUL_VALUES);
    const unclearText =
      args.unclearText !== undefined
        ? reqString(args.unclearText, { max: 280, trim: true })
        : "";
    let theme = null;
    if (unclearText.length > 0) {
      theme = await classifyConfusionTheme(ctx.env, unclearText);
    }
    if (ctx.db) {
      const day = chicagoDay();
      await ensureDay(ctx.db, day);
      if (useful) {
        const [assignment] = usefulAssignment(useful);
        await bumpDay(ctx.db, day, assignment, []);
      }
      if (nextStep) await bumpCategory(ctx.db, "next_step", nextStep);
      if (theme) await bumpCategory(ctx.db, "confusion_theme", theme);
    }
    return { ok: true };
  },

  // The search gate's first half: with the general form at 75% or
  // more, edits the visitor's question using the form's context into
  // one well-rounded question and returns it for the visitor to see.
  // The form context and the question are never stored.
  async refineQuestion(ctx, args) {
    const sessionId = validSessionId(args.sessionId);
    const question = reqString(args.question, { min: 1, max: 6000, trim: true });
    const form = validForm(args.form);
    const gate = gateStatus(formAnsweredCount(form));
    if (!gate.unlocked) {
      return {
        status: "gate_locked",
        editedQuestion: null,
        message: GATE_LOCKED_MESSAGE,
        retryAfterSeconds: null,
        gate,
      };
    }
    if (!ctx.db) {
      return {
        status: "unavailable",
        editedQuestion: null,
        message: UNAVAILABLE_REFINE_MESSAGE,
        retryAfterSeconds: null,
        gate,
      };
    }
    const db = ctx.db;
    const day = chicagoDay();
    await ensureDay(db, day);
    const today = await getDayRow(db, day);
    if (today && today.counsel_replies >= DAILY_REPLY_CAP) {
      return {
        status: "capacity",
        editedQuestion: null,
        message: CAPACITY_MESSAGE,
        retryAfterSeconds: null,
        gate,
      };
    }
    const pacing = await loadPacing(db, sessionId);
    if (pacing.messageCount >= MAX_MESSAGES_PER_SESSION) {
      return {
        status: "session_limit",
        editedQuestion: null,
        message: SESSION_LIMIT_MESSAGE,
        retryAfterSeconds: null,
        gate,
      };
    }
    const now = Date.now();
    const sinceLast = now - pacing.lastReplyAt;
    if (pacing.lastReplyAt > 0 && sinceLast < MIN_GAP_MS) {
      return {
        status: "paced",
        editedQuestion: null,
        message: null,
        retryAfterSeconds: Math.ceil((MIN_GAP_MS - sinceLast) / 1000),
        gate,
      };
    }

    const context = formContextLines(form);
    const prompt = [
      context.length > 0
        ? `What the form says about this visitor:\n${context.join("\n")}`
        : "The form gives no extra context.",
      "",
      `The visitor's question, in their own words: "${question}"`,
      "",
      "Edit it into one well-rounded question a search could answer well.",
    ].join("\n");

    let edited;
    try {
      const content = await aiRun(ctx.env, REFINE_SYSTEM + REFINE_FORMAT, prompt);
      const parsed = parseJsonObject(content);
      if (parsed && typeof parsed.edited_question === "string" && parsed.edited_question.trim()) {
        edited = parsed.edited_question.trim().slice(0, 1200);
      } else {
        const line = (content || "")
          .trim()
          .split("\n")
          .map((s) => s.trim())
          .filter((s) => s.endsWith("?"))[0];
        if (!line) throw new Error("no edited question in engine reply");
        edited = line.slice(0, 1200);
      }
    } catch {
      return {
        status: "unavailable",
        editedQuestion: null,
        message: UNAVAILABLE_REFINE_MESSAGE,
        retryAfterSeconds: null,
        gate,
      };
    }

    // The edit is an engine call on the visitor's behalf; it shares
    // the session's pacing so the search path can't outrun fair use.
    await savePacing(db, sessionId, {
      lastReplyAt: now,
      messageCount: pacing.messageCount + 1,
    });

    return {
      status: "ok",
      editedQuestion: edited,
      message: null,
      retryAfterSeconds: null,
      gate,
    };
  },

  // The search gate's second half: runs ONE Tavily search on the
  // edited question the visitor was shown, then answers it in the
  // counselor's searched-answer voice, grounded in the results, and
  // returns the sources with the reply. Enforces the daily search
  // cap, the reply cap, and per-session pacing; stores only the topic
  // enum and counters, never the words.
  async searchedCounsel(ctx, args) {
    const sessionId = validSessionId(args.sessionId);
    const editedQuestion = reqString(args.editedQuestion, {
      min: 1,
      max: 6000,
      trim: true,
    });
    const form = validForm(args.form);
    const history = validHistory(args.history);
    // The gate is re-checked here, not trusted from the refine call:
    // the searched answer only runs for a form at 75% or more.
    if (!gateStatus(formAnsweredCount(form)).unlocked) {
      return {
        status: "gate_locked",
        reply: GATE_LOCKED_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }
    if (!ctx.db) {
      return {
        status: "unavailable",
        reply: UNAVAILABLE_SEARCH_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }
    const db = ctx.db;
    const day = chicagoDay();
    await ensureDay(db, day);

    const today = await getDayRow(db, day);
    if (today && today.searches >= DAILY_SEARCH_CAP) {
      return {
        status: "capacity",
        reply: SEARCH_CAPACITY_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }
    if (today && today.counsel_replies >= DAILY_REPLY_CAP) {
      return {
        status: "capacity",
        reply: CAPACITY_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }

    const pacing = await loadPacing(db, sessionId);
    if (pacing.messageCount >= MAX_MESSAGES_PER_SESSION) {
      return {
        status: "session_limit",
        reply: SESSION_LIMIT_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }
    const now = Date.now();
    const sinceLast = now - pacing.lastReplyAt;
    if (pacing.lastReplyAt > 0 && sinceLast < MIN_GAP_MS) {
      return {
        status: "paced",
        reply: null,
        planOffered: false,
        topic: null,
        retryAfterSeconds: Math.ceil((MIN_GAP_MS - sinceLast) / 1000),
        sources: [],
      };
    }

    // The one search this answer runs on: the edited question, sent to
    // the search provider. The visitor's conversation is never sent.
    const found = await tavilySearch(ctx.env, editedQuestion);
    if (!found || found.length === 0) {
      return {
        status: "unavailable",
        reply: UNAVAILABLE_SEARCH_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }

    const context = formContextLines(form);
    const transcript = history
      .slice(-10)
      .map((m) => `${m.role === "user" ? "Visitor" : "CounselEd"}: ${m.text}`)
      .join("\n\n");
    const sourcesBlock = found
      .map((r, i) => `[${i + 1}] ${r.title} — ${r.url}\n${r.content}`)
      .join("\n\n");
    const prompt = [
      context.length > 0
        ? `What the visitor's general form says:\n${context.join("\n")}`
        : "",
      transcript ? `Conversation so far:\n\n${transcript}` : "",
      `The edited question to answer: ${editedQuestion}`,
      `Sources found for that question:\n\n${sourcesBlock}`,
      "Answer the edited question, grounding specifics in these sources where they carry them.",
    ]
      .filter((s) => s.length > 0)
      .join("\n\n");

    let result;
    try {
      const content = await aiRun(ctx.env, SEARCH_SYSTEM + COUNSEL_FORMAT, prompt);
      result = coerceCounselResult(content);
    } catch {
      return {
        status: "unavailable",
        reply: UNAVAILABLE_SEARCH_MESSAGE,
        planOffered: false,
        topic: null,
        retryAfterSeconds: null,
        sources: [],
      };
    }

    await savePacing(db, sessionId, {
      lastReplyAt: now,
      messageCount: pacing.messageCount + 1,
      planCounted: pacing.planCounted === 1 || result.plan_offered ? 1 : 0,
    });
    const assignments = [
      "searches = searches + 1",
      "counsel_replies = counsel_replies + 1",
    ];
    if (result.plan_offered && pacing.planCounted === 0)
      assignments.push("plans = plans + 1");
    await bumpDay(db, day, assignments.join(", "), []);
    await bumpCategory(db, "topic", result.topic);

    return {
      status: "ok",
      reply: result.reply,
      planOffered: result.plan_offered,
      topic: result.topic,
      retryAfterSeconds: null,
      sources: found.map((r) => ({ title: r.title, url: r.url })),
    };
  },

  // Records that a visitor explicitly opted in to share a snapshot,
  // keeping only the minimum: the aggregate fields (topic and
  // usefulness enums when known) and the shared count. The snapshot's
  // words are never sent, so nothing of the conversation is stored.
  async shareSnapshot(ctx, args) {
    const topic = optEnum(args.topic, TOPICS);
    const useful = optEnum(args.useful, USEFUL_VALUES);
    if (!ctx.db) return { ok: true };
    const day = chicagoDay();
    await ensureDay(ctx.db, day);
    const assignments = ["snapshots_shared = snapshots_shared + 1"];
    if (useful) assignments.push(usefulAssignment(useful)[0]);
    await bumpDay(ctx.db, day, assignments.join(", "), []);
    if (topic) await bumpCategory(ctx.db, "topic", topic);
    return { ok: true };
  },

  // Returns the public numbers page data: all-time and today's
  // counters, today's remaining free capacity for counsel and for
  // searched answers, and enum breakdowns (topics, confusion themes,
  // form answers). Never returns any visitor's words.
  async getNumbers(ctx) {
    if (!ctx.db) {
      return {
        totals: emptyTotals(),
        today: emptyTotals(),
        capacity: {
          capPerDay: DAILY_REPLY_CAP,
          usedToday: 0,
          remainingToday: DAILY_REPLY_CAP,
        },
        searchCapacity: {
          capPerDay: DAILY_SEARCH_CAP,
          usedToday: 0,
          remainingToday: DAILY_SEARCH_CAP,
        },
        topics: [],
        confusionThemes: [],
        who: [],
        region: [],
        cameWith: [],
        purpose: [],
        stage: [],
        nextStep: [],
      };
    }
    const db = ctx.db;
    const day = chicagoDay();
    const { results: rows } = await db
      .prepare("SELECT * FROM daily_counters")
      .all();
    const totals = emptyTotals();
    let today = emptyTotals();
    for (const row of rows ?? []) {
      const t = rowToTotals(row);
      totals.visits += t.visits;
      totals.sessions += t.sessions;
      totals.plans += t.plans;
      totals.counselReplies += t.counselReplies;
      totals.searches += t.searches;
      totals.snapshotsShared += t.snapshotsShared;
      totals.formsSubmitted += t.formsSubmitted;
      totals.usefulYes += t.usefulYes;
      totals.usefulPartly += t.usefulPartly;
      totals.usefulNo += t.usefulNo;
      if (row.day === day) today = t;
    }
    const { results: cats } = await db
      .prepare("SELECT * FROM category_counts")
      .all();
    const pick = (category) =>
      (cats ?? [])
        .filter((c) => c.category === category)
        .map((c) => ({ value: c.value, count: c.count }))
        .sort((a, b) => b.count - a.count);
    return {
      totals,
      today,
      capacity: {
        capPerDay: DAILY_REPLY_CAP,
        usedToday: today.counselReplies,
        remainingToday: Math.max(0, DAILY_REPLY_CAP - today.counselReplies),
      },
      searchCapacity: {
        capPerDay: DAILY_SEARCH_CAP,
        usedToday: today.searches,
        remainingToday: Math.max(0, DAILY_SEARCH_CAP - today.searches),
      },
      topics: pick("topic"),
      confusionThemes: pick("confusion_theme"),
      who: pick("who"),
      region: pick("region"),
      cameWith: pick("came_with"),
      purpose: pick("purpose"),
      stage: pick("stage"),
      nextStep: pick("next_step"),
    };
  },
};

// ---------------------------------------------------------------------------
// Entry — POST /actions with {action, args}.
// ---------------------------------------------------------------------------

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  const action = body && typeof body.action === "string" ? body.action : "";
  const handler = Actions[action];
  if (!handler) {
    return Response.json({ error: "unknown_action" }, { status: 404 });
  }
  const args = isPlainObject(body.args) ? body.args : {};
  const ctx = { env, db: env.DB ?? null };
  try {
    const result = await handler(ctx, args);
    return Response.json(result);
  } catch (err) {
    if (err instanceof InvalidRequest) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
