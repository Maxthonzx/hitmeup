// 约我 Hit Me Up — 公开名片 / 预约弹窗 / 预约状态页的交互脚本。
// 由 site/lib/relay-page.js 渲染的页面加载；不依赖任何外部库。
// 修改本文件后，需同步更新 relay-page.js 里的 RELAY_JS_VERSION（relay-unit 测试会校验）。

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const helper = document.createElement('textarea');
  helper.className = 'sr-only';
  helper.setAttribute('readonly', '');
  helper.value = text;
  document.body.append(helper);
  helper.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {}
  helper.remove();
  return ok;
}

function bindCopy(button, getText, doneLabel = '已复制') {
  if (!button) return;
  const idleLabel = button.textContent;
  let timer = null;
  button.addEventListener('click', async () => {
    const ok = await copyText(getText());
    button.textContent = ok ? doneLabel : '复制没成功，请手动选中再复制';
    button.classList.toggle('is-copied', ok);
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.textContent = idleLabel;
      button.classList.remove('is-copied');
    }, 2000);
  });
}

/* ---------- 头像：外链图片加载失败时换成首字母 ---------- */

for (const img of $$('img.avatar-img[data-initial]')) {
  const fallback = () => {
    const mono = document.createElement('div');
    mono.className = 'avatar avatar-mono';
    mono.setAttribute('aria-hidden', 'true');
    mono.textContent = img.dataset.initial || '约';
    img.replaceWith(mono);
  };
  if (img.complete && img.naturalWidth === 0) fallback();
  else img.addEventListener('error', fallback, { once: true });
}

/* ---------- 预约弹窗 ---------- */

const dialog = $('#book-dialog');
const tabWeb = $('#tab-web');
const tabAi = $('#tab-ai');
const panelWeb = $('#panel-web');
const panelAi = $('#panel-ai');

function openDialog() {
  if (!dialog) return;
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  document.documentElement.classList.add('has-dialog');
}

function closeDialog() {
  if (!dialog) return;
  if (typeof dialog.close === 'function') {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
  document.documentElement.classList.remove('has-dialog');
}

function setActiveTab(which) {
  if (!tabWeb || !tabAi || !panelWeb || !panelAi) return;
  const isWeb = which === 'web';
  tabWeb.setAttribute('aria-selected', String(isWeb));
  tabAi.setAttribute('aria-selected', String(!isWeb));
  tabWeb.tabIndex = isWeb ? 0 : -1;
  tabAi.tabIndex = isWeb ? -1 : 0;
  panelWeb.hidden = !isWeb;
  panelAi.hidden = isWeb;
}

if (dialog) {
  for (const button of $$('[data-open-booking]')) button.addEventListener('click', openDialog);
  $('#close-booking')?.addEventListener('click', closeDialog);
  // 点遮罩关闭；Esc 由浏览器原生处理，这里只负责解除滚动锁定。
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) closeDialog();
  });
  dialog.addEventListener('close', () => document.documentElement.classList.remove('has-dialog'));
}

// 手机端：卡片里的预约按钮滚出屏幕上方后，显示底部常驻按钮（≥640px 由 CSS 隐藏）。
const dock = $('#booking-dock');
const mainCta = $('#open-booking');
if (dock && mainCta && 'IntersectionObserver' in window) {
  const dockButton = $('button', dock);
  // 顶部 64px 视为「已滚出」：短名片滚到底时卡片按钮仍露出一截，也应显示底部按钮。
  new IntersectionObserver(([entry]) => {
    const show = !entry.isIntersecting && entry.boundingClientRect.top < 64;
    dock.classList.toggle('is-visible', show);
    dock.setAttribute('aria-hidden', String(!show));
    if (dockButton) dockButton.tabIndex = show ? 0 : -1;
  }, { rootMargin: '-64px 0px 0px 0px' }).observe(mainCta);
}

if (tabWeb && tabAi) {
  tabWeb.addEventListener('click', () => setActiveTab('web'));
  tabAi.addEventListener('click', () => setActiveTab('ai'));
  for (const tab of [tabWeb, tabAi]) {
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const next = tab === tabWeb ? tabAi : tabWeb;
      setActiveTab(next === tabWeb ? 'web' : 'ai');
      next.focus();
    });
  }
}

const aiPrompt = $('#ai-prompt');
if (aiPrompt && /^https?:\/\//.test(location.origin) && aiPrompt.dataset.handle) {
  aiPrompt.textContent = `帮我约一下 ${aiPrompt.dataset.name || ''}（约我 handle：${aiPrompt.dataset.handle}）。先读 ${location.origin}/llms.txt，照里面的步骤来；挑一个我有空的时间，提交前先跟我确认。`;
}
bindCopy($('#copy-ai-prompt'), () => aiPrompt?.textContent || '');
const copyCardLink = $('#copy-card-link');
bindCopy(copyCardLink, () => copyCardLink.dataset.url);

/* ---------- 网页预约表单 ---------- */

const form = $('#booking');
if (form) {
  const fields = form.elements;
  const windows = fields.namedItem('window');
  const starts = fields.namedItem('start');
  const duration = fields.namedItem('duration');
  const button = $('button[type="submit"]', form);
  const message = $('output', form);
  const summary = $('#booking-summary');
  const DURATIONS = [15, 30, 45, 60, 90, 120];
  const timeFmt = new Intl.DateTimeFormat('zh-CN', {
    timeZone: form.dataset.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const fullFmt = new Intl.DateTimeFormat('zh-CN', {
    timeZone: form.dataset.tz, month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });

  function say(text, pending = false) {
    message.classList.toggle('is-pending', pending);
    message.textContent = text;
  }

  function windowEnd() {
    const option = windows.selectedOptions[0];
    return option ? Date.parse(option.dataset.end) : NaN;
  }

  function updateSummary() {
    if (!summary) return;
    const start = Number(starts.value);
    const minutes = Number(duration.value);
    summary.textContent = Number.isFinite(start) && minutes > 0
      ? `你选的是 ${fullFmt.format(start)} 至 ${timeFmt.format(start + minutes * 60000)}`
      : '';
  }

  function updateDurations() {
    const start = Number(starts.value);
    const max = Math.floor((windowEnd() - start) / 60000);
    const previous = Number(duration.value) || 30;
    duration.replaceChildren();
    if (Number.isFinite(max) && max > 0) {
      const choices = DURATIONS.filter((minutes) => minutes <= max);
      if (!choices.length) choices.push(max);
      for (const minutes of choices) duration.add(new Option(`${minutes} 分钟`, String(minutes)));
      const keep = choices.includes(previous) ? previous : (choices.includes(30) ? 30 : choices[choices.length - 1]);
      duration.value = String(keep);
    }
    updateSummary();
  }

  function updateStarts() {
    const option = windows.selectedOptions[0];
    starts.replaceChildren();
    if (option) {
      const end = Date.parse(option.dataset.end);
      for (let time = Date.parse(option.value); time + 60000 <= end; time += 1800000) {
        starts.add(new Option(timeFmt.format(time), String(time)));
      }
    }
    updateDurations();
    button.disabled = starts.options.length === 0;
  }

  windows.addEventListener('change', updateStarts);
  starts.addEventListener('change', updateDurations);
  duration.addEventListener('change', updateSummary);
  updateStarts();

  for (const chip of $$('.slot-chip[data-slot-index]')) {
    chip.addEventListener('click', () => {
      const index = Number(chip.dataset.slotIndex);
      if (Number.isInteger(index) && index >= 0 && index < windows.options.length) {
        windows.selectedIndex = index;
        updateStarts();
      }
      setActiveTab('web');
      openDialog();
    });
  }

  form.addEventListener('input', () => {
    if (message.textContent && !message.classList.contains('is-pending')) say('');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = new FormData(form);
    for (const [key, label] of [['name', '你的名字'], ['reply', '联系方式'], ['title', '约见的理由']]) {
      if (!String(values.get(key) || '').trim()) {
        say(`请填写${label}。`);
        fields.namedItem(key)?.focus();
        return;
      }
    }
    const hasTurnstile = Boolean($('.cf-turnstile', form));
    const turnstileToken = hasTurnstile
      ? ($('[name="cf-turnstile-response"]', form)?.value?.trim() || '')
      : '';
    if (hasTurnstile && !turnstileToken) {
      say('请先完成上面的验证。');
      return;
    }
    const minutes = Number(values.get('duration'));
    const start = Number(values.get('start'));
    button.disabled = true;
    say('正在发送…', true);
    try {
      const handle = encodeURIComponent(form.dataset.handle);
      const response = await fetch(`/api/v1/u/${handle}/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: { name: values.get('name'), reply: `${values.get('channel')}: ${values.get('reply')}`, agent: '网页' },
          meeting: { title: values.get('title'), mode: values.get('mode'), duration_min: minutes },
          slot: { start: new Date(start).toISOString(), end: new Date(start + minutes * 60000).toISOString() },
          note: values.get('note'),
          ...(hasTurnstile ? { turnstile_token: turnstileToken } : {}),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok) {
        say('发出去了，正在打开结果页…', true);
        location.assign(`/u/${handle}/status/${encodeURIComponent(result.id)}#t=${encodeURIComponent(result.status_token)}`);
        return;
      }
      if (response.status === 409) {
        const alternatives = (result.alternatives ?? []).map(({ start: s, end: e }) => `· ${fullFmt.format(new Date(s))} – ${timeFmt.format(new Date(e))}`);
        say(['这段时间已经约不了了，换一个吧。', ...(alternatives.length ? ['还有这些时间可以选', ...alternatives] : [])].join('\n'));
      } else if (result.error === 'turnstile_required' || result.error === 'turnstile_failed') {
        say('验证没通过，请重新验证再发送。');
      } else if (response.status === 429) {
        say('你刚发了好几次，等会儿再试吧。');
      } else if (response.status === 400) {
        say('请填上名字、联系方式和约见理由。留言最多 200 字，别放网址。');
      } else {
        say('这次没发出去，等会儿再试吧。');
      }
      window.turnstile?.reset?.();
    } catch {
      say('网络没连上，等会儿再试吧。');
      window.turnstile?.reset?.();
    }
    button.disabled = false;
  });
}

/* ---------- 预约状态页 ---------- */

const statusPanel = $('#booking-status');
if (statusPanel) {
  const credential = new URLSearchParams(location.hash.slice(1)).get('t');
  const labels = {
    pending: '等对方回复',
    confirmed: '约好了',
    declined: '对方说这次不行',
    counter: '对方想换个时间',
    expired: '这个请求过期了',
  };
  const dateFmt = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  });
  const contactLabels = {
    wechat: '微信', phone: '手机', mobile: '手机', email: '邮箱', telegram: 'Telegram', qq: 'QQ',
  };
  const deviceTimeHint = '按你这台设备的时区显示';
  const formatRange = ({ start, end }) => {
    const from = new Date(start);
    const to = new Date(end);
    const zone = (date) => dateFmt.formatToParts(date).find((part) => part.type === 'timeZoneName').value;
    // 夏令时切换时保留两端各自的时区。
    return zone(from) === zone(to)
      ? dateFmt.formatRange(from, to)
      : `${dateFmt.format(from)} – ${dateFmt.format(to)}`;
  };
  let timer = null;
  let lastStatus = '';

  bindCopy($('#copy-status-link'), () => location.href, '已复制');

  function renderStatus(badgeText, stateClass, details = [], hint = '') {
    const nodes = [];
    const badge = document.createElement('span');
    badge.className = `status-badge ${stateClass}`;
    badge.textContent = badgeText;
    nodes.push(badge);

    if (details.length) {
      const box = document.createElement('dl');
      box.className = 'status-details';
      for (const [term, value, note] of details) {
        const row = document.createElement('div');
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = term;
        dd.textContent = value;
        if (note) {
          const caption = document.createElement('small');
          caption.className = 'status-time-note';
          caption.textContent = note;
          dd.append(caption);
        }
        row.append(dt, dd);
        box.append(row);
      }
      nodes.push(box);
    }

    if (hint) {
      const note = document.createElement('p');
      note.className = 'status-hint';
      note.textContent = hint;
      nodes.push(note);
    }

    statusPanel.replaceChildren(...nodes);
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(refresh, 30000);
  }

  async function refresh() {
    try {
      if (!credential) {
        renderStatus('这个链接不完整', 'is-error', [['说明', '请打开你发出请求后拿到的完整链接。']]);
        return;
      }
      const response = await fetch(`/api/v1/requests/${encodeURIComponent(statusPanel.dataset.id)}?t=${encodeURIComponent(credential)}`);
      if (response.status === 404) {
        renderStatus('找不到这条预约', 'is-error', [['说明', '链接可能已经过期，或者记录已经删了。']]);
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const result = await response.json();
      lastStatus = result.status;
      const state = labels[result.status] ? result.status : 'error';
      const details = [];
      if (result.slot) details.push(['时间', formatRange(result.slot), deviceTimeHint]);
      if (result.place) details.push(['地点', result.place]);
      for (const [channel, value] of Object.entries(result.contact ?? {})) {
        const label = Object.hasOwn(contactLabels, channel) ? contactLabels[channel] : channel;
        details.push([label, typeof value === 'string' ? value : JSON.stringify(value)]);
      }
      for (const slot of result.counter_slots ?? []) details.push(['建议时间', formatRange(slot), deviceTimeHint]);
      const hints = {
        pending: '对方的 AI 会过一会儿来看看。对方答应后，这里会显示时间和对方愿意分享的联系方式。',
        counter: '可以回到对方的名片，挑个新时间再约。',
        confirmed: '对方回复三天后，这条记录会删掉。需要的话，先把联系方式存下来。',
      };
      renderStatus(labels[result.status] || '暂时看不到结果', `is-${state}`, details, hints[result.status] || '');
      if (result.status === 'pending') schedule();
    } catch {
      renderStatus('暂时查不到', 'is-error', [['说明', '网络没连上，等一会儿会自动再查。']]);
      schedule();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (lastStatus === 'pending' || lastStatus === '')) refresh();
  });
  refresh();
}
