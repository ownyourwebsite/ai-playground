/**
 * Utilities for detecting, parsing and separating LLM "thinking" / reasoning
 * blocks from the final response text.
 *
 * Models that think in the text channel (local models via Ollama, some
 * OpenAI-compatible endpoints) open their answer with `<think>…</think>` or a
 * similar tag. Hosted providers stream reasoning on a dedicated channel
 * instead. This module handles both, and partially streamed (unclosed) tags.
 *
 * Only a tag at the very start of the answer (after optional whitespace) is a
 * reasoning block. Anywhere else it is ordinary text: an answer that explains
 * `<think>` tags, or shows them in code, must be displayed as written.
 */

export type ReasoningParseResult = {
  /** Extracted reasoning text, or `null` when none was found. */
  reasoning: string | null;
  /** The original text with the reasoning block removed. */
  cleanText: string;
  /**
   * True while a reasoning tag has opened but not yet closed (still streaming).
   * Lets the UI show a live "Thinking…" indicator even before any content has
   * arrived, instead of a jarring empty gap.
   */
  isOpen: boolean;
};

// Longer names first, so `<thinking>` is not read as `<think` + "ing>".
// The name must end at whitespace, `>` or (while streaming) the end of text.
const OPENING_TAG = /^\s*<(thinking|reasoning|thought|think)(?=[\s>]|$)/;

function leadingTag(text: string) {
  const match = OPENING_TAG.exec(text);
  if (!match) return null;
  const nameEnd = match[0].length;
  // The `>` closing the opening tag itself, on the same line.
  const rest = /^[^<>\n]*>/.exec(text.slice(nameEnd));
  return {
    start: nameEnd - match[1].length - 1,
    // Content starts after `>` (or after the name while `>` is still missing,
    // so a malformed tag never swallows the text that follows it).
    contentStart: rest ? nameEnd + rest[0].length : nameEnd,
    close: `</${match[1]}>`,
  };
}

/**
 * Parse reasoning from a message string.
 *
 * When `providedReasoning` is non-empty (a dedicated API field such as
 * `reasoning` / `reasoning_content`) it takes precedence and `text` is treated
 * as already-clean.
 *
 * Streaming resilience: if the opening tag is present but its closing tag has
 * not arrived yet, everything after it is treated as (partial) reasoning,
 * removed from `cleanText`, and flagged via `isOpen` so the UI can update live
 * as tokens stream in.
 */
export function parseReasoning(
  text: string,
  providedReasoning?: string | null
): ReasoningParseResult {
  const sourceText = text ?? "";

  if (providedReasoning && providedReasoning.trim().length > 0) {
    return { reasoning: providedReasoning, cleanText: sourceText, isOpen: false };
  }

  const tag = leadingTag(sourceText);
  if (!tag) {
    return { reasoning: null, cleanText: sourceText, isOpen: false };
  }

  const closeIdx = sourceText.indexOf(tag.close, tag.contentStart);
  if (closeIdx === -1) {
    // Unclosed tag: still streaming. The partial reasoning is not answer text.
    return { reasoning: sourceText.slice(tag.contentStart).trim() || null, cleanText: "", isOpen: true };
  }
  return {
    reasoning: sourceText.slice(tag.contentStart, closeIdx).trim() || null,
    cleanText: sourceText.slice(closeIdx + tag.close.length),
    isOpen: false,
  };
}

/**
 * Removes the leading reasoning opening tag. Used when a finished answer
 * opened a reasoning tag but never closed it: the text is then shown as the
 * answer instead of staying hidden behind the accordion.
 */
export function stripOpenReasoningTag(text: string): string {
  const source = text ?? "";
  const tag = leadingTag(source);
  return tag ? source.slice(0, tag.start) + source.slice(tag.contentStart) : source;
}
