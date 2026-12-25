/**
 * "Slow down" banner shown whenever any request is rate limited (429).
 * It counts down `retryAfter` and dims run/submit buttons meanwhile
 * (body.rl-cooldown), then disappears on its own.
 */
import { APP_EVENTS } from '../contracts/events.js';

export function installRateLimitNotice(events) {
  let node = null;
  let timer = null;
  let until = 0;

  const hide = () => {
    node?.classList.remove('show');
    document.body.classList.remove('rl-cooldown');
    clearInterval(timer);
  };

  const ensure = () => {
    if (node) return node;
    node = document.createElement('div');
    node.className = 'rl-notice';
    node.setAttribute('role', 'alert');
    node.innerHTML = '<span class="rl-icon" aria-hidden="true">!</span><div class="rl-text"><b class="rl-title">Slow down</b>'
      + '<span class="rl-msg"></span></div><span class="rl-count"></span>'
      + '<button class="rl-close" aria-label="Dismiss">\u00d7</button><i class="rl-bar"></i>';
    node.querySelector('.rl-close').addEventListener('click', () => node.classList.remove('show'));
    document.body.appendChild(node);
    return node;
  };

  events.on(APP_EVENTS.HTTP_RATE_LIMITED, (error) => {
    const seconds = Math.max(1, Math.ceil(Number(error.details?.retryAfter) || 1));
    until = Date.now() + seconds * 1000;
    const n = ensure();
    n.querySelector('.rl-msg').textContent = `${error.message} Try again in`;
    const bar = n.querySelector('.rl-bar');
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(1)';
    requestAnimationFrame(() => {
      bar.style.transition = `transform ${seconds}s linear`;
      bar.style.transform = 'scaleX(0)';
    });
    n.classList.add('show');
    document.body.classList.add('rl-cooldown');
    clearInterval(timer);
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) return hide();
      n.querySelector('.rl-count').textContent = `${left}s`;
    };
    tick();
    timer = setInterval(tick, 250);
  });
}
