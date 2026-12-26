import type { createBrowserRouter } from 'react-router';
import { pageDepth } from '../app/menu-swipe';

type Router = ReturnType<typeof createBrowserRouter>;
type Place = { pathname: string; search: string };

// In the phone app a page that is deeper than the one before slides in over it, and slides away again on the way
// back, as the screens of an app do. Pages side by side (an assistant's tabs, two chats) change at once. The router
// makes the two pictures (a view transition); styles.css moves them by `data-move` on the page.

// How near the edge the iPhone's own back swipe begins, and how long after it the page it led to may arrive.
const EDGE_PX = 40;
const AFTER_SWIPE_MS = 1000;

const moveBetween = (from: Place, to: Place) => {
  const deeper = pageDepth(to.pathname, to.search) - pageDepth(from.pathname, from.search);
  return deeper > 0 ? 'forward' : deeper < 0 ? 'back' : 'none';
};

// `create` makes the router: what is listened to here must be heard before the router hears it.
export function withMoves(create: () => Router): Router {
  const page = document.documentElement;
  const moving = () =>
    Boolean(window.yanaPhone) &&
    window.matchMedia('(max-width: 47.99rem)').matches &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // The iPhone moves the pages itself during its back swipe: a second move after it would be one too many. The page
  // sees such a swipe as a touch that begins at the edge and is taken away from it.
  let atEdge = false;
  let swipedAt = Number.NEGATIVE_INFINITY;
  document.addEventListener(
    'touchstart',
    ({ touches }) => {
      const x = touches[0]?.clientX ?? Number.NaN;
      atEdge = touches.length === 1 && (page.dir === 'rtl' ? window.innerWidth - x : x) <= EDGE_PX;
    },
    { passive: true },
  );
  document.addEventListener('touchcancel', () => {
    if (atEdge) swipedAt = performance.now();
    atEdge = false;
  });
  document.addEventListener('touchend', () => {
    atEdge = false;
  });
  const swiped = () => window.yanaPhone?.platform === 'ios' && performance.now() - swipedAt < AFTER_SWIPE_MS;

  // Back and forward in the history: the address is already the new one, the router still has the old one.
  window.addEventListener('popstate', () => {
    page.dataset.move = moving() && !swiped() ? moveBetween(router.state.location, window.location) : 'none';
  });

  const router = create();
  const navigate = router.navigate.bind(router);
  router.navigate = ((to: Parameters<Router['navigate']>[0], options?: Parameters<Router['navigate']>[1]) => {
    if (typeof to === 'number' || to === null || !moving()) return navigate(to as never, options);
    const from = router.state.location;
    const address = new URL(
      typeof to === 'string' ? to : `${to.pathname ?? from.pathname}${to.search ?? ''}`,
      window.location.href,
    );
    const move = moveBetween(from, address);
    page.dataset.move = move;
    return navigate(to as never, move === 'none' ? options : { ...options, viewTransition: true });
  }) as Router['navigate'];
  return router;
}
