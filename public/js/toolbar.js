/* ---------------------------------------------------------
   toolbar.js — shared rich-text composer toolbar helpers.
   Used by both the Answer page (answer-page.js) and the Ask
   Question modal (browse-community.js) so B / I / list /
   math markup behave identically and only live in one file.

   Each toolbar button carries:
     data-format    = 'bold' | 'italic' | 'list' | 'math' | 'emoji'
   and operates on a plain <textarea> (selection-wrap at the
   cursor position). The native <textarea> remains the source
   of truth — we never replace it with a contentEditable.

   The emoji button opens a small picker. The chosen emoji is
   inserted at the cursor. In the Ask modal the emoji button
   (#askAttachEmoji) lives outside the toolbar, so that page
   calls initEmoji(button, textarea) directly.

   Exposed as window.OlongNotesToolbar:
     init(container, textarea)
     initEmoji(button, textarea)
--------------------------------------------------------- */
(function () {
  'use strict';

  // Wrap the current selection (or insert markers with a 'text'
  // placeholder when nothing is selected) and restore focus.
  function wrapSelection(textarea, before, after, placeholder) {
    if (!textarea) return;
    const start = textarea.selectionStart != null ? textarea.selectionStart : 0;
    const end = textarea.selectionEnd != null ? textarea.selectionEnd : 0;
    const selected = textarea.value.slice(start, end);

    if (selected) {
      textarea.setRangeText(before + selected + after, start, end, 'end');
    } else {
      textarea.setRangeText(before + (placeholder || 'text') + after, start, end, 'select');
      // Restore focus so the user can keep typing.
    }
    textarea.focus();
  }

  // Bullet-list: prefix each line of the current selection with "- ".
  function applyList(textarea) {
    if (!textarea) return;
    const start = textarea.selectionStart != null ? textarea.selectionStart : 0;
    const end = textarea.selectionEnd != null ? textarea.selectionEnd : 0;
    const selected = textarea.value.slice(start, end);

    if (selected) {
      const wrapped = '- ' + selected.split('\n').join('\n- ');
      textarea.setRangeText(wrapped, start, end, 'end');
    } else {
      textarea.setRangeText('- ', start, end, 'end');
    }
    textarea.focus();
  }

  // ---------- Emoji picker ----------
  const EMOJIS = [
    '😀', '😁', '😂', '🤣', '😊', '😍', '😘', '😎',
    '🤔', '😅', '🙌', '👏', '🙏', '💪', '👍', '👎',
    '👌', '✅', '❌', '🔥', '⭐', '✨', '💡', '📚',
    '📝', '✏️', '🎓', '💯', '❤️', '💔', '🎉', '🥳',
    '😢', '😭', '😡', '🤯', '😴', '🤗', '😇', '🤓',
    '🧠', '📌', '📖', '🔗', '⚠️', '❓', '❗', '➡️',
    '⬅️', '🔢', '🧪', '🔬', '📐', '📏', '🌍', '🧭',
    '🕒', '💬', '🗣️', '👀',
  ];

  let pickerEl = null;
  let pickerTextarea = null;
  let pickerTrigger = null;

  function insertAtCaret(textarea, text) {
    if (!textarea) return;
    const start = textarea.selectionStart != null ? textarea.selectionStart : textarea.value.length;
    const end = textarea.selectionEnd != null ? textarea.selectionEnd : start;
    if (typeof textarea.setRangeText === 'function') {
      textarea.setRangeText(text, start, end, 'end');
    } else {
      textarea.value = textarea.value.slice(0, start) + text + textarea.value.slice(end);
    }
    textarea.focus();
    try {
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (_) { /* older browsers */ }
  }

  function closePicker() {
    if (pickerEl) pickerEl.hidden = true;
    pickerTrigger = null;
  }

  function positionPicker(btn) {
    if (!pickerEl || !btn) return;
    const r = btn.getBoundingClientRect();
    const pw = 264;
    const ph = 220;
    let left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - pw - 8));
    let top = r.bottom + 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 8);
    pickerEl.style.left = left + 'px';
    pickerEl.style.top = top + 'px';
  }

  function ensurePicker() {
    if (pickerEl) return pickerEl;
    pickerEl = document.createElement('div');
    pickerEl.className = 'emoji-picker';
    pickerEl.setAttribute('role', 'dialog');
    pickerEl.setAttribute('aria-label', 'Choose an emoji');
    pickerEl.hidden = true;

    EMOJIS.forEach((em) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'emoji-picker__item';
      b.textContent = em;
      b.setAttribute('aria-label', 'Insert ' + em);
      b.addEventListener('click', () => {
        if (pickerTextarea) insertAtCaret(pickerTextarea, em);
        closePicker();
      });
      pickerEl.appendChild(b);
    });

    document.body.appendChild(pickerEl);

    document.addEventListener('click', (e) => {
      if (!pickerEl || pickerEl.hidden) return;
      if (pickerEl.contains(e.target)) return;
      if (pickerTrigger && pickerTrigger.contains(e.target)) return;
      closePicker();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && pickerEl && !pickerEl.hidden) closePicker();
    });
    window.addEventListener('resize', () => {
      if (pickerEl && !pickerEl.hidden && pickerTrigger) positionPicker(pickerTrigger);
    });
    return pickerEl;
  }

  function togglePicker(btn, textarea) {
    if (!btn || !textarea) return;
    const el = ensurePicker();
    if (!el.hidden && pickerTrigger === btn) {
      closePicker();
      return;
    }
    pickerTextarea = textarea;
    pickerTrigger = btn;
    el.hidden = false;
    positionPicker(btn);
  }

  function initEmoji(button, textarea) {
    if (!button || !textarea) return;
    if (button.dataset.emojiInit === '1') return;
    button.dataset.emojiInit = '1';
    button.setAttribute('aria-haspopup', 'true');
    button.addEventListener('click', (e) => {
      e.preventDefault();
      togglePicker(button, textarea);
    });
  }

  // Attach click + keyboard handlers to every .toolbar-btn inside
  // `container`, driving `textarea`.
  function init(container, textarea) {
    if (!container || !textarea) return;
    if (container.dataset.toolbarInit === '1') return;
    container.dataset.toolbarInit = '1';
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('.toolbar-btn');
      if (!btn) return;
      e.preventDefault();
      const fmt = btn.dataset.format;
      if (fmt === 'bold') wrapSelection(textarea, '**', '**', 'bold text');
      else if (fmt === 'italic') wrapSelection(textarea, '_', '_', 'italic text');
      else if (fmt === 'list') applyList(textarea);
      else if (fmt === 'math') wrapSelection(textarea, '\\(', '\\)', 'formula');
      else if (fmt === 'emoji') togglePicker(btn, textarea);
    });
  }

  // Expose a tiny API — guard against double-init.
  window.OlongNotesToolbar = window.OlongNotesToolbar || { init, initEmoji };
})();
