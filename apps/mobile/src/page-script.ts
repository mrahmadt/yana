import type { Platform } from 'react-native';

// Runs in the server's page before the page itself. It gives the page `window.yanaPhone` (typed in
// apps/web/src/phone/bridge.ts) and does what a browser does and a web view does not: downloads, new windows, telling
// the app which look and language the page has. Written as text because the app is compiled and has no source to send. It can run
// more than once in a page (react-native-webview does not promise the early run on Android): only the first counts.
export function pageScript({
  key,
  platform,
  version,
  textSize,
}: {
  key: string;
  platform: typeof Platform.OS;
  version: string;
  // Null on Android, whose web view follows the phone's text size by itself.
  textSize: number | null;
}) {
  return `(function () {
  if (window.top !== window || window.yanaPhone || !window.ReactNativeWebView) return;
  var key = ${JSON.stringify(key)}, last = 0, waiting = {};
  var send = function (name, args, id) {
    window.ReactNativeWebView.postMessage(JSON.stringify({ key: key, id: id, name: name, args: args }));
  };
  send('started');
  window.yanaPhone = {
    platform: ${JSON.stringify(platform)},
    version: ${JSON.stringify(version)},
    textSize: ${textSize ?? 'undefined'},
    ideas: true,
    call: function (name, args) {
      return new Promise(function (resolve, reject) {
        var id = ++last;
        waiting[id] = { resolve: resolve, reject: reject };
        send(name, args, id);
      });
    },
    answer: function (id, ok, value) {
      var call = waiting[id];
      delete waiting[id];
      if (call) ok ? call.resolve(value) : call.reject(new Error(String(value)));
    },
    // A tapped notification: its chat, without loading the page again.
    go: function (path) {
      history.pushState(null, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
    },
    // Android's back button: closes what is open over the page. False when nothing is.
    back: function () {
      var sheets = document.querySelectorAll('.sheet-scrim:not(.leaving) > .menu');
      if (sheets.length) {
        sheets[sheets.length - 1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      var dialogs = document.querySelectorAll('dialog[open]');
      var dialog = dialogs[dialogs.length - 1];
      if (dialog) {
        if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
        return true;
      }
      var drawer = document.querySelector('.sidebar.open');
      if (!drawer) return false;
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return true;
    }
  };

  // Downloads, and the server's own files that open in a new tab: handed to the phone's share sheet.
  var download = function (link) {
    var url = new URL(link.href, location.href);
    if (url.protocol !== 'blob:' && url.origin !== location.origin) return false;
    if (!link.hasAttribute('download') && !(link.target === '_blank' && url.pathname.indexOf('/api/') === 0)) return false;
    if (url.protocol !== 'blob:' && link.hasAttribute('download')) {
      // To the phone's disk, by the app itself: a file of any size stays out of the page's memory.
      fetch('/api/downloads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: url.pathname + url.search }),
      }).then(function (response) {
        // A server from before such links, or another kind of download.
        if (response.status === 404 || response.status === 400) return throughPage(link, url);
        if (!response.ok) throw new Error(String(response.status));
        return response.json().then(function (body) {
          send('download', { name: link.getAttribute('download') || 'file', link: body.link });
        });
      }).catch(function () { send('file-failed'); });
      return true;
    }
    throughPage(link, url);
    return true;
  };
  var throughPage = function (link, url) {
    fetch(url.href).then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      return response.blob();
    }).then(function (blob) {
      var reader = new FileReader();
      reader.onload = function () {
        var name = link.getAttribute('download') || decodeURIComponent(url.pathname.split('/').pop() || 'file');
        if (name.indexOf('.') < 0 && /^[a-z]+\\/[a-z0-9]+$/.test(blob.type)) name += '.' + blob.type.split('/')[1];
        send('file', { name: name, type: blob.type, data: String(reader.result).split(',')[1] || '' });
      };
      reader.readAsDataURL(blob);
    }).catch(function () { send('file-failed'); });
  };
  document.addEventListener('click', function (event) {
    var link = event.target instanceof Element && event.target.closest('a[href]');
    if (link && download(link)) event.preventDefault();
  }, true);
  // Another site opens in the phone's browser. The app refuses it in this view too, but on Android the view asks the
  // app and goes ahead when the answer takes more than a moment.
  document.addEventListener('click', function (event) {
    var link = event.target instanceof Element && event.target.closest('a[href]');
    if (!link || event.defaultPrevented || link.origin === location.origin || link.protocol === 'blob:') return;
    event.preventDefault();
    send('open', link.href);
  });
  var click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.isConnected || !download(this)) click.call(this);
  };

  // A new window is the phone's browser. An empty one is refused: the page then opens the address itself.
  window.open = function (address) {
    if (address && String(address) !== 'about:blank') send('open', new URL(address, location.href).href);
    return null;
  };

  var tellTheme = function () {
    var theme = document.documentElement.getAttribute('data-theme');
    send('theme', theme === 'light' || theme === 'dark' ? theme : null);
  };
  // Written by the page once its texts are there (showLanguage in apps/web/src/i18n/index.ts); an older server's page
  // does not.
  var tellLanguage = function () {
    var language = document.documentElement.getAttribute('data-language');
    if (language) send('language', language);
  };
  var watch = function () {
    new MutationObserver(tellTheme).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    new MutationObserver(tellLanguage).observe(document.documentElement, { attributeFilter: ['data-language'] });
    tellTheme();
    tellLanguage();
  };
  if (document.documentElement) watch();
  else document.addEventListener('DOMContentLoaded', watch);
  window.dispatchEvent(new Event('yana-phone'));
})(); true;`;
}
