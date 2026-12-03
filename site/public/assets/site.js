/* 约我 Hit Me Up — 官网共用脚本：中英切换、复制提示词、展开提示词、示例时段、手机底部按钮 */
(function () {
  'use strict';

  var COMMON = {
    zh: {
      copy_done: '已复制',
      copy_hint: '已复制。打开小豆或 Muse，把这段话发过去。',
      copy_fail: '复制没成功。全文已经选好，你可以长按或用键盘复制。',
      prompt_expand: '展开全文',
      prompt_collapse: '收起',
      slot_preview: '你选了{x}。这是试选，没发出预约。'
    },
    en: {
      copy_done: 'Copied',
      copy_hint: 'Copied. Open Xiaodou or Muse and send the message.',
      copy_fail: 'Couldn’t copy it. The text is selected so you can copy it yourself.',
      prompt_expand: 'Show all',
      prompt_collapse: 'Collapse',
      slot_preview: 'You picked {x}. This is a preview, so no request was sent.'
    }
  };

  var EN = {};
  var dict = document.getElementById('i18n-en');
  if (dict) {
    try { EN = JSON.parse(dict.textContent); } catch (e) { EN = {}; }
  }

  var lang = 'zh';
  try {
    var saved = localStorage.getItem('hitmeup-lang');
    if (saved === 'en' || saved === 'zh') lang = saved;
  } catch (e) {}

  function t(key) { return COMMON[lang][key]; }

  var nodes = [].slice.call(document.querySelectorAll('[data-i18n]'));
  nodes.forEach(function (n) { n._zh = n.innerHTML; });
  var zhTitle = document.title;
  var langBtn = document.getElementById('lang');

  window.hmuT = function (key) { return lang === 'en' && EN[key] != null ? EN[key] : null; };
  window.hmuLang = function () { return lang; };

  /* ---------- Prompt expand ---------- */
  var promptWrap = document.getElementById('prompt-wrap');
  var toggleBtn = document.getElementById('toggle-prompt');
  var expanded = false;
  function syncToggle() {
    if (!toggleBtn) return;
    toggleBtn.textContent = t(expanded ? 'prompt_collapse' : 'prompt_expand');
    toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }
  if (toggleBtn && promptWrap) {
    toggleBtn.addEventListener('click', function () {
      expanded = !expanded;
      promptWrap.hidden = !expanded;
      syncToggle();
    });
  }

  /* ---------- Language ---------- */
  function applyLang() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    nodes.forEach(function (n) {
      if (n.closest('.is-copied')) return;
      var k = n.getAttribute('data-i18n');
      n.innerHTML = lang === 'en' && EN[k] != null ? EN[k] : n._zh;
    });
    syncToggle();
    renderSlotNote();
    if (langBtn) {
      langBtn.textContent = lang === 'en' ? '中文' : 'EN';
      langBtn.setAttribute('aria-label', lang === 'en' ? '切换到中文' : 'Switch to English');
    }
    document.title = lang === 'en' ? (document.body.getAttribute('data-title-en') || zhTitle) : zhTitle;
    document.dispatchEvent(new CustomEvent('hitmeup:lang', { detail: lang }));
  }
  if (langBtn) {
    langBtn.addEventListener('click', function () {
      lang = lang === 'en' ? 'zh' : 'en';
      try { localStorage.setItem('hitmeup-lang', lang); } catch (e) {}
      applyLang();
    });
  }

  /* ---------- Copy ---------- */
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'sr-copy';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    return ok;
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function selectNode(node) {
    try {
      var range = document.createRange();
      range.selectNodeContents(node);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) {}
  }

  [].forEach.call(document.querySelectorAll('[data-copy]'), function (btn) {
    var timer = null;
    btn.addEventListener('click', function () {
      var src = document.querySelector(btn.getAttribute('data-copy'));
      if (!src) return;
      var status = document.getElementById(btn.getAttribute('data-status') || '');
      copyText(src.textContent.trim()).then(function (ok) {
        if (timer) clearTimeout(timer);
        var label = btn.querySelector('[data-label]') || btn;
        if (ok) {
          btn.classList.add('is-copied');
          label.textContent = t('copy_done');
          if (status) status.textContent = t('copy_hint');
        } else {
          if (promptWrap && src.id === 'prompt') { expanded = true; promptWrap.hidden = false; syncToggle(); }
          selectNode(src);
          if (status) status.textContent = t('copy_fail');
        }
        timer = setTimeout(function () {
          btn.classList.remove('is-copied');
          var k = label.getAttribute('data-i18n');
          label.innerHTML = lang === 'en' && k && EN[k] != null ? EN[k] : label._zh;
          timer = null;
        }, 2600);
      });
    });
  });

  /* ---------- Sample slot preview (coffee / date) ---------- */
  var slotButtons = [].slice.call(document.querySelectorAll('[data-slot-preview]'));
  var slotNote = document.getElementById('slot-preview-note');
  var activeSlot = null;
  function renderSlotNote() {
    if (!slotNote || !activeSlot) return;
    var day = activeSlot.querySelector('.slot-day');
    var time = activeSlot.querySelector('.slot-time');
    var label = (day ? day.textContent.trim() : '') + ' ' + (time ? time.textContent.trim() : '');
    slotNote.textContent = t('slot_preview').replace('{x}', label.trim());
  }
  slotButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      activeSlot = btn;
      slotButtons.forEach(function (other) {
        var on = other === btn;
        other.classList.toggle('is-selected', on);
        other.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderSlotNote();
    });
  });

  /* ---------- Mobile sticky CTA ---------- */
  var mobileCta = document.getElementById('mobile-cta');
  var heroActions = document.querySelector('.hero-actions');
  var promptSection = document.getElementById('prompt-section');
  if (mobileCta && 'IntersectionObserver' in window) {
    var seen = { hero: true, prompt: false };
    var update = function () {
      mobileCta.classList.toggle('is-visible', !seen.hero && !seen.prompt);
    };
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.target === heroActions) seen.hero = e.isIntersecting;
        if (e.target === promptSection) seen.prompt = e.isIntersecting;
      });
      update();
    });
    if (heroActions) io.observe(heroActions);
    if (promptSection) io.observe(promptSection);
  }

  if (lang === 'en') applyLang();
  else syncToggle();
})();
