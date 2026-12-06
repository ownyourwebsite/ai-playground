import { test } from "node:test";
import assert from "node:assert";
import { parseReasoning, stripOpenReasoningTag } from "./reasoning";

test("parseReasoning: no tags returns null reasoning", () => {
  const result = parseReasoning("Hello world");
  assert.strictEqual(result.reasoning, null);
  assert.strictEqual(result.cleanText, "Hello world");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: <think> block is extracted and stripped", () => {
  const result = parseReasoning("<think>I need to be careful here.</think> Final answer.");
  assert.strictEqual(result.reasoning, "I need to be careful here.");
  assert.strictEqual(result.cleanText, " Final answer.");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: <thought> block is extracted and stripped", () => {
  const result = parseReasoning("<thought>hidden chain</thought>Answer! Finished");
  assert.strictEqual(result.reasoning, "hidden chain");
  assert.strictEqual(result.cleanText, "Answer! Finished");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: unclosed <think> during streaming flags isOpen", () => {
  // Closing tag hasn't arrived yet — partial reasoning is returned and isOpen.
  const result = parseReasoning("<think>I am thinking about");
  assert.strictEqual(result.reasoning, "I am thinking about");
  assert.strictEqual(result.cleanText, "");
  assert.strictEqual(result.isOpen, true);
});

test("parseReasoning: empty unclosed tag yields null reasoning but stays open", () => {
  const result = parseReasoning("\n<think>");
  assert.strictEqual(result.reasoning, null);
  assert.strictEqual(result.cleanText, "");
  assert.strictEqual(result.isOpen, true);
});

test("parseReasoning: only the leading block is reasoning; later tags are text", () => {
  const result = parseReasoning("<thought>first</thought>B<think>second</think>C");
  assert.strictEqual(result.reasoning, "first");
  assert.strictEqual(result.cleanText, "B<think>second</think>C");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: dedicated reasoning field takes precedence", () => {
  const result = parseReasoning("Final answer text", "api-provided reasoning");
  assert.strictEqual(result.reasoning, "api-provided reasoning");
  assert.strictEqual(result.cleanText, "Final answer text");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: empty provided reasoning falls back to tags", () => {
  const result = parseReasoning("<think>t</think>Y", "   ");
  assert.strictEqual(result.reasoning, "t");
  assert.strictEqual(result.cleanText, "Y");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: a tag whose '>' has not streamed in yet is already open", () => {
  const result = parseReasoning("<think");
  assert.strictEqual(result.reasoning, null);
  assert.strictEqual(result.cleanText, "");
  assert.strictEqual(result.isOpen, true);
  // A longer word is not a tag.
  assert.deepStrictEqual(parseReasoning("<thinker> is a custom element"), { reasoning: null, cleanText: "<thinker> is a custom element", isOpen: false });
});

test("parseReasoning: <thinking> block (plural) is extracted and stripped", () => {
  const result = parseReasoning("<thinking>I should check the file first.</thinking>Here is the answer.");
  assert.strictEqual(result.reasoning, "I should check the file first.");
  assert.strictEqual(result.cleanText, "Here is the answer.");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: <reasoning> block is extracted and stripped", () => {
  const result = parseReasoning("<reasoning>hidden</reasoning>B");
  assert.strictEqual(result.reasoning, "hidden");
  assert.strictEqual(result.cleanText, "B");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: unclosed <thinking> no longer swallows the final answer via fallback", () => {
  const raw = "<thinking>this looks like reasoning but never closes</thinking>the answer is 42";
  const result = parseReasoning(raw);
  // Properly closed <thinking> is extracted normally:
  assert.strictEqual(result.reasoning, "this looks like reasoning but never closes");
  assert.strictEqual(result.cleanText, "the answer is 42");
  assert.strictEqual(result.isOpen, false);
});

test("parseReasoning: malformed unclosed tag flags isOpen", () => {
  const result = parseReasoning("<thinking>the model never closes this");
  assert.strictEqual(result.reasoning, "the model never closes this");
  assert.strictEqual(result.cleanText, "");
  assert.strictEqual(result.isOpen, true);
});

test("stripOpenReasoningTag removes the opening tag so the answer stays visible", () => {
  assert.strictEqual(stripOpenReasoningTag("<thinking>the model never closes this"), "the model never closes this");
  assert.strictEqual(stripOpenReasoningTag("\n<think>partial"), "\npartial");
  assert.strictEqual(stripOpenReasoningTag("Answer: <think>partial"), "Answer: <think>partial", "only a leading tag is reasoning");
  assert.strictEqual(stripOpenReasoningTag("no tags here"), "no tags here");
});

test("parseReasoning: an answer that mentions reasoning tags is displayed as written", () => {
  for (const answer of [
    "DeepSeek wraps its reasoning in `<think>` and `</think>` tags, so strip them before display.",
    "To parse a <thinking block, look for the closing tag.",
    "```xml\n<think>example</think>\n```",
    "Use <reasoning> for chain-of-thought and </reasoning> to end it.",
  ]) {
    assert.deepStrictEqual(parseReasoning(answer), { reasoning: null, cleanText: answer, isOpen: false });
    assert.strictEqual(stripOpenReasoningTag(answer), answer);
  }
});

test("parseReasoning: whitespace before the leading tag is allowed, as local models emit it", () => {
  const result = parseReasoning("\n\n<think>\nplan\n</think>\n\nAnswer with a `<think>` example.");
  assert.strictEqual(result.reasoning, "plan");
  assert.strictEqual(result.cleanText, "\n\nAnswer with a `<think>` example.");
  assert.strictEqual(result.isOpen, false);
});
