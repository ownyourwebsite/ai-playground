import type { InputSchema, McpServerConfig, Message, ToolInvocation } from "../types";

export type { InputSchema };

/**
 * Headers sent to an MCP server: the GitHub preset's PAT as a bearer token,
 * otherwise the server's own headers. Blank values (not remembered on this
 * device) are not sent.
 */
export function mcpAuthHeaders(server: McpServerConfig, githubPat?: string): Record<string, string> {
  if (server.preset === "github") return githubPat ? { Authorization: `Bearer ${githubPat}` } : {};
  return Object.fromEntries(Object.entries(server.headers ?? {}).filter(([name, value]) => name.trim() && value));
}

// github.com paths that are site pages, not repository owners.
const RESERVED_OWNERS = new Set(["about", "apps", "collections", "contact", "customer-stories", "enterprise", "explore",
  "features", "issues", "login", "marketplace", "new", "notifications", "orgs", "organizations", "pricing", "pulls",
  "search", "security", "settings", "site", "sponsors", "topics", "trending"]);

/**
 * Repositories the user linked explicitly: github.com/owner/repo URLs (with or
 * without scheme or www) in the user's own messages, in order, without
 * duplicates. Bare "word/word" text is never a repository ("client/server",
 * "src/app"), and model output never names one.
 */
export function githubReposInUserMessages(messages: Message[]): { owner: string; repo: string }[] {
  const repos = new Map<string, { owner: string; repo: string }>();
  const url = /(^|[^\w.-])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})/gi;
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content !== "string") continue;
    for (const match of message.content.matchAll(url)) {
      const owner = match[2];
      const repo = match[3].replace(/\.git$/i, "").replace(/\.+$/, "");
      if (!repo || RESERVED_OWNERS.has(owner.toLowerCase())) continue;
      const key = `${owner}/${repo}`.toLowerCase();
      if (!repos.has(key)) repos.set(key, { owner, repo });
    }
  }
  return [...repos.values()];
}

/**
 * Resolves GitHub tool arguments by auto-filling owner/repo from context if not provided.
 * Also handles special cases like README path inference for get_file_contents.
 * Callers use it for the GitHub preset only: other servers' owner/repo
 * parameters (GitLab, Gitea, ...) are never guessed.
 * 
 * @param toolName - The name of the MCP tool being called
 * @param args - The arguments provided by the user/LLM
 * @param schema - The input schema for the tool
 * @param messagesOrContext - Either conversation messages or a context object with owner/repo
 * @param userMessage - Optional user message for context-aware inference (e.g., README detection)
 * @returns Resolved arguments with auto-filled values where appropriate
 */
export function resolveGithubToolArgs(
  toolName: string,
  args: Record<string, unknown>,
  schema: InputSchema,
  messagesOrContext?: Message[] | { owner: string; repo: string; branch?: string } | null,
  userMessage?: string
): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...args };

  // Determine if it's a GitHub tool by checking if 'owner' or 'repo' is in schema properties
  const hasOwner = schema?.properties && "owner" in schema.properties;
  const hasRepo = schema?.properties && "repo" in schema.properties;

  if (hasOwner || hasRepo) {
    let context: { owner: string; repo: string; branch?: string } | null = null;

    if (messagesOrContext) {
      if (Array.isArray(messagesOrContext)) {
        // Only an unambiguous, explicitly linked repository is filled in.
        const repos = githubReposInUserMessages(messagesOrContext);
        context = repos.length === 1 ? repos[0] : null;
      } else {
        context = messagesOrContext;
      }
    }

    if (context) {
      if (hasOwner && (resolved.owner === undefined || resolved.owner === "")) {
        resolved.owner = context.owner;
      }
      if (hasRepo && (resolved.repo === undefined || resolved.repo === "")) {
        resolved.repo = context.repo;
      }
      // Leave ref/branch optional, but we can default from selected branch if available and property exists
      if (schema.properties && "ref" in schema.properties && (resolved.ref === undefined || resolved.ref === "") && context.branch) {
        resolved.ref = context.branch;
      }
      if (schema.properties && "branch" in schema.properties && (resolved.branch === undefined || resolved.branch === "") && context.branch) {
        resolved.branch = context.branch;
      }
    }

    // Special behavior for get_file_contents:
    if (toolName === "get_file_contents") {
      // "if path is absent and user explicitly asked to read README, infer path: "README.md" from the user request only; otherwise do not guess."
      if (resolved.path === undefined || resolved.path === "") {
        let actualUserMsg = userMessage;
        if (!actualUserMsg && messagesOrContext && Array.isArray(messagesOrContext)) {
          const lastUserMsg = [...messagesOrContext].reverse().find(m => m.role === "user")?.content;
          if (lastUserMsg) {
            actualUserMsg = lastUserMsg;
          }
        }
        if (actualUserMsg) {
          const lowerMsg = actualUserMsg.toLowerCase();
          if (lowerMsg.includes("readme")) {
            resolved.path = "README.md";
          }
        }
      }
    }
  }

  return resolved;
}

/**
 * Validates tool arguments against a provided input schema.
 * 
 * @param args - The arguments to validate
 * @param schema - The InputSchema to validate against
 * @returns An object with validation result and list of missing required fields
 * 
 * @example
 * validateToolArgs({ owner: "o", repo: "r" }, { type: "object", required: ["owner", "repo", "path"] })
 * // { valid: false, missingFields: ["path"] }
 */
export function validateToolArgs(
  args: Record<string, unknown>,
  schema: InputSchema
): { valid: boolean; missingFields: string[] } {
  const missingFields: string[] = [];
  const required = schema?.required || [];

  for (const field of required) {
    if (args[field] === undefined || args[field] === null || args[field] === "") {
      missingFields.push(field);
    }
  }

  return {
    valid: missingFields.length === 0,
    missingFields,
  };
}

/** The connected tool a model's call names, as the page offered it. */
export type OfferedTool = { inputSchema?: InputSchema; originalName: string; serverId: string; github: boolean };

/**
 * Turns a model's tool call into an approval request, or rejects it before
 * anything runs. An unknown tool or a missing required argument is a known
 * outcome ('error'): nothing was executed, so the model gets the reason and
 * can correct the call.
 */
export function prepareToolCall(call: ToolInvocation, messages: Message[], tool: OfferedTool | undefined): ToolInvocation {
  if (!tool) {
    return { ...call, state: "result", outcome: "error",
      result: { error: `Unknown tool "${call.toolName.slice(0, 128)}": no connected MCP server provides it. Nothing was executed.` } };
  }
  const schema = tool.inputSchema || { type: "object" as const };
  // Owner/repo are only filled in for the GitHub preset, from a repository
  // the user linked; the approval card shows the final arguments.
  const args = tool.github ? resolveGithubToolArgs(tool.originalName, call.args ?? {}, schema, messages) : call.args ?? {};
  const validation = validateToolArgs(args, schema);
  const prepared = { ...call, args, validation, serverId: tool.serverId, originalName: tool.originalName };
  if (validation.valid) return { ...prepared, state: "needs-approval" };
  return { ...prepared, state: "result", outcome: "error",
    result: { error: `Invalid tool call: missing required argument(s): ${validation.missingFields.join(", ")}. Nothing was executed.` } };
}
