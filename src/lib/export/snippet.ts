import type { Message, Provider } from "../types";
import { DEFAULT_MODELS } from "../providers";
import { normalizeOllamaBaseUrl } from "../chat/ollama";
import { providerHistory } from "../chat/execution";

/**
 * Code export for the inspector. A snippet is meant to be copied, shared and
 * pasted into a terminal, so it never contains a key (only an environment
 * variable reference), and every user-controlled string is quoted for the
 * target language: a message cannot break out of the shell argument.
 */
export type SnippetTarget = {
  provider: Provider;
  model: string;
  /** Ollama URL or OpenAI-compatible base URL. */
  baseUrl?: string;
  /** Whether a key is configured: decides if a custom endpoint gets an auth header. Never the key itself. */
  hasKey?: boolean;
};

type SnippetMessage = { role: "user" | "assistant"; content: string };
type Endpoint = { url: string; notes: string[] };

const KEY_ENV: Record<Provider, string | undefined> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  groq: "GROQ_API_KEY",
  custom: "API_KEY",
  ollama: undefined,
};
const ANTHROPIC_MAX_TOKENS = 4096;
const PLACEHOLDER_BASE_URL = "https://your-endpoint.example/v1";

/**
 * The text conversation that produced the latest answer: everything up to and
 * including the last user turn, as the app sends it (no welcome message, no
 * failed or cancelled attempts). Tool calls and their results are not part of
 * the export; the caller is told so in the snippet.
 */
export function snippetConversation(messages: Message[]): { messages: SnippetMessage[]; omitsTools: boolean } {
  const lastUser = messages.findLastIndex(m => m.role === "user");
  const turn = lastUser === -1 ? [] : providerHistory(messages.slice(0, lastUser + 1));
  const text = turn
    .filter((m): m is Message & SnippetMessage => (m.role === "user" || m.role === "assistant") && !!m.content.trim())
    .map(({ role, content }) => ({ role, content }));
  return {
    messages: text.length ? text : [{ role: "user", content: "Hello!" }],
    omitsTools: turn.some(m => m.toolInvocations?.length),
  };
}

/** POSIX single quoting: nothing inside is special except the quote itself. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Base URL without credentials, query or fragment, which may hold secrets. */
function publicBaseUrl(value: string | undefined, notes: string[]): string {
  if (!value?.trim()) {
    notes.push("Replace the placeholder with your endpoint's base URL.");
    return PLACEHOLDER_BASE_URL;
  }
  let url: URL;
  try { url = new URL(value.trim()); } catch {
    notes.push("The configured base URL is not a valid URL: replace the placeholder.");
    return PLACEHOLDER_BASE_URL;
  }
  if (url.username || url.password || url.search || url.hash) {
    notes.push("Credentials and query parameters were removed from the base URL: add them back yourself.");
    url.username = ""; url.password = ""; url.search = ""; url.hash = "";
  }
  return url.toString().replace(/\/+$/, "");
}

function endpointFor(target: SnippetTarget): Endpoint {
  const notes: string[] = [];
  switch (target.provider) {
    case "openai": return { url: "https://api.openai.com/v1/responses", notes };
    case "anthropic": return { url: "https://api.anthropic.com/v1/messages", notes };
    case "groq": return { url: "https://api.groq.com/openai/v1/chat/completions", notes };
    case "ollama": {
      // Same OpenAI-compatible endpoint the app uses for Ollama.
      let base: string;
      try { base = normalizeOllamaBaseUrl(target.baseUrl?.trim() || undefined); }
      catch { notes.push("The configured Ollama URL is invalid: the default local address is used."); base = normalizeOllamaBaseUrl(); }
      return { url: `${base}/chat/completions`, notes };
    }
    case "custom": {
      const base = publicBaseUrl(target.baseUrl, notes);
      return { url: `${base}/chat/completions`, notes };
    }
  }
}

function modelOf(target: SnippetTarget): string {
  return target.model || DEFAULT_MODELS[target.provider];
}

function commonNotes(target: SnippetTarget, omitsTools: boolean, prefix: string): string[] {
  const env = KEY_ENV[target.provider];
  const notes = [];
  if (env && (target.provider !== "custom" || target.hasKey)) notes.push(`Set ${env} in your environment; the key is never included here.`);
  if (omitsTools) notes.push("Earlier tool calls and their results are not included in this export.");
  return notes.map(note => `${prefix} ${note}`);
}

export function generateCurl(target: SnippetTarget, messages: Message[], systemPrompt?: string): string {
  const { messages: conversation, omitsTools } = snippetConversation(messages);
  const endpoint = endpointFor(target);
  const model = modelOf(target);
  const system = systemPrompt?.trim() ? systemPrompt : undefined;
  const headers = ['"Content-Type: application/json"'];
  let body: Record<string, unknown>;

  if (target.provider === "anthropic") {
    headers.push('"x-api-key: $ANTHROPIC_API_KEY"', '"anthropic-version: 2023-06-01"');
    body = { model, max_tokens: ANTHROPIC_MAX_TOKENS, ...(system ? { system } : {}), messages: conversation };
  } else if (target.provider === "openai") {
    headers.push('"Authorization: Bearer $OPENAI_API_KEY"');
    body = { model, ...(system ? { instructions: system } : {}), input: conversation, store: false };
  } else {
    const env = KEY_ENV[target.provider];
    if (env && (target.provider !== "custom" || target.hasKey)) headers.push(`"Authorization: Bearer $${env}"`);
    body = { model, messages: [...(system ? [{ role: "system", content: system }] : []), ...conversation] };
  }

  return [
    ...endpoint.notes.map(note => `# ${note}`),
    ...commonNotes(target, omitsTools, "#"),
    `curl ${shellQuote(endpoint.url)} \\`,
    ...headers.map(header => `  -H ${header} \\`),
    `  -d ${shellQuote(JSON.stringify(body, null, 2))}`,
  ].join("\n");
}

export function generateTypeScript(target: SnippetTarget, messages: Message[], systemPrompt?: string): string {
  const { messages: conversation, omitsTools } = snippetConversation(messages);
  const endpoint = endpointFor(target);
  const model = JSON.stringify(modelOf(target));
  const system = systemPrompt?.trim() ? JSON.stringify(systemPrompt) : undefined;
  const notes = [...endpoint.notes.map(note => `// ${note}`), ...commonNotes(target, omitsTools, "//")];
  let setup: string;
  let packages: string;

  if (target.provider === "openai" || target.provider === "anthropic" || target.provider === "groq") {
    const name = target.provider;
    packages = `ai @ai-sdk/${name}`;
    setup = `import { ${name} } from '@ai-sdk/${name}';\n\nconst model = ${name}(${model});`;
  } else {
    packages = "ai @ai-sdk/openai";
    const baseURL = JSON.stringify(endpoint.url.replace(/\/chat\/completions$/, ""));
    const apiKey = target.provider === "ollama" ? "'ollama'" : target.hasKey ? "process.env.API_KEY" : "''";
    setup = `import { createOpenAI } from '@ai-sdk/openai';\n\n// OpenAI-compatible Chat Completions endpoint, as used by the playground.\nconst provider = createOpenAI({ baseURL: ${baseURL}, apiKey: ${apiKey} });\nconst model = provider.chat(${model});`;
  }
  // Same privacy default as the curl export and the playground itself.
  const options = target.provider === "openai" ? "\n    providerOptions: { openai: { store: false } }," : "";

  return `// npm install ${packages}
${notes.length ? `${notes.join("\n")}\n` : ""}import { streamText } from 'ai';
${setup}

async function main() {
  const result = streamText({
    model,${system ? `\n    system: ${system},` : ""}
    messages: ${JSON.stringify(conversation, null, 2).replace(/\n/g, "\n    ")},${options}
  });

  for await (const text of result.textStream) {
    process.stdout.write(text);
  }
}

main().catch(console.error);`;
}
