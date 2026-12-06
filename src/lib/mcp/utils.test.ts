import { test } from "node:test";
import assert from "node:assert";
import { githubReposInUserMessages, resolveGithubToolArgs, validateToolArgs } from "./utils";
import type { Message } from "../types";

const user = (content: string): Message => ({ id: content, role: "user", content });

test("githubReposInUserMessages: only explicit github.com links in the user's own messages", () => {
  assert.deepStrictEqual(githubReposInUserMessages([
    user("Please look at https://github.com/ownyourwebsite/ai-playground/blob/main/README.md for details"),
    user("and www.github.com/Octo-Org/hello.world.git, then github.com/ownyourwebsite/AI-Playground."),
  ]), [
    { owner: "ownyourwebsite", repo: "ai-playground" },
    { owner: "Octo-Org", repo: "hello.world" },
  ]);
  for (const text of [
    "Please open the README, it explains the client/server split.",
    "Run npm/install, then edit src/app/page.tsx",
    "Can you read ownyourwebsite/ai-playground?",
    "Call https://api.github.com/repos/octo/hello for me",
    "Create a token at https://github.com/settings/tokens",
    "Mirror at https://notgithub.com/octo/hello",
  ]) assert.deepStrictEqual(githubReposInUserMessages([user(text)]), [], text);
  assert.deepStrictEqual(githubReposInUserMessages([{ id: "a", role: "assistant", content: "See https://github.com/model/invented" }]), []);
});

test("resolveGithubToolArgs", () => {
  const schema = {
    type: "object" as const,
    properties: {
      owner: { type: "string" },
      repo: { type: "string" },
      path: { type: "string" }
    },
    required: ["owner", "repo", "path"]
  };

  const context = { owner: "ownyourwebsite", repo: "ai-playground" };

  // Test missing owner/repo resolved from context
  const resolved = resolveGithubToolArgs("get_file_contents", { path: "package.json" }, schema, context);
  assert.deepStrictEqual(resolved, {
    owner: "ownyourwebsite",
    repo: "ai-playground",
    path: "package.json"
  });

  // Test explicit values not overwritten
  const resolvedExplicit = resolveGithubToolArgs(
    "get_file_contents",
    { owner: "other-owner", repo: "other-repo", path: "package.json" },
    schema,
    context
  );
  assert.deepStrictEqual(resolvedExplicit, {
    owner: "other-owner",
    repo: "other-repo",
    path: "package.json"
  });

  // Test README path inference
  const resolvedReadme = resolveGithubToolArgs(
    "get_file_contents",
    {},
    schema,
    context,
    "Read the README.md please"
  );
  assert.deepStrictEqual(resolvedReadme, {
    owner: "ownyourwebsite",
    repo: "ai-playground",
    path: "README.md"
  });

  // Conversation context: one linked repository is filled in, two are ambiguous, bare word/word never counts
  assert.deepStrictEqual(resolveGithubToolArgs("get_file_contents", { path: "package.json" }, schema,
    [user("Check https://github.com/ownyourwebsite/ai-playground")]),
    { owner: "ownyourwebsite", repo: "ai-playground", path: "package.json" });
  assert.deepStrictEqual(resolveGithubToolArgs("get_file_contents", { path: "package.json" }, schema,
    [user("Compare github.com/a/one with github.com/b/two")]), { path: "package.json" });
  assert.deepStrictEqual(resolveGithubToolArgs("get_file_contents", {}, schema,
    [user("Please open the README, it explains the client/server split.")]), { path: "README.md" });

  // Test README path not inferred for ambiguous prompt
  const resolvedAmbiguous = resolveGithubToolArgs(
    "get_file_contents",
    {},
    schema,
    context,
    "Read the config please"
  );
  assert.deepStrictEqual(resolvedAmbiguous, {
    owner: "ownyourwebsite",
    repo: "ai-playground"
  });
});

test("validateToolArgs", () => {
  const schema = {
    type: "object" as const,
    properties: {
      owner: { type: "string" },
      repo: { type: "string" },
      path: { type: "string" }
    },
    required: ["owner", "repo", "path"]
  };

  // Valid args
  assert.deepStrictEqual(
    validateToolArgs({ owner: "o", repo: "r", path: "p" }, schema),
    { valid: true, missingFields: [] }
  );

  // Missing path
  assert.deepStrictEqual(
    validateToolArgs({ owner: "o", repo: "r" }, schema),
    { valid: false, missingFields: ["path"] }
  );

  // Missing all
  assert.deepStrictEqual(
    validateToolArgs({}, schema),
    { valid: false, missingFields: ["owner", "repo", "path"] }
  );
});
