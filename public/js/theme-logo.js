// ===================== THEME LOGO SWAP =====================
// index.html and about.html used to hold this code in an inline <script>.
// The Content-Security-Policy (helmet, scriptSrc 'self') blocks inline
// scripts, so the copy there never ran: the console showed a CSP error and
// the dark-theme logo never loaded. This file is loaded with
// <script src="js/theme-logo.js"></script> in <head>, before the first paint.
//
// What it does: pick the white logo (img/olongnotesW.png) for the dark theme
// and the navy logo (img/olongnotes.png) for the light theme, then set it on
// every img.site-logo in the page.
(function () {
  'use strict';

  // about.css keeps the team cards hidden until <html> has .js-anim (see
  // "Progressive enhancement" in css/about.css). Set the class here so
  // about.html keeps its scroll-in animation without an inline script.
  // Only pages that load about.css get the class.
  if (document.querySelector('link[href*="about.css"]')) {
    document.documentElement.classList.add('js-anim');
  }

  try {
    var saved = localStorage.getItem('olongnotes-theme');
    var dark = saved
      ? saved === 'dark'
      : !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var src = dark ? 'img/olongnotesW.png' : 'img/olongnotes.png';

    var reveal = function () {
      var logos = document.querySelectorAll('img.site-logo');
      for (var i = 0; i < logos.length; i++) logos[i].src = src;
      document.documentElement.setAttribute('data-logo-swapped', '1');
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', reveal);
    } else {
      reveal();
    }
  } catch (e) {
    /* storage blocked: keep the default logo in the markup */
  }
})();
