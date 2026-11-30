'use strict';

/*
 * 비서실 대화방
 * - 이슈 하나 = 대화방 하나, 댓글 = 메시지.
 * - 데이터는 GitHub 저장소(이슈)에만 있고, 이 파일은 화면만 그립니다.
 * - 메시지 본문은 GitHub가 정리(sanitize)해서 주는 body_html 로 표시합니다.
 */

const API = 'https://api.github.com';
const STORE_KEY = 'biseosil.auth';
const AGENTS = ['클로드', '뮤즈', '피클'];
const STATUSES = ['대기', '진행중', '승인필요', '완료'];
const POLL_MS = 30000;

const $ = (sel) => document.querySelector(sel);
const state = {
  repo: '', token: '', viewer: null,
  filter: '', issueState: 'open',
  issues: [], current: null, currentStamp: '',
  timer: null, busy: false,
};

/* ---------- 저장 ---------- */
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
function safeStore(name) { try { return window[name]; } catch (_) { return null; } }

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
  return res.status === 204 ? null : res.json();
}
const repoPath = (rest = '') => `/repos/${state.repo}${rest}`;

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
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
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
  Object.assign(state, { token: '', viewer: null, issues: [], current: null, currentStamp: '' });
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#f-token').value = '';
  const e = $('#login-error');
  e.textContent = message || '';
  e.hidden = !message;
  history.replaceState(null, '', location.pathname + location.search);
}
function showApp() {
  $('#today').textContent = new Date().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
  $('#login').hidden = true;
  $('#app').hidden = false;
  loadRooms().then(routeFromHash);
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, POLL_MS);
}

/* ---------- 대화방 목록 ---------- */
async function loadRooms() {
  const list = $('#room-list');
  if (!state.issues.length) list.replaceChildren(el('li', { class: 'placeholder' }, '불러오는 중…'));
  const q = new URLSearchParams({ state: state.issueState, sort: 'updated', direction: 'desc', per_page: '50' });
  if (state.filter) q.set('labels', state.filter);
  try {
    const items = await gh(repoPath('/issues?' + q));
    state.issues = items.filter((i) => !i.pull_request);
    renderRooms();
  } catch (err) {
    list.replaceChildren(el('li', { class: 'placeholder' }, explain(err)));
    if (err instanceof ApiError && err.status === 401) handleError(err);
  }
}
function assigneeOf(issue) {
  const names = labelNames(issue);
  return AGENTS.find((a) => names.includes(a) && a !== '클로드') || (names.includes('클로드') ? '클로드' : null);
}
function avatar(who, small) {
  const known = AGENTS.includes(who);
  const text = known ? who[0] : who === '요청' ? '요' : (who || '?').slice(0, 1).toUpperCase();
  return el('span', { class: `avatar${small ? ' sm' : ''} ${known || who === '요청' ? 'av-' + who : ''}`, 'aria-hidden': 'true' }, text);
}
function splitTitle(title) {
  const m = title.match(/^\s*\[(요청|지시)\]\s*(.*)$/);
  return m ? { kind: m[1], text: m[2] || title } : { kind: '', text: title };
}
function renderRooms() {
  const list = $('#room-list');
  if (!state.issues.length) {
    const open = state.issueState === 'open';
    list.replaceChildren(el('li', { class: 'empty-state' },
      el('div', { class: 'empty-art', 'aria-hidden': 'true' }, open ? '☕' : '🗂️'),
      el('strong', {}, open ? (state.filter ? `${state.filter} 일이 없어요` : '지금은 할 일이 없어요') : '끝난 일이 아직 없어요'),
      el('p', {}, open ? '부탁할 일이 생기면 새 요청을 올려 주세요.' : '일이 끝나면 여기에 모여요.'),
      open ? el('button', { type: 'button', class: 'primary', onclick: openNew }, '첫 요청 올리기') : null));
    return;
  }
  list.replaceChildren(...state.issues.map((i) => {
    const t = splitTitle(i.title);
    const who = assigneeOf(i) || (t.kind === '요청' ? '요청' : '');
    const status = labelNames(i).filter((n) => STATUSES.includes(n));
    return el('li', {},
      el('button', {
        type: 'button',
        class: 'room-card' + (state.current && state.current.number === i.number ? ' active' : ''),
        onclick: () => { location.hash = '#/' + i.number; },
      },
      avatar(who || '?'),
      el('span', { class: 'r-body' },
        el('span', { class: 'r-top' },
          el('span', { class: 'r-title' }, t.text),
          el('time', { class: 'r-time', datetime: i.updated_at, title: fullTime(i.updated_at) }, timeText(i.updated_at))),
        el('span', { class: 'r-meta' },
          `${t.kind ? t.kind + ' ' : ''}#${i.number}`, i.comments ? ` · 💬 ${i.comments}` : null,
          el('span', { class: 'labels' }, status.map(labelChip))))));
  }));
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
  const whoClass = AGENTS.includes(who) || who === '주인' ? 'who-' + who : 'who-other';
  const bubble = el('div', { class: 'bubble' });
  // body_html 은 GitHub가 위험한 태그와 스크립트를 걸러서 줍니다.
  if (item.body_html) bubble.innerHTML = item.body_html;
  else bubble.textContent = item.body || '(내용 없음)';
  for (const a of bubble.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  return el('article', { class: ['msg', whoClass, mine ? 'mine' : '', first ? 'first' : ''].join(' ').trim() },
    mine ? null : avatar(who, true),
    el('div', { class: 'who' }, mine ? null : who, el('time', { datetime: item.created_at, title: fullTime(item.created_at) }, fullTime(item.created_at))),
    bubble);
}
function renderRoom(issue, comments, jumpToEnd) {
  const t = splitTitle(issue.title);
  $('#room-title').textContent = t.text;
  $('#room-sub').textContent = `${t.kind ? t.kind + ' ' : ''}#${issue.number}${issue.state === 'closed' ? ' · 끝남' : ''}`;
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

  const box = $('#messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const nodes = [messageNode(issue, true), ...comments.map((c) => messageNode(c, false))];
  if (issue.state === 'closed') nodes.push(el('p', { class: 'event' }, '이 일은 끝났습니다' + (issue.closed_at ? ` · ${fullTime(issue.closed_at)}` : '')));
  box.replaceChildren(...nodes);
  if (jumpToEnd || nearBottom) box.scrollTop = box.scrollHeight;
}

async function sendMessage(text) {
  if (!state.current) return;
  const number = state.current.number;
  await gh(repoPath(`/issues/${number}/comments`), { method: 'POST', body: { body: text } });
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

/* ---------- 새 요청 ---------- */
function requestBody(f) {
  const part = (title, v) => `## ${title}\n${v.trim() || '-'}\n`;
  return [
    part('하고 싶은 일', f.title),
    part('기한', f.due),
    part('조건', f.cond),
    part('승인 없이 해도 되는 것', f.free),
  ].join('\n');
}
async function createRequest(f) {
  const issue = await gh(repoPath('/issues'), {
    method: 'POST',
    body: { title: '[요청] ' + f.title.trim(), body: requestBody(f), labels: ['클로드', '대기'] },
  });
  state.issueState = 'open';
  syncToggles();
  await loadRooms();
  location.hash = '#/' + issue.number;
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
  for (const b of document.querySelectorAll('[data-state]')) b.classList.toggle('on', b.dataset.state === state.issueState);
}

/* ---------- 이벤트 연결 ---------- */
function withBusy(button, fn) {
  return async (...args) => {
    if (button) button.disabled = true;
    try { await fn(...args); } catch (err) { handleError(err); } finally { if (button) button.disabled = false; }
  };
}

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
$('#btn-logout').addEventListener('click', () => logout());

for (const b of document.querySelectorAll('[data-filter]')) {
  b.addEventListener('click', () => { state.filter = b.dataset.filter; syncToggles(); loadRooms(); });
}
for (const b of document.querySelectorAll('[data-state]')) {
  b.addEventListener('click', () => { state.issueState = b.dataset.state; syncToggles(); state.issues = []; loadRooms(); });
}

$('#btn-back').addEventListener('click', () => {
  if (location.hash) history.pushState(null, '', location.pathname + location.search);
  closeRoom();
});
window.addEventListener('hashchange', routeFromHash);

const msg = $('#msg');
msg.addEventListener('input', () => { msg.style.height = 'auto'; msg.style.height = Math.min(msg.scrollHeight, 180) + 'px'; });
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
    msg.style.height = 'auto';
  })();
});
$('#btn-ok').addEventListener('click', (e) => {
  if (!confirm('이 일에 OK 댓글을 남길까요? 클로드가 다음 단계로 진행합니다.')) return;
  withBusy(e.currentTarget, () => sendMessage('OK'))();
});
$('#room-status').addEventListener('change', (e) => {
  withBusy(e.currentTarget, () => setStatus(e.currentTarget.value))();
});

const dlg = $('#new-dialog');
function openNew() {
  $('#new-form').reset();
  $('#new-error').hidden = true;
  dlg.showModal();
}
$('#btn-new').addEventListener('click', openNew);
// 시트 바깥(어두운 부분)을 누르면 닫기
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('#new-cancel').addEventListener('click', () => dlg.close());
$('#new-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter;
  const f = { title: $('#n-title').value, due: $('#n-due').value, cond: $('#n-cond').value, free: $('#n-free').value };
  if (!f.title.trim()) return;
  btn.disabled = true;
  try {
    await createRequest(f);
    dlg.close();
    toast('요청을 올렸습니다.');
  } catch (err) {
    $('#new-error').textContent = explain(err);
    $('#new-error').hidden = false;
  } finally { btn.disabled = false; }
});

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
