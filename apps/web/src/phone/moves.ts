import type { createBrowserRouter } from 'react-router';
import { pageDepth } from '../app/menu-swipe';

type Router = ReturnType<typeof createBrowserRouter>;
type Place = { pathname: string; search: string };

// In the phone app a page that is deeper than the one before slides in over it, and slides away again on the way
// back, as the screens of an app do. Pages side by side (an assistant's tabs, two chats) change at once. The router
// makes the two pictures (a view transition); styles.css moves them by `data-move` on the page.

// How near the edge the iPhone's own back swipe begins.
const EDGE_PX = 40;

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
  // sees such a swipe as a touch that begins at the edge and is taken away from it, and goes back when the finger has
  // let go. Which edge it is goes by the phone's language, not by the page's.
  let atEdge = false;
  let swiped = false;
  document.addEventListener(
    'touchstart',
    ({ touches }) => {
      const x = touches[0]?.clientX ?? Number.NaN;
      atEdge = touches.length === 1 && Math.min(x, window.innerWidth - x) <= EDGE_PX;
      swiped = false;
    },
    { passive: true },
  );
  document.addEventListener('touchcancel', () => {
    swiped = atEdge && window.yanaPhone?.platform === 'ios';
    atEdge = false;
  });
  document.addEventListener('touchend', () => {
    atEdge = false;
  });

  // Back and forward in the history: the address is already the new one, the router still has the old one.
  window.addEventListener('popstate', () => {
    page.dataset.move = moving() && !swiped ? moveBetween(router.state.location, window.location) : 'none';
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
