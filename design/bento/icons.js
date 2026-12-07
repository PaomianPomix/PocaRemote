/* 图标精灵：24 网格线性图标，stroke 由 CSS 控制（currentColor）。
   统一 1.6 线宽、圆头圆角，与 iconoir 视觉一致。 */
(function () {
  var P = {
    grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/>',
    session: '<rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 17v4"/><path d="M9.5 10.5v-2l4 2.5-4 2.5v-3z" fill="currentColor" stroke="none"/>',
    display: '<rect x="2.5" y="4" width="19" height="13" rx="2.5"/><path d="M8 21h8M12 17v4"/>',
    network: '<circle cx="12" cy="12" r="2"/><path d="M12 4a8 8 0 0 1 8 8M12 20a8 8 0 0 1-8-8M12 7.5a4.5 4.5 0 0 1 4.5 4.5M12 16.5A4.5 4.5 0 0 1 7.5 12"/>',
    logs: '<rect x="2.5" y="4" width="19" height="16" rx="2.5"/><path d="M7 9.5l2.5 2.5L7 14.5M12.5 15h4.5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M21.5 12h-3M5.5 12h-3M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1M18.7 18.7l-2.1-2.1M7.4 7.4L5.3 5.3"/>',
    shield: '<path d="M12 3l7.5 3v5.5c0 4.4-3.1 8.1-7.5 9.5-4.4-1.4-7.5-5.1-7.5-9.5V6L12 3z"/><path d="M9.5 12l1.8 1.8L14.8 10"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0"/><path d="M16.5 5.2a3.2 3.2 0 0 1 0 5.6M18 14.4A6.2 6.2 0 0 1 21.2 20"/>',
    devices: '<rect x="2.5" y="5" width="13" height="10" rx="2"/><rect x="15.5" y="9" width="6" height="11" rx="1.8"/><path d="M6 19h6"/>',
    layers: '<path d="M12 3l9 4.5-9 4.5-9-4.5L12 3z"/><path d="M3 12l9 4.5 9-4.5M3 16.5L12 21l9-4.5"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16.5 6.5l2 2M14 9l2 2"/>',
    audit: '<path d="M6 3.5h9l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V5A1.5 1.5 0 0 1 6.5 3.5z"/><path d="M14.5 3.5V8h4.5M8.5 13h7M8.5 16.5h4.5"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/>',
    power: '<path d="M12 3v8"/><path d="M6.8 6.8a8 8 0 1 0 10.4 0"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v4.5h-4.5"/>',
    download: '<path d="M12 3.5v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17"/>',
    check: '<path d="M4.5 12.5l5 5 10-11"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    alert: '<path d="M12 3.5l9 15.5H3L12 3.5z"/><path d="M12 10v4M12 16.5v.5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.5v.5"/>',
    chevR: '<path d="M9 5.5l6.5 6.5L9 18.5"/>',
    chevD: '<path d="M5.5 9L12 15.5 18.5 9"/>',
    copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.2"/><path d="M15.5 8.5V5.7A2.2 2.2 0 0 0 13.3 3.5H5.7A2.2 2.2 0 0 0 3.5 5.7v7.6a2.2 2.2 0 0 0 2.2 2.2h2.8"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    filter: '<path d="M3.5 5.5h17l-6.5 7.5V20l-4-2v-5L3.5 5.5z"/>',
    pause: '<rect x="7" y="5" width="3.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="3.5" height="14" rx="1.2"/>',
    play: '<path d="M7.5 4.8l11 7.2-11 7.2V4.8z"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M6.5 13.5h.01M17 13.5h.01M9 16.5h6"/>',
    mouse: '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 7v3.5"/>',
    gamepad: '<rect x="2.5" y="7" width="19" height="10.5" rx="4.5"/><path d="M7.5 10.5v4M5.5 12.5h4M15.5 11.5h.01M17.5 13.5h.01"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    eyeOff: '<path d="M4 4l16 16"/><path d="M9.8 5.9A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.2 4M6.3 8.2A17 17 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.4 9.4 0 0 0 3.4-.6"/><path d="M9.9 9.9a2.8 2.8 0 0 0 3.9 3.9"/>',
    sliders: '<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"/><circle cx="15" cy="6.5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17.5" r="2"/>',
    gauge: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="M12 16l4-4.5"/>',
    route: '<circle cx="5.5" cy="6" r="2.5"/><circle cx="18.5" cy="18" r="2.5"/><path d="M8 6h6a4 4 0 0 1 0 8H10a4 4 0 0 0 0 8h6"/>',
    ticket: '<path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h14a1.5 1.5 0 0 1 1.5 1.5v2a2 2 0 0 0 0 4v2A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5v-2a2 2 0 0 0 0-4v-2z"/><path d="M14 7v11" stroke-dasharray="2 2.5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.2l3.2 2"/>',
    server: '<rect x="3" y="4" width="18" height="6.5" rx="2"/><rect x="3" y="13.5" width="18" height="6.5" rx="2"/><path d="M6.5 7.2h.01M6.5 16.8h.01"/>',
    arrowUp: '<path d="M12 20V4.5M6 10.5l6-6 6 6"/>',
    arrowDown: '<path d="M12 4v15.5M6 13.5l6 6 6-6"/>',
    plus: '<path d="M12 4.5v15M4.5 12h15"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12"/>',
    more: '<circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
    volume: '<path d="M4 9.5h3l4-3.5v12l-4-3.5H4v-5z"/><path d="M15 9.2a4 4 0 0 1 0 5.6M17.8 6.5a7.8 7.8 0 0 1 0 11"/>',
    volumeOff: '<path d="M4 9.5h3l4-3.5v12l-4-3.5H4v-5z"/><path d="M16 9.5l4.5 5M20.5 9.5l-4.5 5"/>',
    maximize: '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    user: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.2 2.3 3.3 5.2 3.3 8.5S14.2 18.2 12 20.5c-2.2-2.3-3.3-5.2-3.3-8.5S9.8 5.8 12 3.5z"/>',
    wifi: '<path d="M3 9.5a13 13 0 0 1 18 0M6.2 13a8.6 8.6 0 0 1 11.6 0M9.5 16.5a4.2 4.2 0 0 1 5 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor" stroke="none"/>',
    lan: '<rect x="9" y="3.5" width="6" height="4.5" rx="1.2"/><rect x="3" y="16" width="6" height="4.5" rx="1.2"/><rect x="15" y="16" width="6" height="4.5" rx="1.2"/><path d="M12 8v4M6 16v-2.5h12V16"/>',
    nat: '<path d="M3.5 12h4M16.5 12h4"/><rect x="7.5" y="8" width="9" height="8" rx="2"/><path d="M10 12h4M12 10v4"/>',
    bolt: '<path d="M13 3L5 13.5h6L11 21l8-10.5h-6L13 3z"/>',
    drag: '<path d="M8 6.5h.01M8 12h.01M8 17.5h.01M16 6.5h.01M16 12h.01M16 17.5h.01"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
    gyro: '<ellipse cx="12" cy="12" rx="8.5" ry="3.4"/><ellipse cx="12" cy="12" rx="3.4" ry="8.5"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/>',
    hand: '<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11M11 10.5V5a1.5 1.5 0 0 1 3 0v5.5M14 11V6.8a1.5 1.5 0 0 1 3 0V14c0 3.6-2.4 6.5-6 6.5-2.6 0-4.2-1.2-5.5-3.4L4 14.2a1.6 1.6 0 0 1 2.7-1.6L8 14"/>',
    move: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>',
    camera: '<path d="M3.5 8.5A2 2 0 0 1 5.5 6.5h2l1.5-2h6l1.5 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9z"/><circle cx="12" cy="13" r="3.2"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    logout: '<path d="M14.5 7V5.5A1.5 1.5 0 0 0 13 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H13a1.5 1.5 0 0 0 1.5-1.5V17"/><path d="M10 12h10.5M17.5 8.5L21 12l-3.5 3.5"/>',
    login: '<path d="M9.5 7V5.5A1.5 1.5 0 0 1 11 4h6.5A1.5 1.5 0 0 1 19 5.5v13a1.5 1.5 0 0 1-1.5 1.5H11a1.5 1.5 0 0 1-1.5-1.5V17"/><path d="M3.5 12H14M10.5 8.5L14 12l-3.5 3.5"/>',
    puzzle: '<path d="M9.5 4.5a1.8 1.8 0 0 1 3.6 0V6h3.4a1 1 0 0 1 1 1v3.4h1.5a1.8 1.8 0 0 1 0 3.6h-1.5V17a1 1 0 0 1-1 1h-3.4v1.5a1.8 1.8 0 0 1-3.6 0V18H6a1 1 0 0 1-1-1v-3.4H3.5a1.8 1.8 0 0 1 0-3.6H5V7a1 1 0 0 1 1-1h3.5V4.5z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M21.5 12H19M5 12H2.5M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8M18.4 18.4l-1.8-1.8M7.4 7.4L5.6 5.6"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    chart: '<path d="M4 20V4M4 20h16"/><rect x="7" y="11" width="3" height="6" rx="1"/><rect x="12.5" y="7" width="3" height="10" rx="1"/><rect x="18" y="13" width="3" height="4" rx="1"/>',
    stack: '<rect x="3" y="3.5" width="18" height="5.5" rx="1.8"/><rect x="3" y="10.5" width="18" height="5" rx="1.8"/><rect x="3" y="17" width="18" height="3.5" rx="1.6"/>',
    cpu: '<rect x="7" y="7" width="10" height="10" rx="2"/><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M10 3.5v3.5M14 3.5v3.5M10 17v3.5M14 17v3.5M3.5 10H7M3.5 14H7M17 10h3.5M17 14h3.5"/>',
    frame: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 9.5h18M8 5v4.5"/>',
    wave: '<path d="M3 12h2.5l2-5 3 10 3-13 3 12 2-4H21"/>'
  };
  var s = '<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true">';
  for (var k in P) {
    s += '<symbol id="i-' + k + '" viewBox="0 0 24 24">' + P[k] + '</symbol>';
  }
  s += '</svg>';
  document.addEventListener('DOMContentLoaded', function () {
    var d = document.createElement('div');
    d.innerHTML = s;
    document.body.insertBefore(d.firstChild, document.body.firstChild);
  });
})();

/* 通用交互：路由切换、分段控件、开关、页签 */
window.BentoUI = {
  route: function (scope, name) {
    scope.querySelectorAll('[data-route]').forEach(function (el) {
      el.hidden = el.dataset.route !== name;
    });
    scope.querySelectorAll('[data-nav]').forEach(function (el) {
      if (el.dataset.nav === name) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    var t = scope.querySelector('[data-crumb]');
    if (t) t.textContent = (scope.querySelector('[data-nav="' + name + '"] .label') || {}).textContent || '';
  },
  seg: function (btn) {
    var g = btn.parentElement;
    g.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', b === btn); });
  },
  toggle: function (el) {
    el.setAttribute('aria-checked', el.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
  },
  tabs: function (scope, group, btn) {
    scope.querySelectorAll('[data-tab-group="' + group + '"]').forEach(function (el) {
      el.hidden = el.dataset.tab !== btn.dataset.tab;
    });
    btn.parentElement.querySelectorAll('button').forEach(function (b) {
      b.setAttribute('aria-pressed', b === btn);
    });
  }
};
