import type { JSONValue, ModelMessage, TextPart, ToolCallPart, ToolResultPart } from 'ai';
import { toUserContent } from '../attachments/server';
import type { ChatRequestBody } from '../types';

type IncomingMessage = ChatRequestBody['messages'][number];
type ToolInvocation = NonNullable<IncomingMessage['toolInvocations']>[number];

/** Added to the system prompt when earlier tool activity had to become text. */
export const TOOL_TRANSCRIPT_NOTE = '\n\nEarlier tool calls and their results appear in this conversation as bracketed transcript text because no tools are connected now. You cannot call tools in this reply; do not write tool-call text yourself.';

const resolved = (invocations: IncomingMessage['toolInvocations']) =>
  (invocations ?? []).filter(ti => ti.toolCallId && ti.toolName && ti.state === 'result' && ti.result !== undefined);

function toolTranscript(ti: ToolInvocation): string {
  const value = ti.result ?? 'No result provided';
  const result = typeof value === 'string' ? value : JSON.stringify(value);
  return `[Earlier tool call: ${ti.toolName} ${JSON.stringify(ti.args ?? {})}]\n[Tool result: ${result}]`;
}

/**
 * Converts validated chat history to AI SDK model messages.
 *
 * Resolved tool calls become provider tool blocks when tools are defined in
 * this request. Without tools they become plain text instead: providers
 * reject tool blocks in a request that defines no tools (Anthropic: "Requests
 * which include tool_use or tool_result blocks must define tools"), which
 * happens as soon as the MCP server used earlier in the chat is disconnected.
 * Reasoning is never replayed; only text, attachments and tool activity are.
 */
export function toModelMessages(messages: IncomingMessage[], toolsDefined: boolean): { messages: ModelMessage[]; transcribedTools: boolean } {
  const out: ModelMessage[] = [];
  let transcribedTools = false;
  for (const msg of messages) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: toUserContent(msg.content, msg.attachments) });
      continue;
    }
    if (msg.role !== 'assistant') continue;
    const calls = resolved(msg.toolInvocations);
    const text = msg.content.trim() ? msg.content : '';

    if (!toolsDefined || !calls.length) {
      const transcript = toolsDefined ? [] : calls.map(toolTranscript);
      if (transcript.length) transcribedTools = true;
      const content = [text, ...transcript].filter(Boolean).join('\n\n');
      if (content) out.push({ role: 'assistant', content: [{ type: 'text', text: content }] });
      continue;
    }

    const assistantContent: Array<TextPart | ToolCallPart> = text ? [{ type: 'text', text }] : [];
    for (const ti of calls) assistantContent.push({ type: 'tool-call', toolCallId: ti.toolCallId, toolName: ti.toolName, input: ti.args ?? {} });
    out.push({ role: 'assistant', content: assistantContent });
    out.push({
      role: 'tool',
      content: calls.map((ti): ToolResultPart => {
        const result = ti.result ?? 'No result provided';
        return { type: 'tool-result', toolCallId: ti.toolCallId, toolName: ti.toolName,
          output: typeof result === 'string' ? { type: 'text', value: result } : { type: 'json', value: result as JSONValue } };
      }),
    });
  }
  return { messages: out, transcribedTools };
}
