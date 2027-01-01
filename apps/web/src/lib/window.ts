/**
 * T-Cap in a small window of its own, as `npm start` opens it: you come, pick a chat, and go.
 * The address says so the first time (`/?window`), and the window remembers it.
 */
const ASKED = 'tcap.window';
const SIZED = 'tcap.window.sized';

export const small = () => sessionStorage.getItem(ASKED) === '1';

export function startWindow() {
  if (new URLSearchParams(location.search).has('window')) {
    sessionStorage.setItem(ASKED, '1');
    history.replaceState(null, '', '/');
  }
  if (!small()) return;
  // A browser only lets a window close itself while it has been on one page. So pages replace each other here.
  history.pushState = history.replaceState.bind(history);
  // Opened again while the last one still lies behind your work: the new one takes its place.
  const others = new BroadcastChannel(ASKED);
  others.onmessage = () => window.close();
  others.postMessage('opened');
  // From then on the browser remembers the size you give it.
  if (localStorage.getItem(SIZED)) return;
  localStorage.setItem(SIZED, '1');
  window.resizeTo(480, Math.min(780, screen.availHeight));
}
