import { AppError } from "../lib/errors.js";
import { ask, type Answer } from "./assistant.js";
import { converse, provider, resetConversation } from "./agent.js";
import { takeQuestion } from "./voice-keys.js";
import { findTopics, formatTopic, looksLikeHowTo, TOPICS, topicList } from "./help-guide.js";

/**
 * The assistant inside the app. It explains how to use each area of the system, answers follow-up questions and gives step-by-step
 * instructions. It cannot save or change anything. With an AI key and the Assistant module it talks naturally and remembers the conversation;
 * without them it still answers from the built-in guide and the shop's own numbers.
 */
export type ChatReply = { answer: string; title: string; rows?: { label: string; value: string }[]; suggestions: string[]; source: "ai" | "guide" | "data"; note?: string };
type Who = { businessId: bigint; userId: bigint; modules: Set<string>; perms: Set<string>; branchId: bigint | null };

const hits = new Map<string, number[]>();
function limited(id: string) {
  const now = Date.now();
  const recent = (hits.get(id) ?? []).filter((t) => now - t < 60_000);
  recent.push(now); hits.set(id, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t > 60_000)) hits.delete(k);
  return recent.length > 20;
}

const STARTERS = ["How do I make a sale?", "How do I close the day?", "How do I add products from a file?", "How do I add a staff member?", "What does the dashboard show?"];

function related(modules: Set<string>, skip: string[]): string[] {
  const pool = TOPICS.filter((t) => (!t.module || modules.has(t.module)) && !skip.includes(t.id));
  return pool.slice(0, 40).filter((_, i) => i % 7 === 0).slice(0, 3).map((t) => `How do I: ${t.title.charAt(0).toLowerCase()}${t.title.slice(1)}?`);
}

function guideReply(message: string, who: Who): ChatReply {
  const found = findTopics(message, who.modules, 3);
  if (found.length === 0) {
    const areas = [...new Set(topicList(who.modules).map((t) => t.area))].slice(0, 10).join(", ");
    return { title: "I could not find that", answer: `I don't have a guide for that yet. I can explain: ${areas}. Try asking, for example, "how do I make a sale?"`, suggestions: STARTERS, source: "guide" };
  }
  const best = found[0]!.topic;
  const others = found.slice(1).map((f) => `How do I: ${f.topic.title.charAt(0).toLowerCase()}${f.topic.title.slice(1)}?`);
  return { title: best.title, answer: formatTopic(best).split("\n").slice(1).join("\n"), suggestions: [...others, ...related(who.modules, found.map((f) => f.topic.id))].slice(0, 4), source: "guide" };
}

export async function helpChat(who: Who, messageRaw: unknown, opts: { reset?: boolean; lang?: unknown } = {}): Promise<ChatReply | { reset: true }> {
  const key = `app-${who.businessId}-${who.userId}`;
  if (opts.reset) { resetConversation(key); return { reset: true }; }
  if (typeof messageRaw !== "string" || !messageRaw.trim()) throw new AppError(400, "Type a question first");
  if (messageRaw.length > 300) throw new AppError(400, "Keep the question under 300 characters");
  if (limited(key)) throw new AppError(429, "Too many questions. Wait a minute and try again.");
  const message = messageRaw.trim();
  const canNumbers = who.perms.has("reports.view");
  let note: string | undefined;

  if (provider() && who.modules.has("assistant")) {
    if (!(await takeQuestion(who.businessId))) note = "Today's AI limit is used up, so this answer comes from the built-in guide until tomorrow.";
    else {
      try {
        const r = await converse({ businessId: who.businessId, userId: who.userId, keyId: key, lang: opts.lang === "sw" ? "sw" : "en", canAct: false, modules: who.modules, perms: who.perms, branchId: who.branchId, canSeeAllBranches: who.perms.has("branches.all"), channel: "app", helpOnly: !canNumbers } as Parameters<typeof converse>[0], message);
        const sug = findTopics(message, who.modules, 3).slice(1).map((f) => `How do I: ${f.topic.title.charAt(0).toLowerCase()}${f.topic.title.slice(1)}?`);
        return { title: "Assistant", answer: r.speech, suggestions: sug.length ? sug : related(who.modules, []), source: "ai" };
      } catch (e) {
        if (e instanceof AppError && e.status < 500 && e.status !== 503) throw e;
        console.error("[assistant] chat AI call failed, using the guide:", e instanceof Error ? e.message : e);
      }
    }
  }

  if (looksLikeHowTo(message) || !canNumbers) { const g = guideReply(message, who); return note ? { ...g, note } : g; }
  const a: Answer = await ask(who.businessId, message);
  if (a.intent !== "unknown") return { title: a.title, answer: a.answer, ...(a.rows && { rows: a.rows }), suggestions: a.suggestions ?? [], source: "data", ...(note && { note }) };
  const g = guideReply(message, who);
  return note ? { ...g, note } : g;
}

export const chatStarters = () => STARTERS;
