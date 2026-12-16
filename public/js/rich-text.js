/* ---------------------------------------------------------
   rich-text.js — safe formatter for question and answer text.

   Input comes from the user's plain <textarea>. The toolbar
   (js/toolbar.js) inserts this markup:

     **bold**      bold
     _italic_      italic
     - item        bulleted list (one line per item)
     \(x^2\)       equation (LaTeX inside \( \))

   Every user character is HTML-escaped first. Only this file
   adds tags, so user text can never inject HTML or script.

   Equations become native MathML (no external library).
   Simple LaTeX is supported: ^, _, \frac{}{}, \sqrt{},
   Greek letters and common math symbols.

   Exposed as window.OlongNotes.richText:
     toHtml(text)    block output (paragraphs and lists)
     toInline(text)  one-line output (titles)
     texToMathML(tex)  MathML body for one formula
--------------------------------------------------------- */
(function () {
  'use strict';

  const GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
    eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
    xi: 'ξ', omicron: 'ο', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
    upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  };

  const SYMBOLS = {
    times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤',
    ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
    to: '→', rightarrow: '→', leftarrow: '←', infty: '∞', sum: '∑',
    prod: '∏', int: '∫', in: '∈', notin: '∉', subset: '⊆', forall: '∀',
    exists: '∃', partial: '∂', nabla: '∇', degree: '°', angle: '∠',
    perp: '⊥', parallel: '∥', ldots: '…', cdots: '⋯',
  };

  const SPACES = { quad: '0.5em', qquad: '1em', ',': '0.167em', ';': '0.278em', ':': '0.278em' };

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ---------- LaTeX (small subset) -> MathML ----------
  // Every literal character is escaped before it goes into the output.
  function texToMathML(tex) {
    const src = String(tex === null || tex === undefined ? '' : tex).slice(0, 2000);
    let i = 0;

    function skipSpace() {
      while (i < src.length && /\s/.test(src[i])) i++;
    }

    function row(x) {
      return '<mrow>' + x + '</mrow>';
    }

    function readRawGroup() {
      skipSpace();
      if (src[i] !== '{') return '';
      let depth = 0;
      let out = '';
      while (i < src.length) {
        const c = src[i++];
        if (c === '{') {
          depth++;
          if (depth === 1) continue;
        } else if (c === '}') {
          depth--;
          if (depth === 0) break;
        }
        out += c;
      }
      return out;
    }

    function readArg() {
      skipSpace();
      if (src[i] === '{') {
        i++;
        const inner = parseSeq('}');
        if (src[i] === '}') i++;
        return row(inner);
      }
      return row(readAtom());
    }

    function command(name) {
      if (name === 'frac') {
        const a = readArg();
        const b = readArg();
        return '<mfrac>' + a + b + '</mfrac>';
      }
      if (name === 'sqrt') {
        return '<msqrt>' + readArg() + '</msqrt>';
      }
      if (name === 'text' || name === 'textrm' || name === 'mbox') {
        return '<mtext>' + escapeHtml(readRawGroup()) + '</mtext>';
      }
      if (name === 'mathrm' || name === 'mathbf' || name === 'mathit') {
        return '<mi>' + escapeHtml(readRawGroup()) + '</mi>';
      }
      if (name === 'left' || name === 'right' || name === 'displaystyle' || name === 'limits') {
        return '';
      }
      if (Object.prototype.hasOwnProperty.call(GREEK, name)) {
        return '<mi>' + GREEK[name] + '</mi>';
      }
      if (Object.prototype.hasOwnProperty.call(SYMBOLS, name)) {
        return '<mo>' + SYMBOLS[name] + '</mo>';
      }
      if (Object.prototype.hasOwnProperty.call(SPACES, name)) {
        return '<mspace width="' + SPACES[name] + '"></mspace>';
      }
      // Unknown command: keep it visible as plain text, escaped.
      return '<mi>' + escapeHtml('\\' + name) + '</mi>';
    }

    function readAtom() {
      skipSpace();
      if (i >= src.length) return '';
      const ch = src[i];

      if (ch === '{') {
        i++;
        const inner = parseSeq('}');
        if (src[i] === '}') i++;
        return row(inner);
      }

      if (ch === '\\') {
        i++;
        if (i >= src.length) return '';
        if (/[a-zA-Z]/.test(src[i])) {
          let name = '';
          while (i < src.length && /[a-zA-Z]/.test(src[i])) name += src[i++];
          return command(name);
        }
        const c = src[i++];
        if (c === '\\') return '';
        if (c === ',' || c === ';' || c === ':') return '<mspace width="0.2em"></mspace>';
        if (c === '!' || c === ' ') return '';
        return '<mo>' + escapeHtml(c) + '</mo>';
      }

      if (/[0-9]/.test(ch)) {
        let n = '';
        while (i < src.length && /[0-9.]/.test(src[i])) n += src[i++];
        return '<mn>' + escapeHtml(n) + '</mn>';
      }

      if (/[a-zA-Z]/.test(ch)) {
        let n = '';
        while (i < src.length && /[a-zA-Z]/.test(src[i])) n += src[i++];
        return '<mi>' + escapeHtml(n) + '</mi>';
      }

      i++;
      if (ch === '^' || ch === '_' || ch === '&') {
        return '<mtext>' + escapeHtml(ch) + '</mtext>';
      }
      if ('+-*/=<>()[]|!,.;:'.indexOf(ch) !== -1) {
        return '<mo>' + escapeHtml(ch) + '</mo>';
      }
      return '<mtext>' + escapeHtml(ch) + '</mtext>';
    }

    function parseSeq(stop) {
      let out = '';
      while (i < src.length) {
        skipSpace();
        if (stop && src[i] === stop) break;
        const before = i;
        const base = readAtom();
        if (i === before) {
          if (!base) break;
        }
        if (!base) continue;

        let sub = null;
        let sup = null;
        for (;;) {
          skipSpace();
          if (src[i] === '_') {
            i++;
            sub = readArg();
          } else if (src[i] === '^') {
            i++;
            sup = readArg();
          } else {
            break;
          }
        }

        let atom = base;
        if (sub !== null && sup !== null) {
          atom = '<msubsup>' + row(atom) + sub + sup + '</msubsup>';
        } else if (sub !== null) {
          atom = '<msub>' + row(atom) + sub + '</msub>';
        } else if (sup !== null) {
          atom = '<msup>' + row(atom) + sup + '</msup>';
        }
        out += atom;
      }
      return out;
    }

    return parseSeq(null);
  }

  function renderMath(tex) {
    const src = String(tex === null || tex === undefined ? '' : tex).trim();
    if (!src) return '';
    return '<span class="rt-math"><math xmlns="http://www.w3.org/1998/Math/MathML">' +
      texToMathML(src) + '</math></span>';
  }

  // ---------- Inline formatting ----------
  // Applied to already-escaped text, so only these safe tags are added.
  function formatSegment(text) {
    let s = escapeHtml(text);
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w_])_([^_\n]+?)_(?=$|[^\w_])/g, '$1<em>$2</em>');
    s = s.replace(/\*([^*\n]+?)\*/g, '<em>$1</em>');
    return s;
  }

  const MATH_RE = /\\\(([\s\S]*?)\\\)/g;

  function formatInline(text) {
    const src = String(text === null || text === undefined ? '' : text);
    let out = '';
    let last = 0;
    let m;
    MATH_RE.lastIndex = 0;
    while ((m = MATH_RE.exec(src))) {
      out += formatSegment(src.slice(last, m.index));
      out += renderMath(m[1]);
      last = m.index + m[0].length;
    }
    out += formatSegment(src.slice(last));
    return out;
  }

  // ---------- Public API ----------
  // Block output: paragraphs and bullet lists. Wrapped in .rt-content.
  function toHtml(raw) {
    const src = String(raw === null || raw === undefined ? '' : raw).replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';

    const parts = [];
    let para = [];
    let list = [];

    function flushPara() {
      if (!para.length) return;
      parts.push('<p>' + para.map(formatInline).join('<br>') + '</p>');
      para = [];
    }
    function flushList() {
      if (!list.length) return;
      parts.push('<ul>' + list.map((li) => '<li>' + formatInline(li) + '</li>').join('') + '</ul>');
      list = [];
    }

    src.split('\n').forEach((line) => {
      const lm = /^\s*[-*]\s+(.*)$/.exec(line);
      if (lm) {
        flushPara();
        list.push(lm[1]);
      } else if (!line.trim()) {
        flushList();
        flushPara();
      } else {
        flushList();
        para.push(line);
      }
    });
    flushList();
    flushPara();

    if (!parts.length) return '';
    return '<div class="rt-content">' + parts.join('') + '</div>';
  }

  // One-line output for titles. Line breaks become spaces.
  function toInline(raw) {
    const src = String(raw === null || raw === undefined ? '' : raw).replace(/\s*\n\s*/g, ' ').trim();
    return formatInline(src);
  }

  if (typeof window !== 'undefined') {
    window.OlongNotes = window.OlongNotes || {};
    window.OlongNotes.richText = { toHtml, toInline, texToMathML };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { toHtml, toInline, texToMathML };
  }
})();
