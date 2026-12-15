export type ProviderKind = 'api_key' | 'server' | 'subscription';
export type ProviderInfo = { id: string; label: string; kind: ProviderKind };

export type ListedModel = { id: string; name: string; contextWindow: number | null };

// What a ChatGPT connection keeps: the client id that OpenAI issued to Yana for the account, who the account is, and its
// tokens. `expiresAt` is when the access token runs out, in milliseconds since the epoch.
export type ChatGptTokens = {
  clientId: string;
  subject: string;
  email: string | null;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

// What a GitHub Copilot connection keeps: the GitHub token of the sign-in, and the short-lived Copilot token that it was
// last exchanged for, with the address of the Copilot API that the Copilot token is for.
export type CopilotTokens = {
  githubToken: string;
  login: string;
  copilotToken?: string;
  apiUrl?: string;
  expiresAt?: number;
};

export type KeyCredential = { provider: string; apiKey?: string; baseUrl?: string };
export type ChatGptCredential = { provider: 'chatgpt'; tokens: ChatGptTokens };
export type CopilotCredential = { provider: 'github-copilot'; tokens: CopilotTokens };
export type Credential = KeyCredential | ChatGptCredential | CopilotCredential;

export type AiOptions = {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onCredentialChange?: (credential: Credential) => void | Promise<void>;
};
