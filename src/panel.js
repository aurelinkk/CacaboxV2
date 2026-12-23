const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const MAX_FILE = 6 * 1024 * 1024;
const ALLOWED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm'];

let avatar = '';
let attached = null; // File

function setStatus({ text, ok }) {
  statusEl.textContent = text;
  statusEl.className = ok ? 'ok' : '';
}
function setPic(dataUrl) {
  avatar = dataUrl || '';
  $('pic').src = avatar || 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#33343c"/></svg>');
}
function fill(c) {
  $('name').value = c.name; $('server').value = c.server; $('room').value = c.room;
  $('muted').checked = c.muted; $('showPresence').checked = c.showPresence !== false;
  setPic(c.avatar);
  fillDisplay(c);
}

/* ----- affichage : écran, position, taille (enregistré tout de suite, sans reconnexion) ----- */
let disp = { display: '', position: 'center', size: 'm' };
function fillDisplay(c) {
  disp = { display: c.display || '', position: c.position || 'center', size: c.size || 'm' };
  $('size').value = disp.size;
  for (const b of document.querySelectorAll('#posGrid button')) b.classList.toggle('on', b.dataset.pos === disp.position);
  if ([...$('display').options].some((o) => o.value === disp.display)) $('display').value = disp.display;
}
function fillDisplays(list) {
  const sel = $('display');
  sel.innerHTML = '';
  for (const d of list) {
    const o = document.createElement('option');
    o.value = String(d.id); o.textContent = d.label;
    sel.appendChild(o);
  }
  if (list.some((d) => d.id === disp.display)) sel.value = String(disp.display);
  else sel.value = String((list.find((d) => d.label.includes('principal')) || list[0] || {}).id);
}
async function saveDisplay(preview = true) {
  const c = await window.livekgb.saveDisplay(disp);
  fillDisplay(c);
  if (preview) window.livekgb.preview();
}
$('display').onchange = () => { disp.display = $('display').value; saveDisplay(); };
$('size').onchange = () => { disp.size = $('size').value; saveDisplay(); };
for (const b of document.querySelectorAll('#posGrid button')) {
  b.onclick = () => { disp.position = b.dataset.pos; saveDisplay(); };
}
$('preview').onclick = () => window.livekgb.preview();

window.livekgb.getDisplays().then(fillDisplays).then(() => window.livekgb.getConfig()).then(fill);
window.livekgb.on('displays', fillDisplays);
window.livekgb.on('status', setStatus);
// muet changé par raccourci ou par le menu : ne pas écraser ce qui est en train d'être tapé
window.livekgb.on('config', (c) => { $('muted').checked = c.muted; });

/* ----- photo de profil : recadrée en carré 80x80 puis stockée en JPEG ----- */
$('pickAvatar').onclick = () => $('avatarFile').click();
$('avatarFile').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const bmp = await createImageBitmap(f);
    const size = 80, s = Math.min(bmp.width, bmp.height);
    const c = document.createElement('canvas'); c.width = c.height = size;
    c.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
    setPic(c.toDataURL('image/jpeg', 0.8));
    saveAll(); // on enregistre tout de suite pour que les potes voient la photo
  } catch { setStatus({ text: '⚠ Image illisible' }); }
  e.target.value = '';
};

async function saveAll() {
  const c = await window.livekgb.saveConfig({
    name: $('name').value, avatar, server: $('server').value, room: $('room').value,
    muted: $('muted').checked, showPresence: $('showPresence').checked
  });
  if (c && c.server) $('server').value = c.server; // adresse corrigée si besoin (https:// -> wss://)
}
$('save').onclick = saveAll;

/* ----- fichier à envoyer ----- */
$('pickFile').onclick = () => $('mediaFile').click();
$('mediaFile').onchange = (e) => attach(e.target.files[0]);
// Ctrl/Cmd+V : coller une image (capture d'écran, image copiée…) la joint directement
document.addEventListener('paste', (e) => {
  const f = [...((e.clipboardData && e.clipboardData.files) || [])][0];
  if (!f) return; // du texte : collage normal
  e.preventDefault();
  attach(f);
});
function attach(f) {
  if (!f) return;
  if (!ALLOWED.includes(f.type)) { setStatus({ text: '⚠ Format non supporté' }); $('mediaFile').value = ''; return; }
  if (f.size > MAX_FILE) { setStatus({ text: '⚠ Fichier trop lourd (6 Mo max)' }); $('mediaFile').value = ''; return; }
  attached = f;
  $('fileName').textContent = f.name;
  $('clearFile').style.display = '';
  $('url').value = '';
}
$('clearFile').onclick = () => {
  attached = null; $('mediaFile').value = '';
  $('fileName').textContent = 'aucun fichier (6 Mo max)';
  $('clearFile').style.display = 'none';
};

const readDataUrl = (f) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result); r.onerror = rej;
  r.readAsDataURL(f);
});

$('send').onclick = async () => {
  if ($('send').disabled) return;
  $('send').disabled = true; // un seul envoi à la fois
  try { await sendNow(); } finally { $('send').disabled = false; }
};
for (const id of ['url', 'caption', 'duration']) {
  $(id).onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) $('send').click(); };
}
async function sendNow() {
  let url = $('url').value.trim();
  try {
    if (attached) { setStatus({ text: 'Envoi du fichier…', ok: true }); url = await readDataUrl(attached); }
  } catch { return setStatus({ text: '⚠ Lecture du fichier impossible' }); }
  if (!url && !$('caption').value.trim()) return setStatus({ text: 'Mets un texte, un lien ou un fichier 🙂' });

  const file = attached;
  if (!file) setStatus({ text: 'Envoi…', ok: true });
  const r = await window.livekgb.send({
    url, caption: $('caption').value, duration: Number(String($('duration').value).replace(',', '.')) || 6
  });
  if (!r.ok) return setStatus({ text: '⚠ ' + r.error });
  setStatus({ text: r.count === undefined ? 'Envoyé ✔' : `Envoyé ✔ (${r.count} en ligne)`, ok: true });
  if (file && attached === file) $('clearFile').click();
}
$('panic').onclick = () => window.livekgb.panic();

/* ----- mises à jour (depuis les Releases GitHub, vérifiées par signature) ----- */
const T = window.__TAURI__;
let pendingUpdate = null;
T.app.getVersion().then((v) => { $('version').textContent = 'Version ' + v; });

function offerUpdate(u) {
  pendingUpdate = u;
  const b = $('updBanner');
  b.hidden = false;
  b.textContent = `🎁 Nouvelle version ${u.version} disponible !`;
  const btn = document.createElement('button');
  btn.textContent = 'Installer et redémarrer';
  btn.onclick = installUpdate;
  b.appendChild(btn);
  $('updInfo').textContent = `Version ${u.version} disponible.`;
}
async function checkUpdate(manual) {
  if (manual) $('updInfo').textContent = 'Recherche…';
  try {
    const u = await T.updater.check();
    if (u) offerUpdate(u);
    else if (manual) $('updInfo').textContent = '✔ Tu as déjà la dernière version.';
  } catch (e) {
    if (manual) $('updInfo').textContent = '⚠ Impossible de vérifier : ' + (e && e.message ? e.message : e);
  }
}
async function installUpdate() {
  if (!pendingUpdate) return;
  const b = $('updBanner');
  let total = 0, got = 0;
  b.textContent = 'Téléchargement…';
  try {
    await pendingUpdate.downloadAndInstall((ev) => {
      if (ev.event === 'Started') total = ev.data.contentLength || 0;
      if (ev.event === 'Progress') {
        got += ev.data.chunkLength;
        if (total) b.textContent = `Téléchargement… ${Math.round((got / total) * 100)} %`;
      }
      if (ev.event === 'Finished') b.textContent = 'Installation…';
    });
    await T.process.relaunch();
  } catch (e) {
    b.textContent = '⚠ Mise à jour impossible : ' + (e && e.message ? e.message : e);
  }
}
$('checkUpdate').onclick = () => checkUpdate(true);
checkUpdate(false); // vérification discrète à l'ouverture
setInterval(() => { if (!pendingUpdate) checkUpdate(false); }, 6 * 60 * 60 * 1000); // puis toutes les 6 h
