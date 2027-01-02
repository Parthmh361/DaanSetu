// The start page: puts in the icons, plays the chat, and starts each scene when it comes into view.
import { icon } from '/ui/icons.js';
for (const i of document.querySelectorAll('[data-icon]')) i.replaceWith(icon(i.dataset.icon));

const moving = document.documentElement.className === 'js', pause = document.getElementById('pause');
if (!moving) pause.hidden = true;
else {
  // ---------- The chat in the phone ----------
  const steps = [...document.querySelectorAll('.talk > *')], talk = document.querySelector('.talk'), WAIT = [900, 1300, 1700, 1500, 900, 2200, 900, 4200]; // before each message; the last one is the rest before it starts again
  let at = 0, timer, held = false, seen = true;
  const next = () => {
    clearTimeout(timer);
    if (held || !seen) return;
    timer = setTimeout(() => {
      if (at === steps.length) { talk.classList.add('away'); setTimeout(() => { steps.forEach((s) => s.classList.remove('shown')); talk.classList.remove('away'); talk.scrollTop = 0; at = 0; next(); }, 300); return; }
      steps[at++].classList.add('shown');
      talk.scrollTo({ top: talk.scrollHeight, behavior: 'smooth' });
      next();
    }, WAIT[at]);
  };
  pause.onclick = () => { held = !held; pause.setAttribute('aria-pressed', held); pause.textContent = held ? 'Play' : 'Pause'; next(); };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; next(); }).observe(talk);

  // ---------- Scenes ----------
  const watch = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) { e.target.classList.add('on'); watch.unobserve(e.target); } }, { threshold: 0.3 });
  for (const s of document.querySelectorAll('.scene')) watch.observe(s);

  // ---------- The orange thread follows the reader ----------
  const main = document.querySelector('main'), line = document.querySelector('.thread i');
  let asked = false;
  const follow = () => { asked = false; const r = main.getBoundingClientRect(); line.style.transform = `scaleY(${Math.min(1, Math.max(0, (innerHeight * 0.6 - r.top) / r.height))})`; };
  addEventListener('scroll', () => { if (!asked) { asked = true; requestAnimationFrame(follow); } }, { passive: true });
  follow();
}
