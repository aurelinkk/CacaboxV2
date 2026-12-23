const stage = document.getElementById('stage');
const presenceEl = document.getElementById('presence');
const queue = [];
let busy = false;
let timer = null;
let current = null; // la blague affichée : { card, started, duration, closing }
const LOAD_TIMEOUT = 15000; // un média qui n'arrive pas ne bloque pas la file

const isVideo = (u) => /^data:video\//i.test(u) || /\.(mp4|webm)(\?|#|$)/i.test(u);

/* ---------- avatars ---------- */
function colorFor(name) {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 45%)`;
}
function avatarEl(user) {
  if (user && user.avatar) {
    const img = document.createElement('img');
    img.className = 'av'; img.src = user.avatar;
    return img;
  }
  const d = document.createElement('div');
  d.className = 'av ini';
  d.style.background = colorFor((user && user.name) || '?');
  d.textContent = ((user && user.name) || '?').trim().charAt(0) || '?';
  return d;
}

/* ---------- connectés ---------- */
function renderPresence(list) {
  presenceEl.innerHTML = '';
  for (const m of list || []) {
    const u = document.createElement('div'); u.className = 'user';
    const wrap = document.createElement('div'); wrap.className = 'wrap';
    wrap.appendChild(avatarEl(m));
    const dot = document.createElement('div'); dot.className = 'dot';
    wrap.appendChild(dot);
    const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = m.name;
    u.appendChild(wrap); u.appendChild(nm);
    presenceEl.appendChild(u);
  }
}
window.livekgb.on('presence', renderPresence);
const SIZE = { s: 0.6, m: 1, l: 1.35, xl: 1.6 };
const FLEX = { top: 'flex-start', left: 'flex-start', center: 'center', bottom: 'flex-end', right: 'flex-end' };
window.livekgb.on('config', (c) => {
  presenceEl.style.display = c.showPresence === false ? 'none' : '';
  // position : « top-left », « bottom », « center »… -> alignement vertical / horizontal
  const p = c.position || 'center';
  const v = p.includes('top') ? 'top' : p.includes('bottom') ? 'bottom' : 'center';
  const h = p.includes('left') ? 'left' : p.includes('right') ? 'right' : 'center';
  stage.style.alignItems = FLEX[v];
  stage.style.justifyContent = FLEX[h];
  document.documentElement.style.setProperty('--align', FLEX[h]);
  document.documentElement.style.setProperty('--text', h === 'center' ? 'center' : h);
  // sur un côté, le mème laisse la place aux connectés en haut à droite
  stage.style.paddingTop = v === 'top' && h === 'right' ? 'calc(4vmin + 70px)' : '';
  document.documentElement.style.setProperty('--s', SIZE[c.size] || 1);
});

/* ---------- blagues ---------- */
window.livekgb.on('blague', (m) => { queue.push(m); next(); });
window.livekgb.on('clear', () => {
  queue.length = 0; clearTimeout(timer);
  stage.innerHTML = ''; embedFrame = null; current = null; busy = false;
});

function next() {
  if (busy || !queue.length) return;
  busy = true;
  show(queue.shift());
}

function show(m) {
  stage.innerHTML = ''; embedFrame = null;
  const card = document.createElement('div');
  card.className = 'card loading';
  const job = current = { card, duration: m.duration || 6, started: false, closing: false };
  // flash (moins d'une demi-seconde) : pas d'animation, sinon on ne verrait rien
  if ((m.duration || 6) < 0.5) card.classList.add('flash');

  // badge « qui a envoyé », au-dessus du mème
  const from = document.createElement('div');
  from.className = 'from';
  from.appendChild(avatarEl(m.from));
  const nm = document.createElement('span');
  nm.textContent = (m.from && m.from.name) || 'anonyme';
  from.appendChild(nm);
  card.appendChild(from);

  if (m.embed && m.embed.src) showEmbed(job, m.embed);
  else if (m.url) showMedia(job, m);

  if (m.caption) {
    const cap = document.createElement('div');
    cap.className = m.url ? 'caption' : 'caption solo'; // texte seul : plus gros
    cap.textContent = m.caption;
    card.appendChild(cap);
  }
  stage.appendChild(card);
  // le chrono ne part que quand le média est prêt : sinon une connexion lente mangeait la durée
  if (m.url || (m.embed && m.embed.src)) timer = setTimeout(() => hide(job), LOAD_TIMEOUT);
  else start(job);
}

function reveal(job) {
  if (job !== current || job.closing) return;
  job.card.classList.remove('loading');
  requestAnimationFrame(() => job.card.classList.add('in'));
}
function start(job) {
  if (job !== current || job.started || job.closing) return;
  job.started = true;
  reveal(job);
  clearTimeout(timer);
  timer = setTimeout(() => hide(job), job.duration * 1000);
}

// taille du mème selon l'écran (HD, Retina, 4K…) et la taille choisie dans le panneau
function fitBox(ratio) {
  const s = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--s')) || 1;
  const maxW = Math.min(innerWidth * 0.6 * s, innerWidth * 0.92);
  const maxH = Math.min(innerHeight * 0.5 * s, innerHeight * 0.72);
  const w = Math.min(maxW, maxH * ratio);
  return { w: Math.round(w), h: Math.round(w / ratio) };
}

// YouTube / TikTok / Instagram / X : lecteur officiel, via une page du serveur
let embedFrame = null;
function showEmbed(job, embed) {
  const f = document.createElement('iframe');
  f.className = 'media embed';
  f.src = embed.src;
  f.allow = 'autoplay; encrypted-media; fullscreen';
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  // les vidéos verticales (Shorts, TikTok, Reels) ont droit à un peu plus de hauteur
  const ratio = Number(embed.ratio) || 16 / 9;
  const { w, h } = fitBox(ratio);
  const k = ratio < 1 ? Math.min(1.35, (innerHeight * 0.8) / h) : 1;
  f.style.width = Math.round(w * k) + 'px';
  f.style.height = Math.round(h * k) + 'px';
  // le lecteur prévient quand la lecture démarre ; s'il ne dit rien (Instagram, X, vieux serveur…),
  // on lance le chrono peu après le chargement de la page
  f.onload = () => { reveal(job); setTimeout(() => start(job), /\/embed\/(youtube|tiktok)/.test(embed.src) ? 3000 : 0); };
  embedFrame = f;
  job.card.appendChild(f);
}
// la page du lecteur prévient quand la vidéo est finie (ou en erreur) : on libère l'écran
window.addEventListener('message', (e) => {
  if (!embedFrame || e.source !== embedFrame.contentWindow) return;
  const what = e.data && e.data.livekgb;
  if (what === 'playing') start(current);
  if (what === 'ended' || what === 'error') hide(current);
});

function showMedia(job, m) {
  let media;
  if (isVideo(m.url)) {
    media = document.createElement('video');
    media.autoplay = true; media.playsInline = true; media.volume = 0.6;
    media.onended = () => hide(job);
    media.onplaying = () => start(job);
  } else {
    media = document.createElement('img');
  }
  media.className = 'media';
  // média introuvable : on garde au moins le texte s'il y en a un
  media.onerror = () => {
    if (!m.caption) return hide(job);
    media.remove();
    const cap = job.card.querySelector('.caption');
    if (cap) cap.classList.add('solo');
    start(job);
  };
  // agrandit ou réduit le mème pour qu'il ait la même place sur tous les écrans (HD, Retina, 4K…)
  const fit = () => {
    const nw = media.naturalWidth || media.videoWidth, nh = media.naturalHeight || media.videoHeight;
    if (!nw || !nh) return;
    const { w, h } = fitBox(nw / nh);
    media.style.width = w + 'px';
    media.style.height = h + 'px';
  };
  if (!isVideo(m.url)) media.addEventListener('load', () => start(job));
  media.addEventListener(isVideo(m.url) ? 'loadedmetadata' : 'load', fit);
  media.src = m.url;
  // si le navigateur bloque la lecture avec le son, on relance en muet plutôt que de ne rien montrer
  if (media.play) media.play().catch(() => { media.muted = true; media.play().catch(() => start(job)); });
  job.card.appendChild(media);
}

function hide(job) {
  // une seule fermeture par blague : « fin de la vidéo » et « fin du chrono » peuvent arriver ensemble
  if (!job || job !== current || job.closing) return;
  job.closing = true;
  clearTimeout(timer);
  job.card.classList.remove('in');
  setTimeout(() => {
    if (job !== current) return; // l'écran a été vidé entre-temps
    stage.innerHTML = ''; embedFrame = null; current = null; busy = false; next();
  }, job.card.classList.contains('flash') ? 0 : 300);
}
