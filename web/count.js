// 使った人の数を数える（1つのブラウザで1人）。数はサイトには表示しない。
// 初めて開いたときにランダムな番号を1つブラウザに保存し、サーバー（/api/visit）へ送る。サーバーは同じ番号を2回数えない。
// 名前や IP アドレスなど、個人がわかる情報は送らない・保存しない。自動操作のブラウザ（navigator.webdriver）は数えない。
(() => {
  if (navigator.webdriver) return;
  const KEY = 'manabi_uid';
  let id;
  try {
    id = localStorage.getItem(KEY);
    if (!id) { id = crypto.randomUUID(); localStorage.setItem(KEY, id); }
  } catch (e) { return; }
  fetch('/api/visit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }), keepalive: true }).catch(() => {});
})();
