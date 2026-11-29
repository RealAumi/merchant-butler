/** Guards for the chat-timeout fallback so it only covers a real, unanswered user turn. */

const SYSTEM_TURN = /^【(看板|日报|巡检|动作|交接|根因)】/;
const SYSTEM_REQUEST = /^(brief|patrol|propose|cause|handoff|approval)[:-]/i;

export function isWatchdogUserTurn(text: string, requestId = ""): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (SYSTEM_TURN.test(trimmed)) return false;
  if (SYSTEM_REQUEST.test(requestId.trim())) return false;
  return true;
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (!block || typeof block !== "object") return "";
      if ("type" in block && block.type === "text" && "text" in block) return String(block.text);
      if ("text" in block && typeof block.text === "string") return block.text;
      return "";
    })
    .join("");
}

function hasToolCalls(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some(
    (block) => block && typeof block === "object" && "type" in block && block.type === "toolCall",
  );
}

export interface WatchdogMessage {
  readonly role?: string;
  readonly content?: unknown;
  readonly text?: string;
}

function roleOf(message: WatchdogMessage): string {
  return String(message.role ?? "");
}

function bodyOf(message: WatchdogMessage): string {
  if (message.content !== undefined) return contentText(message.content).trim();
  return String(message.text ?? "").trim();
}

function isUserRole(role: string): boolean {
  return role === "user" || role === "boss";
}

function isAssistantRole(role: string): boolean {
  return role === "assistant" || role === "model" || role === "butler" || role === "proactive";
}

/** True when the conversation actually contains this user turn. */
export function userTurnSeen(messages: readonly WatchdogMessage[], userText: string): boolean {
  const want = userText.trim();
  return messages.some((message) => isUserRole(roleOf(message)) && bodyOf(message) === want);
}

/**
 * True when the model has already responded to this user turn — including a
 * tool call, a parked/waiting tool result, or a spoken reply. A later user
 * turn resets the flag so we only inspect this message.
 */
export function chatTurnIsAnswered(
  messages: readonly WatchdogMessage[],
  userText: string,
): boolean {
  const want = userText.trim();
  let seen = false;
  let answered = false;
  for (const message of messages) {
    const role = roleOf(message);
    const body = bodyOf(message);
    if (isUserRole(role) && body === want) {
      seen = true;
      answered = false;
      continue;
    }
    if (!seen) continue;
    if (role === "tool" || role === "toolResult") {
      answered = true;
      continue;
    }
    if (isAssistantRole(role)) {
      if (body || hasToolCalls(message.content)) answered = true;
    }
  }
  return answered;
}

export function shouldWriteChatFallback(input: {
  readonly seenUserTurn: boolean;
  readonly answered: boolean;
  readonly waitingApproval?: boolean;
  readonly generating?: boolean;
}): boolean {
  if (!input.seenUserTurn) return false;
  if (input.answered || input.waitingApproval || input.generating) return false;
  return true;
}
