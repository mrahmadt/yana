// What the desktop app gives its own connection page (apps/desktop/preload.cjs). The server's pages never get it.
// The desktop app's main process has the same shapes in apps/desktop/src/connect.ts.

// Why an address is not a Yana server that can be opened.
export type ConnectProblem = 'invalid' | 'unreachable' | 'not-yana';

// What the connection page shows first: the address form, or the server that did not load.
export type ConnectStart = { mode: 'enter'; server?: string } | { mode: 'unreachable'; server: string };

export interface DesktopBridge {
  // The operating system, as Node names it: darwin, win32 or linux.
  platform: string;
  // The language that the app shows itself in.
  language(): Promise<string>;
  start(): Promise<ConnectStart>;
  // Checks the address and, when a Yana server answers there, remembers it and opens it in the window.
  connect(address: string): Promise<{ ok: true } | { ok: false; problem: ConnectProblem }>;
  // Opens the remembered server again.
  retry(): Promise<void>;
}

declare global {
  interface Window {
    yanaDesktop?: DesktopBridge;
  }
}
