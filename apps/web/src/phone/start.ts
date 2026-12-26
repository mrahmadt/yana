// The start of the phone app: on the chat that was open last, and with the app's own first picture until it is there.

const LAST_CHAT = 'yana.lastChat';
const PAINT_MS = 50;
const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const CHAT = new RegExp(`^/s/${ID}/[ag]/${ID}/?$`, 'i');

export const lastChat = {
  // Every page tells it; only a chat counts.
  see: (pathname: string) => {
    if (window.yanaPhone && CHAT.test(pathname)) localStorage.setItem(LAST_CHAT, pathname);
  },
  path: () => {
    const path = localStorage.getItem(LAST_CHAT);
    return path && CHAT.test(path) ? path : null;
  },
  // Its assistant or group is gone.
  forget: (pathname: string) => {
    if (localStorage.getItem(LAST_CHAT) === pathname) localStorage.removeItem(LAST_CHAT);
  },
};

// Before the router reads the address. The app asks for the server's first page, unless a notification, a code or the
// app's icon led to another one.
export function openLastChat() {
  const path = lastChat.path();
  if (window.yanaPhone && location.pathname === '/' && !location.search && path) history.replaceState(null, '', path);
}

// Tells the app once nothing on the page says that it is loading.
export function tellShown(root: HTMLElement) {
  if (!window.yanaPhone) return window.addEventListener('yana-phone', () => tellShown(root), { once: true });
  let done: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    if (root.querySelector('.app-loading, .page-loading')) {
      // It was only the moment between two pages.
      clearTimeout(done);
      done = undefined;
      return;
    }
    // A moment to be painted. Not an animation frame: Android draws none under the app's picture. An older app does not
    // know the call.
    done ??= setTimeout(() => {
      watch.disconnect();
      window.yanaPhone?.call('shown').catch(() => {});
    }, PAINT_MS);
  };
  const watch = new MutationObserver(look);
  watch.observe(root, { childList: true, subtree: true });
}
