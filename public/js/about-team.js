// ===================== ABOUT PAGE: TEAM CARDS =====================
// Moved out of an inline <script> in about.html. The CSP (helmet,
// scriptSrc 'self') blocks inline scripts, so that copy never ran and the
// console showed a CSP error. Loaded with
// <script src="js/about-team.js"></script> at the end of about.html.

/* Team card name splitter — Frontend (karuta) needs per-letter
   <span>s so each character can have its own animation-delay via
   :nth-child(). Designer (flower bloom) animates the whole name
   as one block, so it stays as plain text. No-op if JS is
   disabled; cards just show the name without the animation. */
(function () {
  document.querySelectorAll('.about-team__card--frontend .about-team__name-text').forEach(function (el) {
    var text = el.textContent;
    el.textContent = '';
    var frag = document.createDocumentFragment();
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var span = document.createElement('span');
      span.textContent = ch === ' ' ? ' ' : ch;
      span.style.animationDelay = (i * 30) + 'ms';
      frag.appendChild(span);
    }
    el.appendChild(frag);
  });
})();

/* Scroll-in intro — fires each card's name animation once when
   the team section first becomes visible (IntersectionObserver,
   threshold 0.15). After the intro plays, hover behaves normally
   (the same keyframes re-fire on :hover). Implemented by adding
   a `.is-intro` class on each card; CSS rules above use that
   class to trigger the same animations scroll-in-only-cards use.

   Belt-and-suspenders:
   1. If IO is supported, observe and react.
   2. Also fire the intro after a 600ms timeout regardless — covers
      browsers where IO silently fails or the section is in the
      viewport at first paint (Chrome pre-paint, headless, etc.). */
(function () {
  var team = document.querySelector('.about-team__grid');
  if (!team) return;

  var cards = team.querySelectorAll('.about-team__card');
  var perCardStagger = 140; /* ms between each card's intro start */
  var fired = false;

  function fireIntro() {
    if (fired) return;
    fired = true;
    cards.forEach(function (card, idx) {
      setTimeout(function () {
        card.classList.add('is-intro');
      }, idx * perCardStagger);
    });
  }

  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          fireIntro();
          io.disconnect();
        }
      });
    }, { threshold: 0.15 });
    io.observe(team);
  } else {
    fireIntro();
    return;
  }

  /* Guarantee: even if IO never fires, the intro plays 600ms
     after script load. Keeps cards from staying in initial
     state if some IO/browser edge case prevents observation. */
  setTimeout(fireIntro, 600);
})();
