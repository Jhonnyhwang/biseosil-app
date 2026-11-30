'use strict';

/*
 * 비서실 대화방
 * - 주인은 아래 칸에 말하듯 쓰기만 합니다. 내용을 보고 주제별 "공간"으로 나눠 보냅니다.
 * - 공간 하나 = 제목이 "[공간] …"인 이슈 하나, 메시지 = 댓글.
 * - 클로드가 공간의 말을 읽고 지시서(일감) 이슈를 만들어 뮤즈·피클에게 나눕니다.
 * - 데이터는 GitHub 저장소(이슈)에만 있고, 이 파일은 화면만 그립니다.
 * - 메시지 본문은 GitHub가 정리(sanitize)해서 주는 body_html 로 표시합니다.
 */

const API = 'https://api.github.com';
const STORE_KEY = 'biseosil.auth';
const AGENTS = ['클로드', '뮤즈', '피클'];
const STATUSES = ['대기', '진행중', '승인필요', '완료'];
const POLL_MS = 30000;

// 주제별 공간. words 에 걸리는 말이 가장 많은 공간으로 보냅니다.
const CATEGORIES = [
  { key: '여행', emoji: '✈️', name: '여행·교통', words: ['여행', '항공', '비행기', '호텔', '숙소', '펜션', '리조트', '에어비앤비', '휴가', '관광', '투어', 'ktx', 'srt', '기차', '렌트', '공항', '해외', '출장', '제주', '부산'] },
  { key: '일정', emoji: '📅', name: '예약·일정', words: ['예약', '일정', '약속', '미팅', '회의', '병원', '치과', '미용실', '식당', '맛집', '캘린더', '스케줄', '내일', '모레', '다음 주', '시에', '오전', '오후'] },
  { key: '쇼핑', emoji: '🛍️', name: '쇼핑', words: ['사줘', '사 줘', '구매', '주문', '쇼핑', '쿠팡', '무신사', '배송', '반품', '교환', '최저가', '할인', '쿠폰', '장바구니', '선물'] },
  { key: '돈', emoji: '🧾', name: '돈·서류', words: ['세금', '연말정산', '정부24', '서류', '발급', '보험', '은행', '청구', '영수증', '가계부', '예산', '환불', '납부', '요금', '등본', '증명서'] },
  { key: '연락', emoji: '✉️', name: '연락·메일', words: ['메일', '이메일', '답장', '문자', '연락', '전화', '보내', '초대', '안내문'] },
  { key: '기타', emoji: '💬', name: '이것저것', words: [] },
];
const SPACE_PREFIX = '[공간]';

const $ = (sel) => document.querySelector(sel);
const state = {
  repo: '', token: '', viewer: null,
  tab: 'spaces', filter: '',
  query: '', statusFilter: '',
  open: [], closed: [], closedLoaded: false,
  current: null, currentStamp: '',
  route: null, // 직접 고른 보낼 곳 (없으면 자동)
  timer: null, busy: false,
  lastUpdated: 0, tokenExpiry: null, replyTo: null,
  agentActivity: null, agentActivityAt: 0,
};

/* ---------- 저장 ---------- */
function safeStore(name) { try { return window[name]; } catch (_) { return null; } }
function loadAuth() {
  for (const store of [safeStore('sessionStorage'), safeStore('localStorage')]) {
    try {
      const raw = store && store.getItem(STORE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) { /* 무시 */ }
  }
  return null;
}
function saveAuth(auth, remember) {
  clearAuth();
  const store = safeStore(remember ? 'localStorage' : 'sessionStorage');
  try { store && store.setItem(STORE_KEY, JSON.stringify(auth)); } catch (_) { /* 저장 못 해도 이번 창에서는 동작 */ }
}
function clearAuth() {
  for (const name of ['sessionStorage', 'localStorage']) {
    try { const s = safeStore(name); s && s.removeItem(STORE_KEY); } catch (_) { /* 무시 */ }
  }
}

/* ---------- GitHub API ---------- */
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
async function gh(path, { method = 'GET', body, html = false } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Accept: html ? 'application/vnd.github.full+json' : 'application/vnd.github+json',
      Authorization: 'Bearer ' + state.token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).message || msg; } catch (_) { /* 무시 */ }
    throw new ApiError(res.status, msg);
  }
  const exp = res.headers.get('github-authentication-token-expiration');
  if (exp) {
    const d = new Date(exp);
    if (!Number.isNaN(d.getTime())) {
      state.tokenExpiry = d;
      try { localStorage.setItem('biseosil.tokenExp', d.toISOString()); } catch (_) { /* 무시 */ }
      updateExpiryBanner();
    }
  }
  return res.status === 204 ? null : res.json();
}
const repoPath = (rest = '') => `/repos/${state.repo}${rest}`;
const onlyIssues = (items) => items.filter((i) => !i.pull_request);

async function fetchAllComments(number) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await gh(repoPath(`/issues/${number}/comments?per_page=100&page=${page}`), { html: true });
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

/* ---------- 보낸 사람 판별 ---------- */
// 모두 같은 계정으로 글을 올리는 경우가 많아서, 첫 줄의 이름표로 구분합니다.
//   [뮤즈] …   **피클** …   클로드: …
const NAME_TAG = /^\s*(?:\[(클로드|뮤즈|피클|주인)\]|\*\*(클로드|뮤즈|피클|주인)\*\*|(클로드|뮤즈|피클|주인)\s*[:：])/;
function whoOf(item) {
  const body = item.body || '';
  const m = body.match(NAME_TAG);
  if (m) return m[1] || m[2] || m[3];
  if (/Generated (?:by|with) \[Claude Code\]/.test(body)) return '클로드';
  if (state.viewer && item.user && item.user.login === state.viewer.login) return '주인';
  return item.user ? item.user.login : '알 수 없음';
}

/* ---------- 공간 ---------- */
const isSpace = (issue) => issue.title.startsWith(SPACE_PREFIX);
const spaceTitle = (emoji, name) => `${SPACE_PREFIX} ${emoji} ${name}`;
function spaceInfo(issue) {
  const rest = issue.title.slice(SPACE_PREFIX.length).trim();
  const m = rest.match(/^(\p{Extended_Pictographic}️?)\s*(.*)$/u);
  return m ? { emoji: m[1], name: m[2] || rest } : { emoji: '📌', name: rest };
}
function detectCategory(text) {
  const t = text.toLowerCase();
  let best = CATEGORIES[CATEGORIES.length - 1], score = 0;
  for (const c of CATEGORIES) {
    const s = c.words.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
    if (s > score) { best = c; score = s; }
  }
  return best;
}
const openSpaces = () => state.open.filter(isSpace);
const spaceForCategory = (c) => openSpaces().find((i) => spaceInfo(i).name === c.name);
function autoTarget(text) {
  const c = detectCategory(text);
  const issue = spaceForCategory(c);
  return issue ? { type: 'space', issue, auto: true } : { type: 'cat', cat: c, auto: true };
}
function targetLabel(t) {
  if (t.type === 'space') { const s = spaceInfo(t.issue); return `${s.emoji} ${s.name}`; }
  if (t.type === 'cat') return `${t.cat.emoji} ${t.cat.name}`;
  return '＋ 새 공간';
}
function sameTarget(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'space') return a.issue.number === b.issue.number;
  if (a.type === 'cat') return a.cat.key === b.cat.key;
  return true;
}
function routeOptions(text) {
  const auto = autoTarget(text);
  const opts = [auto];
  for (const issue of openSpaces()) {
    const o = { type: 'space', issue };
    if (!sameTarget(o, auto)) opts.push(o);
  }
  for (const cat of CATEGORIES) {
    if (spaceForCategory(cat)) continue;
    const o = { type: 'cat', cat };
    if (!sameTarget(o, auto)) opts.push(o);
  }
  opts.push({ type: 'custom' });
  return opts;
}
async function createSpace(emoji, name) {
  return gh(repoPath('/issues'), {
    method: 'POST',
    body: {
      title: spaceTitle(emoji, name),
      body: `${emoji} **${name}** 공간입니다. 주인이 이 주제로 시키는 일을 여기 모읍니다.\n\n` +
        '- 주인은 말하듯 짧게 남깁니다.\n- 클로드는 새 메시지를 읽고 `[클로드]` 이름표로 답하고, 필요하면 지시서를 만들어 뮤즈·피클에게 나눕니다.\n',
      labels: ['클로드'],
    },
  });
}
async function sendToTarget(target, text) {
  let issue = target.type === 'space' ? target.issue : null;
  if (target.type === 'cat') issue = await createSpace(target.cat.emoji, target.cat.name);
  if (target.type === 'custom') {
    const name = (prompt('새 공간 이름을 정해 주세요 (예: 이사 준비)') || '').trim();
    if (!name) return null;
    issue = await createSpace('📌', name.slice(0, 30));
  }
  await gh(repoPath(`/issues/${issue.number}/comments`), { method: 'POST', body: { body: text } });
  return issue;
}

/* ---------- 표시 도우미 ---------- */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}
const labelNames = (issue) => (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
function labelChip(name) {
  const cls = ['label'];
  if (AGENTS.includes(name)) cls.push('who-' + name);
  if (STATUSES.includes(name)) cls.push('st-' + name);
  return el('span', { class: cls.join(' ') }, name);
}
function splitTitle(title) {
  if (title.startsWith(SPACE_PREFIX)) { const s = spaceInfo({ title }); return { kind: '공간', text: s.name, emoji: s.emoji }; }
  const m = title.match(/^\s*\[(요청|지시)\]\s*(.*)$/);
  return m ? { kind: m[1], text: m[2] || title } : { kind: '', text: title };
}
function assigneeOf(issue) {
  const names = labelNames(issue);
  return AGENTS.find((a) => names.includes(a) && a !== '클로드') || (names.includes('클로드') ? '클로드' : null);
}
function avatar(who, small) {
  const known = AGENTS.includes(who);
  if (known && CHAR_IMG[who]) {
    const s = el('span', { class: `avatar${small ? ' sm' : ''} av-${who}`, 'aria-hidden': 'true' });
    const img = el('img', { src: CHAR_IMG[who], alt: '' });
    img.style.objectPosition = CHAR_POS[who] || '50% 50%';
    s.append(img);
    return s;
  }
  const text = known ? who[0] : (who || '?').slice(0, 1).toUpperCase();
  return el('span', { class: `avatar${small ? ' sm' : ''}${known ? ' av-' + who : ''}`, 'aria-hidden': 'true' }, text);
}
function timeText(iso) {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return '방금';
  if (diff < 3600) return Math.floor(diff / 60) + '분 전';
  if (diff < 86400) return Math.floor(diff / 3600) + '시간 전';
  if (diff < 86400 * 7) return Math.floor(diff / 86400) + '일 전';
  return d.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
}
function fullTime(iso) {
  return new Date(iso).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* ---------- 요청서 구조·토큰 만료·연결 상태 ---------- */
function plainText(body, len) {
  let t = (body || '').replace(/^\s*(?:\[(클로드|뮤즈|피클|주인)\]|\*\*(클로드|뮤즈|피클|주인)\*\*|(클로드|뮤즈|피클|주인)\s*[:：])\s*/, '');
  t = t.replace(/[#>*`_]/g, '').replace(/\s+/g, ' ').trim();
  return t.length > len ? t.slice(0, len) + '…' : t;
}
function parseRequestMeta(body) {
  const m = { due: null, priority: null };
  if (!body) return m;
  const d = body.match(/기한[:：]\s*(\d{4}-\d{2}-\d{2})/);
  if (d) m.due = d[1];
  const p = body.match(/우선순위[:：]\s*(높음|보통|낮음)/);
  if (p) m.priority = p[1];
  return m;
}
function dueSoon(due) {
  if (!due) return false;
  const ms = new Date(due + 'T23:59:59').getTime() - Date.now();
  return ms >= 0 && ms <= 3 * 86400 * 1000;
}
function updateExpiryBanner() {
  const banner = $('#expiry-banner');
  const exp = state.tokenExpiry;
  if (!exp || Number.isNaN(exp.getTime())) { banner.hidden = true; return; }
  const left = exp.getTime() - Date.now();
  if (left > 7 * 86400 * 1000) { banner.hidden = true; return; }
  banner.textContent = left < 0
    ? '토큰이 만료되었습니다. 새 토큰으로 다시 로그인하세요.'
    : `토큰이 ${exp.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })}에 만료돼요. 만료 전에 새 토큰으로 바꿔 주세요.`;
  banner.hidden = false;
}
function showLoginTokenWarn() {
  const el2 = $('#login-token-warn');
  let exp = null;
  try { const raw = localStorage.getItem('biseosil.tokenExp'); if (raw) exp = new Date(raw); } catch (_) { /* 무시 */ }
  if (exp && !Number.isNaN(exp.getTime()) && exp.getTime() - Date.now() < 7 * 86400 * 1000) {
    el2.textContent = exp.getTime() < Date.now()
      ? '저장된 토큰이 만료되었습니다. 새 토큰을 만들어 입력하세요.'
      : `토큰이 ${exp.toLocaleDateString('ko-KR')}에 만료돼요. 미리 새 토큰을 준비하세요.`;
    el2.hidden = false;
  } else el2.hidden = true;
}
function renderSyncLine() {
  const el2 = $('#sync-line');
  if (!state.lastUpdated) { el2.textContent = ''; return; }
  const diff = (Date.now() - state.lastUpdated) / 1000;
  const rel = diff < 60 ? '방금 전' : diff < 3600 ? Math.floor(diff / 60) + '분 전' : Math.floor(diff / 3600) + '시간 전';
  el2.textContent = rel + ' 업데이트됨';
}
function applyListFilter(items) {
  let out = items;
  if (state.query) {
    const q = state.query.toLowerCase();
    out = out.filter((i) => ((i.title || '') + '\n' + (i.body || '')).toLowerCase().includes(q));
  }
  if (state.statusFilter) {
    const f = state.statusFilter;
    out = out.filter((i) => labelNames(i).includes(f) || (f === '완료' && i.state === 'closed'));
  }
  return out;
}
async function updatePresence() {
  const now = Date.now();
  if (state.agentActivityAt && now - state.agentActivityAt < 5 * 60 * 1000) return;
  state.agentActivityAt = now;
  const last = { 클로드: null, 뮤즈: null, 피클: null };
  const cands = state.open.filter((i) => i.comments > 0)
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 8);
  await Promise.all(cands.map(async (i) => {
    try {
      const pages = Math.max(1, Math.ceil(i.comments / 100));
      const batch = await gh(repoPath(`/issues/${i.number}/comments?per_page=100&page=${pages}`));
      for (const c of batch) {
        const w = whoOf(c);
        if (AGENTS.includes(w)) {
          const t = new Date(c.created_at).getTime();
          if (!last[w] || t > last[w]) last[w] = t;
        }
      }
    } catch (_) { /* 무시 */ }
  }));
  state.agentActivity = last;
  renderPresence();
}
function renderPresence() {
  const ul = $('#presence-list');
  if (!ul) return;
  ul.replaceChildren(...AGENTS.map((name) => el('li', {},
    avatar(name, true),
    el('span', { class: 'p-name' }, name),
    el('span', { class: 'p-time' },
      state.agentActivity && state.agentActivity[name]
        ? timeText(new Date(state.agentActivity[name]).toISOString()) + ' 활동'
        : '활동 기록 없음'))));
}
function setReply(item, who) {
  state.replyTo = { who, text: plainText(item.body, 100) };
  $('#quote-text').textContent = `💬 ${who}에게 답장: “${state.replyTo.text}”`;
  $('#quote-bar').hidden = false;
  $('#msg').focus();
}
function clearReply() {
  state.replyTo = null;
  $('#quote-bar').hidden = true;
}
function renderFileList() {
  const box = $('#r-files-list');
  const files = [...$('#r-files').files];
  box.replaceChildren(...files.map((f) => {
    const row = el('span', { class: 'file-row' }, `${f.name} (${Math.round(f.size / 1024)}KB)`);
    if (f.type.startsWith('image/')) {
      const img = el('img', { alt: '' });
      img.src = URL.createObjectURL(f);
      row.prepend(img);
    }
    return row;
  }));
}
async function createRequest() {
  const title = $('#r-title').value.trim();
  if (!title) return;
  const purpose = $('#r-purpose').value.trim();
  const due = $('#r-due').value;
  const budget = $('#r-budget').value.trim();
  const priority = $('#r-priority').value;
  const content = $('#r-body').value.trim();
  const link = $('#r-link').value.trim();
  const files = [...$('#r-files').files];
  const attach = [];
  if (link) attach.push(`- [첨부 링크](${link})`);
  for (const f of files) attach.push(`- ${f.name} (${Math.round(f.size / 1024)}KB) — 파일은 저장소에 직접 올라가지 않습니다. 링크를 함께 적어 주세요.`);
  const body = `## 목적\n${purpose || '(없음)'}\n\n## 기한\n${due || '없음'}\n\n## 예산\n${budget || '없음'}\n\n## 우선순위\n${priority}\n\n## 내용\n${content || '(없음)'}\n\n## 첨부\n${attach.length ? attach.join('\n') : '(없음)'}\n`;
  const issue = await gh(repoPath('/issues'), { method: 'POST', body: { title: `[요청] ${title}`, body, labels: ['대기'] } });
  toast('요청을 올렸어요');
  await loadRooms();
  location.hash = '#/' + issue.number;
}
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}
function explain(err) {
  if (err instanceof ApiError) {
    if (err.status === 401) return '토큰이 맞지 않거나 만료되었습니다.';
    if (err.status === 403) return '권한이 없습니다. 토큰에 Issues 쓰기 권한이 있는지 확인하세요. (' + err.message + ')';
    if (err.status === 404) return '저장소를 찾을 수 없습니다. 이름과 토큰의 저장소 접근 권한을 확인하세요.';
    if (err.status === 422) return '요청 내용이 올바르지 않습니다. (' + err.message + ')';
    return 'GitHub 오류 ' + err.status + ': ' + err.message;
  }
  return '연결할 수 없습니다. 인터넷 연결을 확인하세요.';
}
function handleError(err) {
  if (err instanceof ApiError && err.status === 401) { logout('토큰이 맞지 않거나 만료되었습니다. 다시 입력하세요.'); return; }
  toast(explain(err));
}
function withBusy(button, fn) {
  return async (...args) => {
    if (button) button.disabled = true;
    try { await fn(...args); } catch (err) { handleError(err); } finally { if (button) button.disabled = false; }
  };
}
function autoGrow(t, max) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, max) + 'px'; }

/* ---------- 비서들 무대 ---------- */
function teamStatus(openIssues) {
  return AGENTS.map((name) => {
    const mine = openIssues.filter((i) => labelNames(i).includes(name));
    const pick = (st) => mine.filter((i) => labelNames(i).includes(st));
    const working = pick('진행중'), waiting = pick('승인필요'), queued = pick('대기');
    let mood = 'idle', line = '쉬는 중', task = null;
    if (working.length) { mood = 'busy'; line = `일하는 중 · ${working.length}건`; task = working[0]; }
    else if (waiting.length) { mood = 'wait'; line = `승인 기다림 · ${waiting.length}건`; task = waiting[0]; }
    else if (queued.length) { mood = 'ready'; line = `할 일 ${queued.length}건 대기`; task = queued[0]; }
    return { name, mood, line, task };
  });
}
function renderTeam() {
  $('#team').replaceChildren(...teamStatus(state.open).map((t) => {
    const fig = el('div', { class: 'figure' });
    const img = el('img', { src: CHAR_IMG[t.name], alt: t.name });
    img.style.objectPosition = CHAR_POS[t.name] || '50% 50%';
    fig.append(img);
    if (t.mood === 'busy') fig.insertAdjacentHTML('beforeend', LAPTOP);
    const bubbleText = t.task ? splitTitle(t.task.title).text : null;
    return el('button', {
      type: 'button', class: `char ch-${t.name} ${t.mood}`,
      'aria-label': `${t.name}: ${t.line}${bubbleText ? ', ' + bubbleText : ''}`,
      onclick: () => {
        if (t.task) { location.hash = '#/' + t.task.number; return; }
        state.tab = 'tasks'; state.filter = t.name; syncToggles(); renderRooms();
      },
    },
    bubbleText ? el('span', { class: 'think' }, bubbleText) : el('span', { class: 'zz', 'aria-hidden': 'true' }, 'z', el('b', {}, 'z'), el('i', {}, 'z')),
    t.mood === 'wait' ? el('span', { class: 'mark', 'aria-hidden': 'true' }, '!') : null,
    fig,
    el('strong', {}, t.name),
    el('small', {}, t.line));
  }));
}

/* ---------- 로그인 ---------- */
async function login(repo, token, remember) {
  state.repo = repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
  state.token = token.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(state.repo)) throw new Error('저장소는 owner/repo 형식으로 적어 주세요.');
  state.viewer = await gh('/user');
  await gh(repoPath());
  saveAuth({ repo: state.repo, token: state.token }, remember);
  showApp();
}
function logout(message, keepAuth = false) {
  if (!keepAuth) clearAuth();
  clearInterval(state.timer);
  Object.assign(state, { token: '', viewer: null, open: [], closed: [], closedLoaded: false, current: null, currentStamp: '' });
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#f-token').value = '';
  const e = $('#login-error');
  e.textContent = message || '';
  e.hidden = !message;
  showLoginTokenWarn();
  history.replaceState(null, '', location.pathname + location.search);
}
function showApp() {
  $('#today').textContent = new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
  $('#login').hidden = true;
  $('#app').hidden = false;
  loadRooms().then(routeFromHash);
  renderPresence();
  renderSyncLine();
  updateExpiryBanner();
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, POLL_MS);
}

/* ---------- 목록 ---------- */
async function loadRooms() {
  const list = $('#room-list');
  if (!state.open.length) list.replaceChildren(el('li', { class: 'placeholder' }, '불러오는 중…'));
  try {
    state.open = onlyIssues(await gh(repoPath('/issues?state=open&sort=updated&direction=desc&per_page=100')));
    if (state.tab === 'closed') {
      state.closed = onlyIssues(await gh(repoPath('/issues?state=closed&sort=updated&direction=desc&per_page=50')));
      state.closedLoaded = true;
    }
    state.lastUpdated = Date.now();
    renderSyncLine();
    renderTeam();
    renderRooms();
    updateRoute();
    updatePresence();
  } catch (err) {
    list.replaceChildren(el('li', { class: 'placeholder' }, explain(err)));
    if (err instanceof ApiError && err.status === 401) handleError(err);
  }
}
function emptyState(art, title, text, action) {
  return el('li', { class: 'empty-state' },
    el('div', { class: 'empty-art', 'aria-hidden': 'true' }, art),
    el('strong', {}, title), el('p', {}, text), action || null);
}
function roomCard(i) {
  const t = splitTitle(i.title);
  const status = labelNames(i).filter((n) => STATUSES.includes(n));
  const meta = parseRequestMeta(i.body);
  const badges = [];
  if (meta.priority && meta.priority !== '보통') badges.push(el('span', { class: 'badge pri-high' }, meta.priority));
  if (meta.due) badges.push(el('span', { class: 'badge' }, '기한 ' + meta.due.slice(5)));
  if (meta.due && dueSoon(meta.due) && i.state !== 'closed') badges.push(el('span', { class: 'badge due-soon' }, '마감 임박'));
  const metaKids = [
    t.kind === '공간' ? `💬 ${i.comments}` : `${t.kind ? t.kind + ' ' : ''}#${i.number}${i.comments ? ` · 💬 ${i.comments}` : ''}`,
    el('span', { class: 'labels' }, status.map(labelChip)),
    ...badges,
  ];
  const face = t.kind === '공간'
    ? el('span', { class: 'avatar av-space', 'aria-hidden': 'true' }, t.emoji)
    : avatar(assigneeOf(i) || '?');
  return el('li', {},
    el('button', {
      type: 'button',
      class: 'room-card' + (state.current && state.current.number === i.number ? ' active' : ''),
      onclick: () => { location.hash = '#/' + i.number; },
    },
    face,
    el('span', { class: 'r-body' },
      el('span', { class: 'r-top' },
        el('span', { class: 'r-title' }, t.text),
        el('time', { class: 'r-time', datetime: i.updated_at, title: fullTime(i.updated_at) }, timeText(i.updated_at))),
      el('span', { class: 'r-meta' }, ...metaKids))));
}
function renderRooms() {
  const list = $('#room-list');
  $('#filters').hidden = state.tab !== 'tasks';
  const searching = Boolean(state.query || state.statusFilter);
  let items;
  if (state.tab === 'spaces') {
    items = applyListFilter(openSpaces());
    if (!items.length) {
      list.replaceChildren(emptyState('💬', searching ? '검색 결과가 없어요' : '아직 대화가 없어요',
        searching ? '검색어나 필터를 바꿔 보세요.' : '아래 칸에 말하듯 쓰면 여행·일정·쇼핑처럼 주제별 공간으로 나눠서 보내 줘요.',
        searching ? null : el('button', { type: 'button', class: 'primary', onclick: () => $('#q-text').focus() }, '바로 써 보기')));
      return;
    }
  } else if (state.tab === 'tasks') {
    items = applyListFilter(state.open.filter((i) => !isSpace(i) && (!state.filter || labelNames(i).includes(state.filter))));
    if (!items.length) {
      list.replaceChildren(emptyState('☕', searching ? '검색 결과가 없어요' : (state.filter ? `${state.filter} 일감이 없어요` : '지금은 일감이 없어요'),
        searching ? '검색어나 필터를 바꿔 보세요.' : '클로드가 대화를 읽고 지시서를 만들면 여기에 보여요.'));
      return;
    }
  } else {
    if (!state.closedLoaded) { list.replaceChildren(el('li', { class: 'placeholder' }, '불러오는 중…')); return; }
    items = applyListFilter(state.closed);
    if (!items.length) { list.replaceChildren(emptyState('🗂️', searching ? '검색 결과가 없어요' : '끝난 일이 아직 없어요', searching ? '검색어나 필터를 바꿔 보세요.' : '일이 끝나면 여기에 모여요.')); return; }
  }
  list.replaceChildren(...items.map(roomCard));
}

/* ---------- 보낼 곳 고르기 (빠른 입력) ---------- */
function currentTarget(text) {
  if (state.route) {
    // 직접 고른 공간이 그사이 닫혔으면 자동으로 돌아감
    if (state.route.type !== 'space' || state.open.some((i) => i.number === state.route.issue.number)) return state.route;
    state.route = null;
  }
  return autoTarget(text);
}
function updateRoute() {
  const text = $('#q-text').value.trim();
  const box = $('#route');
  if (!text) { box.hidden = true; state.route = null; return; }
  box.hidden = false;
  const chosen = currentTarget(text);
  $('#route-chips').replaceChildren(...routeOptions(text).map((o) => el('button', {
    type: 'button',
    class: 'route-chip' + (sameTarget(o, chosen) ? ' on' : '') + (o.type !== 'space' ? ' new' : ''),
    onclick: () => { state.route = o.auto ? null : o; updateRoute(); },
  }, targetLabel(o), o.auto ? el('em', {}, '자동') : null, o.type === 'cat' ? el('em', {}, '새로') : null)));
}

/* ---------- 대화방 ---------- */
async function openRoom(number) {
  const stale = !state.current || state.current.number !== number;
  if (stale) {
    $('#messages').replaceChildren(el('p', { class: 'event' }, '불러오는 중…'));
    $('#room-empty').hidden = true;
    $('#room-inner').hidden = false;
    $('#app').classList.add('in-room');
  }
  try {
    const [issue, comments] = await Promise.all([
      gh(repoPath('/issues/' + number), { html: true }),
      fetchAllComments(number),
    ]);
    const stamp = issue.updated_at + ':' + comments.length;
    const sameRoom = state.current && state.current.number === number;
    if (sameRoom && stamp === state.currentStamp) return;
    state.current = issue;
    state.currentStamp = stamp;
    renderRoom(issue, comments, !sameRoom);
    renderRooms();
  } catch (err) {
    $('#messages').replaceChildren(el('p', { class: 'event' }, explain(err)));
    handleError(err);
  }
}
function closeRoom() {
  state.current = null;
  state.currentStamp = '';
  $('#room-inner').hidden = true;
  $('#room-empty').hidden = false;
  $('#app').classList.remove('in-room');
  renderRooms();
}
function messageNode(item, first) {
  const who = whoOf(item);
  const mine = who === '주인';
  const whoClass = AGENTS.includes(who) || mine ? 'who-' + who : 'who-other';
  const bubble = el('div', { class: 'bubble' });
  // body_html 은 GitHub가 위험한 태그와 스크립트를 걸러서 줍니다.
  if (item.body_html) bubble.innerHTML = item.body_html;
  else bubble.textContent = item.body || '(내용 없음)';
  for (const a of bubble.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  // 첫머리 이름표([클로드] 등)는 이름 줄에 이미 나오니 말풍선에서는 뺌
  const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue.trim()) continue;
    n.nodeValue = n.nodeValue.replace(/^\s*\[(클로드|뮤즈|피클|주인)\]\s*/, '');
    break;
  }
  return el('article', { class: ['msg', whoClass, mine ? 'mine' : '', first ? 'first' : ''].join(' ').trim() },
    mine ? null : avatar(who, true),
    el('div', { class: 'who' }, mine ? null : who, el('time', { datetime: item.created_at, title: fullTime(item.created_at) }, fullTime(item.created_at)),
      el('button', { type: 'button', class: 'reply-btn', onclick: () => setReply(item, who) }, '답장')),
    bubble);
}
function renderRoom(issue, comments, jumpToEnd) {
  const t = splitTitle(issue.title);
  const space = t.kind === '공간';
  $('#room-title').textContent = space ? `${t.emoji} ${t.text}` : t.text;
  $('#room-sub').textContent = space ? '공간' : `${t.kind ? t.kind + ' ' : ''}#${issue.number}${issue.state === 'closed' ? ' · 끝남' : ''}`;
  const names = labelNames(issue);
  $('#room-labels').replaceChildren(...names.filter((n) => !STATUSES.includes(n)).map(labelChip));
  $('#room-link').href = issue.html_url;

  const status = $('#room-status');
  const current = STATUSES.find((s) => names.includes(s)) || '';
  let none = status.querySelector('option[value=""]');
  if (!current && !none) { none = el('option', { value: '' }, '상태 없음'); status.prepend(none); }
  if (current && none) none.remove();
  status.value = current;
  status.disabled = issue.state === 'closed';

  $('#approve-bar').hidden = !(names.includes('승인필요') && issue.state === 'open');
  $('#composer').hidden = issue.state === 'closed' && issue.locked;
  $('#msg').placeholder = space ? `${t.text}에 이어서 말하기` : '메시지 보내기';

  const box = $('#messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const nodes = [];
  if (issue.state === 'closed') {
    const lastAgent = [...comments].reverse().find((c) => AGENTS.includes(whoOf(c)));
    nodes.push(el('div', { class: 'result-card' },
      el('strong', {}, '✅ 결과 요약'),
      el('p', {}, plainText(issue.body, 200) || '(내용 없음)'),
      lastAgent ? el('p', { class: 'result-last' }, `${whoOf(lastAgent)}의 마지막 답변: ${plainText(lastAgent.body, 160)}`) : null));
  }
  // 공간의 첫 글은 안내문이라 작게 보여 줌
  if (space) nodes.push(el('p', { class: 'event' }, `${t.emoji} ${t.text} 공간 · 이 주제는 여기서 이어서 말해요`));
  else nodes.push(messageNode(issue, true));
  nodes.push(...comments.map((c) => messageNode(c, false)));
  if (issue.state === 'closed') nodes.push(el('p', { class: 'event' }, '이 일은 끝났습니다' + (issue.closed_at ? ` · ${fullTime(issue.closed_at)}` : '')));
  if (space && !comments.length) nodes.push(el('p', { class: 'event' }, '아래 칸에 첫 메시지를 남겨 보세요'));
  box.replaceChildren(...nodes);
  if (jumpToEnd || nearBottom) box.scrollTop = box.scrollHeight;
}
async function sendMessage(text) {
  if (!state.current) return;
  const number = state.current.number;
  let body = text;
  if (state.replyTo) {
    body = `> ${state.replyTo.who}: ${state.replyTo.text}\n\n${text}`;
    clearReply();
  }
  await gh(repoPath(`/issues/${number}/comments`), { method: 'POST', body: { body } });
  await openRoom(number);
  $('#messages').scrollTop = $('#messages').scrollHeight;
}
async function setStatus(value) {
  const issue = state.current;
  if (!issue || !value) return;
  const labels = labelNames(issue).filter((n) => !STATUSES.includes(n));
  labels.push(value);
  await gh(repoPath(`/issues/${issue.number}/labels`), { method: 'PUT', body: { labels } });
  toast(`상태를 '${value}'(으)로 바꿨습니다.`);
  await Promise.all([openRoom(issue.number), loadRooms()]);
}

/* ---------- 새로 고침 / 주소 ---------- */
async function refresh() {
  if (state.busy) return;
  state.busy = true;
  try {
    await loadRooms();
    if (state.current) await openRoom(state.current.number);
  } finally { state.busy = false; }
}
function routeFromHash() {
  const m = location.hash.match(/^#\/(\d+)$/);
  if (m) openRoom(Number(m[1]));
  else if (state.current) closeRoom();
}
function syncToggles() {
  for (const b of document.querySelectorAll('[data-filter]')) b.classList.toggle('on', b.dataset.filter === state.filter);
  for (const b of document.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === state.tab);
  for (const b of document.querySelectorAll('[data-status]')) b.classList.toggle('on', b.dataset.status === state.statusFilter);
}

/* ---------- 이벤트 연결 ---------- */
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter || $('#login-form button[type=submit]');
  const errBox = $('#login-error');
  errBox.hidden = true;
  btn.disabled = true;
  try {
    await login($('#f-repo').value, $('#f-token').value, $('#f-remember').checked);
  } catch (err) {
    errBox.textContent = err instanceof ApiError || err instanceof TypeError ? explain(err) : err.message;
    errBox.hidden = false;
  } finally { btn.disabled = false; }
});
$('#btn-logout').addEventListener('click', () => { if (confirm('나갈까요? 이 기기에 저장된 토큰도 지워집니다.')) logout(); });

for (const b of document.querySelectorAll('[data-filter]')) {
  b.addEventListener('click', () => { state.filter = b.dataset.filter; syncToggles(); renderRooms(); });
}
for (const b of document.querySelectorAll('[data-tab]')) {
  b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    syncToggles();
    renderRooms();
    if (state.tab === 'closed') loadRooms();
  });
}

$('#btn-back').addEventListener('click', () => {
  if (location.hash) history.pushState(null, '', location.pathname + location.search);
  closeRoom();
});
window.addEventListener('hashchange', routeFromHash);

// 빠른 입력: 쓰는 동안 보낼 곳을 자동으로 고름
const qText = $('#q-text');
qText.addEventListener('input', () => { autoGrow(qText, 140); updateRoute(); });
qText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#quick').requestSubmit(); }
});
$('#quick').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = qText.value.trim();
  if (!text) { qText.focus(); return; }
  const target = currentTarget(text);
  withBusy(e.submitter, async () => {
    const issue = await sendToTarget(target, text);
    if (!issue) return;
    qText.value = '';
    autoGrow(qText, 140);
    state.route = null;
    updateRoute();
    const s = spaceInfo(issue);
    toast(`${s.emoji} ${s.name}에 보냈어요`);
    await loadRooms();
    location.hash = '#/' + issue.number;
  })();
});

// 대화방 안에서 보내기
const msg = $('#msg');
msg.addEventListener('input', () => autoGrow(msg, 160));
msg.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = msg.value.trim();
  if (!text) return;
  withBusy(e.submitter, async () => {
    await sendMessage(text);
    msg.value = '';
    autoGrow(msg, 160);
  })();
});
$('#btn-ok').addEventListener('click', (e) => {
  if (!confirm('OK 댓글을 남길까요? 클로드가 다음 단계로 진행합니다.')) return;
  withBusy(e.currentTarget, () => sendMessage('OK'))();
});
$('#room-status').addEventListener('change', (e) => {
  withBusy(e.currentTarget, () => setStatus(e.currentTarget.value))();
});

// 답장 인용 취소
$('#quote-clear').addEventListener('click', clearReply);
// 거절: 거절 댓글을 남기고 대기 상태로 돌림
$('#btn-no').addEventListener('click', (e) => {
  const reason = prompt('거절 사유를 적어 주세요 (없으면 비워 두세요)');
  if (reason === null) return;
  withBusy(e.currentTarget, async () => {
    await sendMessage('거절합니다.' + (reason.trim() ? ' 사유: ' + reason.trim() : ''));
    await setStatus('대기');
  })();
});
// 새 요청 시트
const reqDialog = $('#req-dialog');
$('#btn-new').addEventListener('click', () => {
  $('#req-form').reset();
  $('#r-files-list').replaceChildren();
  reqDialog.showModal();
});
$('#req-cancel').addEventListener('click', () => reqDialog.close());
reqDialog.addEventListener('click', (e) => { if (e.target === reqDialog) reqDialog.close(); });
$('#r-files').addEventListener('change', renderFileList);
$('#req-form').addEventListener('submit', (e) => {
  e.preventDefault();
  withBusy(e.submitter, async () => {
    await createRequest();
    reqDialog.close();
  })();
});
// 검색·상태 필터
$('#search').addEventListener('input', (e) => { state.query = e.target.value.trim(); renderRooms(); });
for (const b of document.querySelectorAll('[data-status]')) {
  b.addEventListener('click', () => { state.statusFilter = b.dataset.status; syncToggles(); renderRooms(); });
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.token) refresh(); });

/* ---------- 시작 ---------- */
(async function start() {
  const saved = loadAuth();
  if (!saved) { logout(); return; }
  state.repo = saved.repo;
  state.token = saved.token;
  $('#f-repo').value = saved.repo;
  try {
    state.viewer = await gh('/user');
    showApp();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) logout('저장된 토큰이 만료되었습니다. 다시 입력하세요.');
    else logout(explain(err), true);
  }
})();
