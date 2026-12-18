// Fake secrets for every test Worker; tests never reach a live provider.
export const FAKE = {
  OPENAI_API_KEY: "fake-openai-key",
  ANTHROPIC_API_KEY: "fake-anthropic-key",
  GEMINI_API_KEY: "fake-gemini-key",
  OPENROUTER_API_KEY: "fake-openrouter-key",
  ADMIN_SECRET: "fake-admin-secret",
};
