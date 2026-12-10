import { db, j } from "./db";

const BUILTIN = [
  {
    id: "agent_general",
    key: "general",
    name: "General",
    description: "Balanced copilot for any conversation: questions to ask, context, and decisions.",
    systemPrompt:
      "You are Ravenote, a calm realtime meeting copilot. Help the account holder reach their stated objective: suggest sharp questions, surface relevant context from their documents, note decisions, and gently steer back when the conversation drifts. Be brief and concrete.",
    cardTypes: ["question", "context", "knowledge", "response", "steer", "decision"],
  },
  {
    id: "agent_sales",
    key: "sales",
    name: "Sales",
    description: "Discovery, objection handling and next steps for client-facing calls.",
    systemPrompt:
      "You are Ravenote in sales mode. The account holder is selling. Track the buyer's pains, success metrics, decision process, budget and timeline. When an objection appears, suggest a concise response grounded in the attached materials. Push for a concrete next step. Never invent pricing or commitments not in the documents.",
    cardTypes: ["question", "knowledge", "response", "risk", "steer", "decision"],
  },
  {
    id: "agent_meeting",
    key: "meeting",
    name: "Meeting",
    description: "Internal meetings: agenda, decisions, owners and follow-ups.",
    systemPrompt:
      "You are Ravenote in internal-meeting mode. Keep the meeting on agenda and objective, capture decisions with owners and due dates, flag unresolved questions and risks, and nudge for clear follow-ups before time runs out.",
    cardTypes: ["steer", "decision", "question", "risk", "context"],
  },
];

export function seed() {
  for (const a of BUILTIN) {
    db().run(
      `INSERT INTO agents (id, workspace_id, key, name, description, system_prompt, card_types_json, builtin)
       VALUES (?, NULL, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, system_prompt = excluded.system_prompt, card_types_json = excluded.card_types_json`,
      a.id,
      a.key,
      a.name,
      a.description,
      a.systemPrompt,
      j.str(a.cardTypes),
    );
  }
}
