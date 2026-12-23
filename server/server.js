const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { resolveSocial, embedPage } = require('./social');

const PORT = process.env.PORT || 8080;
const MAX_PER_ROOM = 30;
const MAX_DATA_URL = 8.5 * 1024 * 1024;   // ~6 Mo de fichier une fois en base64
const rooms = new Map();                   // nom du salon -> Set de sockets

const DATA_RE = /^data:(image\/(png|jpeg|gif|webp)|video\/(mp4|webm));base64,/;

// new URL() lève une erreur sur une adresse bizarre (ex. « // », envoyée par des robots) : null à la place
const parseUrl = (u) => { try { return new URL(u, 'http://x'); } catch { return null; } };

const server = http.createServer((req, res) => {
  const u = parseUrl(req.url);
  if (!u) { res.writeHead(400); return res.end('adresse invalide'); }
  if (u.pathname.startsWith('/embed/')) {
    const html = embedPage(u.pathname, u.searchParams);
    if (!html) { res.writeHead(404); return res.end('introuvable'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' });
    return res.end(html);
  }
  res.writeHead(200); res.end('livekgb ok');
});
const wss = new WebSocketServer({ server, maxPayload: 9 * 1024 * 1024 });

function validMedia(u) {
  if (typeof u !== 'string') return false;
  if (u.startsWith('data:')) return u.length <= MAX_DATA_URL && DATA_RE.test(u);
  try { return new URL(u).protocol === 'https:' && u.length <= 500; } catch { return false; }
}
// de 0,1 s à 30 s, arrondi au dixième
const clampDuration = (d) => Math.round(Math.min(Math.max(Number(d) || 6, 0.1), 30) * 10) / 10;
function validAvatar(a) {
  return typeof a === 'string' && a.startsWith('data:image/') && a.length <= 30000;
}
function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const c of rooms.get(room) || []) if (c.readyState === 1) c.send(data);
}
function sendPresence(room) {
  const members = [...(rooms.get(room) || [])].map((c) => ({ id: c.id, name: c.profile.name, avatar: c.profile.avatar }));
  broadcast(room, { type: 'presence', members });
}
const log = (room, msg) => console.log(`[${room}] ${msg}`);
const err = (ws, message) => ws.send(JSON.stringify({ type: 'error', message }));
// diffuse la blague et confirme à l'expéditeur combien de personnes la reçoivent
function deliver(ws, room, msg) {
  broadcast(room, msg);
  ws.send(JSON.stringify({ type: 'sent', count: (rooms.get(room) || new Set()).size }));
}

wss.on('connection', (ws, req) => {
  // sans ce gestionnaire, un message trop gros ou mal formé arrêtait tout le serveur (ws ferme la connexion lui-même)
  ws.on('error', (e) => console.log(`x connexion en erreur : ${e.message}`));
  const u = parseUrl(req.url);
  if (!u) return ws.close(1008, 'adresse invalide');
  const params = u.searchParams;
  const room = (params.get('room') || '').trim().slice(0, 40);
  if (!room) return ws.close(1008, 'salon manquant');
  // connexion « silent » : sert seulement à envoyer (panneau de l'appli), pas comptée dans les connectés
  const silent = params.get('silent') === '1';

  if (!rooms.has(room)) rooms.set(room, new Set());
  const set = rooms.get(room);
  if (!silent && set.size >= MAX_PER_ROOM) return ws.close(1013, 'salon plein');

  // adresse publique de ce serveur, pour les pages /embed/... (Render est derrière un proxy https)
  const proto = req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http');
  ws.origin = `${String(proto).split(',')[0]}://${req.headers.host}`;
  ws.id = crypto.randomUUID().slice(0, 8);
  ws.profile = { name: (params.get('name') || 'anonyme').slice(0, 24), avatar: '' };
  ws.isAlive = true;
  ws.lastSent = 0;
  if (!silent) {
    set.add(ws);
    log(room, `+ ${ws.profile.name} connecté (${set.size} dans le salon)`);
    sendPresence(room);
  } else if (!set.size) rooms.delete(room);

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.type === 'hello') {
      ws.profile = { name: String(m.name || 'anonyme').slice(0, 24), avatar: validAvatar(m.avatar) ? m.avatar : '' };
      // prévient l'appli que ce serveur répond aux « ping » et confirme les envois (« sent »)
      ws.send(JSON.stringify({ type: 'ready' }));
      return silent ? undefined : sendPresence(room);
    }

    if (m.type === 'ping') return ws.send(JSON.stringify({ type: 'pong' }));

    if (m.type === 'blague') {
      // texte seul, média seul, ou les deux
      const url = typeof m.url === 'string' ? m.url.trim() : '';
      const caption = String(m.caption || '').trim().slice(0, 120);
      if (!url && !caption) return err(ws, 'Mets un texte, une image ou une vidéo');
      const isData = url.startsWith('data:');
      const now = Date.now();
      if (now - ws.lastSent < (isData ? 4000 : 2000)) return log(room, `x ${ws.profile.name} : trop rapide`), err(ws, isData ? 'Doucement : 1 upload toutes les 4 s' : 'Doucement : 1 blague toutes les 2 s');
      if (url && !isData) {
        ws.lastSent = now; // compte tout de suite : la résolution du lien prend un moment
        const social = await resolveSocial(url).catch(() => null);
        if (social) {
          if (social.error) return log(room, `x ${ws.profile.name} : ${social.error}`), err(ws, social.error);
          const shown = social.embed ? 'lecteur ' + social.kind : 'fichier ' + social.kind;
          log(room, `> ${ws.profile.name} envoie ${social.kind} (${shown}) « ${caption} » -> ${(rooms.get(room) || []).size || 0} personne(s)`);
          return deliver(ws, room, {
            type: 'blague',
            from: { name: ws.profile.name, avatar: ws.profile.avatar },
            url: social.url || '',
            embed: social.embed ? { src: ws.origin + social.embed.path, ratio: social.embed.ratio } : undefined,
            caption,
            duration: clampDuration(m.duration)
          });
        }
      }
      if (url && !validMedia(url)) return log(room, `x ${ws.profile.name} : média refusé`), err(ws, 'Média invalide (https, png/jpg/gif/webp/mp4/webm)');
      ws.lastSent = now;
      const kind = !url ? 'texte' : isData ? `fichier ${url.slice(5, url.indexOf(';'))} ${(url.length * 0.75 / 1024 / 1024).toFixed(1)} Mo` : `lien ${url}`;
      log(room, `> ${ws.profile.name} envoie ${kind} « ${caption} » -> ${(rooms.get(room) || []).size || 0} personne(s)`);

      deliver(ws, room, {
        type: 'blague',
        from: { name: ws.profile.name, avatar: ws.profile.avatar },
        url,
        caption,
        duration: clampDuration(m.duration)
      });
    }
  });
  ws.on('close', () => {
    if (silent) return;
    set.delete(ws);
    log(room, `- ${ws.profile.name} déconnecté (${set.size} restant(s))`);
    if (!set.size) rooms.delete(room); else sendPresence(room);
  });
});

// ping régulier : garde la connexion vivante et nettoie les connexions mortes
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log('LiveKgb server sur le port', PORT));
