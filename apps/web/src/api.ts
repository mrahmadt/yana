// Calls to Yana Server. Errors carry the server's message, which is written for people.

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const SETUP_TOKEN_KEY = 'yana.setupToken';

// The token of the one-time setup link, kept for this browser tab until the admin account exists.
export const setupToken = {
  get: () => sessionStorage.getItem(SETUP_TOKEN_KEY),
  set: (token: string) => sessionStorage.setItem(SETUP_TOKEN_KEY, token),
  clear: () => sessionStorage.removeItem(SETUP_TOKEN_KEY),
};

export async function api<T = void>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const token = setupToken.get();
  if (token) headers['x-setup-token'] = token;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Yana could not be reached. Check your connection and try again.', 0);
  }
  if (!response.ok) {
    let message = 'Something went wrong. Try again.';
    try {
      const data = (await response.json()) as { message?: string | string[] };
      const text = Array.isArray(data.message) ? data.message[0] : data.message;
      if (text) message = text;
    } catch {}
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}
