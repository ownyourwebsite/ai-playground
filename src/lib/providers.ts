import type { AppSettings, Provider } from "./types";

/**
 * Model id used when the user has not chosen one. Provider catalogs change
 * often, so this is only a starting point: the settings modal suggests the
 * live list from each provider's models endpoint (see /api/models), and a
 * retired id surfaces as a "model not found" error instead of failing silently.
 */
export const DEFAULT_MODELS: Record<Provider, string> = {
  openai: "gpt-5.6-luna",
  anthropic: "claude-sonnet-5",
  groq: "qwen/qwen3.8-27b",
  ollama: "llama3",
  custom: "custom",
};

/**
 * What a model-picker value ("openai", "custom", "custom-<saved id>", ...)
 * resolves to: the provider, the model id, and only that provider's own
 * endpoint and key. Callers never need another provider's secret.
 */
export type ProviderSelection = {
  provider: Provider;
  model: string;
  /** Ollama URL or OpenAI-compatible base URL; hosted providers have none. */
  baseUrl?: string;
  key?: string;
};

export function resolveProviderSelection(uiModel: string, settings: AppSettings): ProviderSelection {
  if (uiModel.startsWith("custom-")) {
    const saved = settings.savedProviders?.find(provider => provider.id === uiModel.slice(7));
    // A saved provider uses its own key only: never fall back to the main
    // custom key, which belongs to a different endpoint.
    if (saved) return { provider: "custom", model: saved.model || "custom", baseUrl: saved.baseUrl, key: saved.key };
  }
  switch (uiModel) {
    case "anthropic":
      return { provider: "anthropic", model: settings.anthropicModel || DEFAULT_MODELS.anthropic, key: settings.anthropicKey };
    case "groq":
      return { provider: "groq", model: settings.groqModel || DEFAULT_MODELS.groq, key: settings.groqKey };
    case "ollama":
      return { provider: "ollama", model: settings.ollamaModel || DEFAULT_MODELS.ollama, baseUrl: settings.ollamaUrl };
    case "custom":
      return { provider: "custom", model: settings.customModel || DEFAULT_MODELS.custom, baseUrl: settings.customBaseUrl, key: settings.customKey };
    case "openai":
      return { provider: "openai", model: settings.openAiModel || DEFAULT_MODELS.openai, key: settings.openAiKey };
    default:
      // Not a picker value (e.g. a bare model id from an old version). The
      // composer refuses to send until a configured provider is selected.
      return { provider: "openai", model: uiModel || DEFAULT_MODELS.openai, key: settings.openAiKey };
  }
}

/**
 * Credential headers for /api/chat. Only the selected provider's key is sent,
 * so a request to one provider never carries the keys of the others.
 */
export function providerRequestHeaders(selection: ProviderSelection): Record<string, string> {
  const key = selection.key?.trim();
  switch (selection.provider) {
    case "openai": return key ? { "x-openai-key": key } : {};
    case "anthropic": return key ? { "x-anthropic-key": key } : {};
    case "groq": return key ? { "x-groq-key": key } : {};
    case "custom": {
      const baseUrl = selection.baseUrl?.trim();
      return { ...(key ? { "x-custom-key": key } : {}), ...(baseUrl ? { "x-custom-base-url": baseUrl } : {}) };
    }
    case "ollama": return {}; // The Ollama URL travels in the body; Ollama has no key.
  }
}
