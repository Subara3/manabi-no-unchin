// 使った人の数を数える（1つのブラウザで1人）。
// 初めて開いたときにランダムな番号を1つブラウザに保存し、サーバー（/api/visit）へ送る。サーバーは同じ番号を2回数えない。
// 名前や IP アドレスなど、個人がわかる情報は送らない・保存しない。自動操作のブラウザ（navigator.webdriver）は数えない。
// ページに <b data-users></b> があれば人数を入れ、囲みの .users-count を表示する。
(() => {
  const KEY = 'manabi_uid';
  let id = null;
  if (!navigator.webdriver) {
    try {
      id = localStorage.getItem(KEY);
      if (!id) { id = crypto.randomUUID(); localStorage.setItem(KEY, id); }
    } catch (e) { id = null; }
  }
  const show = (n) => {
    if (typeof n !== 'number' || n < 1) return;   // まだ0人のときは出さない
    document.querySelectorAll('[data-users]').forEach((e) => {
      e.textContent = n.toLocaleString('ja-JP');
      const box = e.closest('.users-count');
      if (box) box.hidden = false;
    });
  };
  const req = id
    ? fetch('/api/visit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })
    : fetch('/api/count');
  req.then((r) => (r.ok ? r.json() : null)).then((j) => j && show(j.count)).catch(() => {});
})();
