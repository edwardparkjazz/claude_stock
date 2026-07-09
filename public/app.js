const $ = (id) => document.getElementById(id);

let scope = 'all';

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '요청에 실패했습니다.');
  return data;
}

function showApp(user) {
  $('auth-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');
  $('user-box').classList.remove('hidden');
  $('user-name').textContent = `${user.displayName} (${user.username})`;
  loadHistory();
}

function showAuth() {
  $('app-view').classList.add('hidden');
  $('user-box').classList.add('hidden');
  $('auth-view').classList.remove('hidden');
}

// ---------- 로그인 / 회원가입 ----------
function setAuthTab(isLogin) {
  $('tab-login').classList.toggle('active', isLogin);
  $('tab-register').classList.toggle('active', !isLogin);
  $('login-form').classList.toggle('hidden', !isLogin);
  $('register-form').classList.toggle('hidden', isLogin);
  $('auth-error').classList.add('hidden');
}
$('tab-login').addEventListener('click', () => setAuthTab(true));
$('tab-register').addEventListener('click', () => setAuthTab(false));

async function handleAuth(form, endpoint) {
  const body = Object.fromEntries(new FormData(form).entries());
  try {
    const { user } = await api(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    form.reset();
    showApp(user);
  } catch (e) {
    const el = $('auth-error');
    el.textContent = e.message;
    el.classList.remove('hidden');
  }
}
$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  handleAuth(e.target, '/api/login');
});
$('register-form').addEventListener('submit', (e) => {
  e.preventDefault();
  handleAuth(e.target, '/api/register');
});
$('logout-btn').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' });
  showAuth();
});

// ---------- 리포트 입력 ----------
$('report-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const msg = $('report-msg');
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    await api('/api/reports', { method: 'POST', body: new FormData(form) });
    form.reset();
    msg.textContent = '리포트가 등록되었습니다.';
    msg.className = 'ok';
    loadHistory();
  } catch (err) {
    msg.textContent = err.message;
    msg.className = 'error';
  } finally {
    btn.disabled = false;
    setTimeout(() => msg.classList.add('hidden'), 4000);
    msg.classList.remove('hidden');
  }
});

// ---------- 과거 이력 ----------
function setScope(next) {
  scope = next;
  $('scope-all').classList.toggle('active', scope === 'all');
  $('scope-mine').classList.toggle('active', scope === 'mine');
  loadHistory();
}
$('scope-all').addEventListener('click', () => setScope('all'));
$('scope-mine').addEventListener('click', () => setScope('mine'));

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

async function loadHistory() {
  const list = $('history-list');
  try {
    const { reports } = await api(`/api/reports?scope=${scope}`);
    if (!reports.length) {
      list.innerHTML = '<p class="empty">등록된 리포트가 없습니다.</p>';
      return;
    }
    list.innerHTML = '';
    for (const r of reports) {
      const div = document.createElement('div');
      div.className = 'report';

      const top = document.createElement('div');
      top.className = 'report-top';
      const stock = document.createElement('span');
      stock.className = 'report-stock';
      stock.textContent = r.stockName;
      const price = document.createElement('span');
      price.className = 'report-price';
      price.textContent = `예상가 ${r.expectedPrice}`;
      top.append(stock, price);

      const meta = document.createElement('div');
      meta.className = 'report-meta';
      meta.textContent = `${r.author} · ${r.createdAt}`;

      div.append(top, meta);

      if (r.description) {
        const desc = document.createElement('div');
        desc.className = 'report-desc';
        desc.textContent = r.description;
        div.append(desc);
      }

      if (r.attachments.length) {
        const files = document.createElement('div');
        files.className = 'report-files';
        for (const a of r.attachments) {
          const link = document.createElement('a');
          link.href = `/api/attachments/${a.id}`;
          link.textContent = `📎 ${a.name} (${formatSize(a.size)})`;
          files.append(link);
        }
        div.append(files);
      }
      list.append(div);
    }
  } catch (e) {
    list.innerHTML = `<p class="empty">${e.message}</p>`;
  }
}

// ---------- 초기화: 세션 확인 ----------
(async () => {
  const { user } = await api('/api/me');
  if (user) showApp(user);
  else showAuth();
})();
