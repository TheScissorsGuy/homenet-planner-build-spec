/*
 * HomeNet Planner extension UI kit. Load it in a frame with
 *   <script src="/ext-sdk/homenet-ui.js"></script>
 *   <link rel="stylesheet" href="/ext-sdk/homenet-ui.css">
 * and use `window.homenet` (typed as HomenetUi in @homenet/extension-sdk).
 *
 * The frame is sandboxed: it can't make network requests or read the app's storage. Everything
 * goes through postMessage to the app, which checks the extension's permissions on the server.
 */
(function () {
  'use strict';
  var parentWin = window.parent;
  var nextId = 1;
  var pending = {};
  var listeners = { context: [], changed: [] };
  var resolveReady;
  var ready = new Promise(function (r) {
    resolveReady = r;
  });

  function send(msg) {
    msg.homenet = 1;
    // The app's origin isn't visible from an opaque-origin frame; the app checks the source window.
    parentWin.postMessage(msg, '*');
  }

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending[id] = { resolve: resolve, reject: reject };
      send({ type: 'call', id: id, method: method, params: params });
    });
  }

  function applyTheme(ctx) {
    var root = document.documentElement;
    root.setAttribute('data-theme', ctx.theme);
    root.setAttribute('data-units', ctx.units);
  }

  window.addEventListener('message', function (e) {
    if (e.source !== parentWin) return;
    var m = e.data;
    if (!m || m.homenet !== 1) return;
    if (m.type === 'context') {
      api.context = m.context;
      applyTheme(m.context);
      resolveReady(m.context);
      listeners.context.forEach(function (fn) {
        fn(m.context);
      });
    } else if (m.type === 'changed') {
      listeners.changed.forEach(function (fn) {
        fn();
      });
    } else if (m.type === 'result') {
      var p = pending[m.id];
      if (!p) return;
      delete pending[m.id];
      if (m.ok) p.resolve(m.value);
      else p.reject(new Error(m.error));
    }
  });

  var observer = null;
  var api = {
    ready: ready,
    context: null,
    on: function (event, fn) {
      var list = listeners[event];
      if (!list) throw new Error('Unknown event ' + event);
      list.push(fn);
      return function () {
        var i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      };
    },
    plan: {
      snapshot: function () {
        return call('plan.snapshot');
      },
    },
    catalog: {
      list: function (query) {
        return call('catalog.list', query || null);
      },
    },
    settings: function () {
      return call('settings.get');
    },
    rpc: function (method, params) {
      return call('rpc', { method: method, params: params === undefined ? null : params });
    },
    /** With the location permission: the browser's position, rounded (the browser asks first). */
    location: function () {
      return call('location.get');
    },
    navigate: function (path) {
      call('navigate', path);
    },
    resize: function (height) {
      var h = height || Math.ceil(document.documentElement.scrollHeight);
      call('resize', { height: h });
    },
    autoResize: function () {
      if (observer) return;
      var last = 0;
      observer = new ResizeObserver(function () {
        var h = Math.ceil(document.documentElement.scrollHeight);
        if (Math.abs(h - last) > 2) {
          last = h;
          api.resize(h);
        }
      });
      observer.observe(document.body);
    },
    esc: function (s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    },
  };

  window.homenet = api;
  send({ type: 'ready' });
})();
