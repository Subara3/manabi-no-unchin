// 文字の大きさの切り替え（選んだ大きさはこのブラウザに覚えておく）
const KEY = 'textsize';
const btn = document.createElement('button');
btn.type = 'button';
btn.className = 'textsize';
const apply = (big) => {
  document.body.classList.toggle('big', big);
  btn.textContent = big ? '文字をもとに戻す' : '文字を大きくする';
};
btn.addEventListener('click', () => {
  const big = !document.body.classList.contains('big');
  try { localStorage.setItem(KEY, big ? '1' : ''); } catch { /* 保存できなくても切り替えはする */ }
  apply(big);
});
let saved = false;
try { saved = localStorage.getItem(KEY) === '1'; } catch { /* なし */ }
apply(saved);
document.querySelector('header .sub')?.after(btn);
