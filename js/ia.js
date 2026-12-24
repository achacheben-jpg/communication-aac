// ═══════════════════════════════════════════════════════════════
// IA — reconstitution de la phrase à partir de la suite de cases.
// Appelle l'API Claude directement depuis le téléphone avec la clé
// saisie dans les réglages (stockée uniquement sur le téléphone).
// ═══════════════════════════════════════════════════════════════
window.IA = (function () {

  const SYSTEM = `Tu aides à déchiffrer les phrases d'un adulte polyhandicapé qui communique en pointant avec le pied un tableau de sons, de mots et de chiffres. Une caméra repère la case pointée. La détection n'est pas parfaite : il arrive qu'une case VOISINE (à gauche, à droite, au-dessus ou au-dessous) soit relevée à la place de la bonne, qu'une case soit relevée deux fois, qu'une case manque, ou qu'une case parasite apparaisse quand le pied traverse le tableau.

Le tableau, ligne par ligne (deux cases l'une au-dessus de l'autre ou côte à côte sont voisines) :
  non | est-ce que | ça va | il y a | oui
  p t k r f s ch n        (n est au-dessus de gn, lui-même au-dessus de m ; à droite : pardon)
  b d g l v z j  gn/m
  vous il je tu elle nous
  e u a o é i
  oe ou an on è in
  ieu ui oi ill oin un ien
  pourquoi | quand | où | comment | combien
Colonne de gauche (de haut en bas) : s'il vous plaît, merci, tu as compris ? — colonne de droite : pardon, salut, au revoir.
Tout à gauche, une colonne de chiffres : 0 1 2 3 4 5 6 7 8 9.

- Les SONS sont phonétiques : "k" vaut aussi "qu"/"c dur", "s" vaut aussi "c doux"/"ç", "g" vaut "gu", "j" vaut "ge", "f" vaut "ph", "é" et "è" sont souvent confondus, "e" peut être muet.
- Les MOTS entiers sont entre crochets.
- Les CHIFFRES se suivent pour former un nombre (4 puis 0 = 40).

Il écrit phonétiquement, sans espace : les sons se suivent pour former des mots. Exemples : "j e v eu m an j é" = "je veux manger" ; "l a r é z on n ui t a l a m o r a l" = "la raison nuit à la morale" ; "an m é m t an" = "en même temps". Il n'y a pas de séparateur entre les mots : à toi de découper. Si un mot entier (entre crochets) n'a aucun sens dans la phrase, c'est probablement une case parasite ou la case voisine : corrige ou ignore.

On te donne la suite de cases relevées, dans l'ordre. Réponds UNIQUEMENT avec un objet JSON de la forme :
{"phrase": "la phrase la plus probable en bon français", "alternatives": ["autre lecture possible", "..."]}
Donne 0 à 3 alternatives, courtes. Pas de texte autour du JSON.`;

  // Adresse du relais Cloudflare (garde la clé à l'abri). Vide = clé saisie sur l'appareil.
  const RELAY_DEFAULT = 'https://tableau-relais.achacheben.workers.dev';
  function getRelay() { try { return (localStorage.getItem('aac_relay') || RELAY_DEFAULT || '').trim(); } catch (e) { return RELAY_DEFAULT; } }
  function setRelay(u) { try { localStorage.setItem('aac_relay', (u || '').trim()); } catch (e) { } }
  /** L'IA est utilisable : soit un relais, soit une clé sur l'appareil. */
  function hasAccess() { return !!(getRelay() || getKey()); }
  function getKey() { try { return localStorage.getItem('aac_api_key') || ''; } catch (e) { return ''; } }
  function setKey(k) { try { localStorage.setItem('aac_api_key', k || ''); } catch (e) { } }

  /** Lecture "brute" sans IA : sons collés, mots séparés par des espaces. */
  function naive(items) {
    let out = '';
    for (const it of items) {
      if (it.kind === 'sound' || it.kind === 'digit') out += it.value;
      else out += (out && !out.endsWith(' ') ? ' ' : '') + it.value + ' ';
    }
    return out.trim();
  }

  function post(key, body, beta) {
    const relay = getRelay();
    if (relay) return fetch(relay, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, beta ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}), body: JSON.stringify(body) });
    return fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      }, beta ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
      body: JSON.stringify(body)
    });
  }
  async function errText(res) {
    let msg = `Erreur ${res.status}`;
    if (res.status === 401) msg += ' : clé API refusée (vérifiez qu\'elle est complète, sans espace)';
    else if (res.status === 402 || res.status === 429) msg += ' : crédit épuisé ou trop de demandes';
    try { const e = await res.json(); if (e.error && e.error.message) msg += ' — ' + e.error.message; } catch (_) { }
    return msg;
  }
  /** Vérifie la clé avec une toute petite demande. Renvoie { ok, message }. */
  async function testKey(k) {
    k = (k || getKey()).trim();
    if (!k && !getRelay()) return { ok: false, message: 'Aucune clé saisie.' };
    try {
      let res = await post(k, { model: 'claude-haiku-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'Réponds : ok' }] }, false);
      if (res.status === 400 || res.status === 404) res = await post(k, { model: 'claude-sonnet-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'Réponds : ok' }] }, false);
      if (res.ok) return { ok: true, message: '✔ Clé valide : l\'IA répond.' };
      return { ok: false, message: await errText(res) };
    } catch (e) { return { ok: false, message: 'Pas de connexion à l\'IA (' + e.message + '). Vérifiez Internet.' }; }
  }

  /** Reconstitution par l'IA. Renvoie { phrase, alternatives }. */
  async function reconstruct(items, opt) {
    // L'IA est TOUJOURS appelée (jamais de raccourci) ; les phrases déjà corrigées ou reconstituées lui servent d'exemples.
    const key = getKey();
    if (!key && !getRelay()) throw new Error('Aucune clé API. Ouvrez les réglages pour la saisir.');
    const fmt = list => list.map(it => (it.kind === 'sound' || it.kind === 'digit') ? it.value : `[${it.value}]`).join(' ');
    const seq = fmt(items);
    // Exemples appris (corrections faites à la main) : montrent à l'IA
    // la façon d'écrire de la personne.
    let system = SYSTEM;
    const ex = (window.Learn ? Learn.examplesForIA(40) : []);
    if (ex.length) {
      system += '\n\nVoici des phrases réelles de cette personne, avec la suite de cases pointées et la phrase correcte (confirmée par un proche). Imite sa façon d\'écrire, ses raccourcis et ses habitudes :\n' +
        ex.map(e => `- ${e.labels.join(' ')}  →  ${e.phrase}`).join('\n');
    }
    const messages = [{ role: 'user', content: `Cases pointées (les mots entiers sont entre crochets) : ${seq}` }];
    // Mode rapide : seulement la phrase (pas d'alternatives), consigne mise en cache côté IA pour répondre plus vite
    if (opt && opt.live) system += '\n\nMODE RAPIDE : réponds au plus court, sans alternative : {"phrase": "..."}';
    const sys = [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }];
    let res;
    if (opt && opt.live) {
      // En direct : modèle rapide, réponse en 1 à 2 secondes
      res = await post(key, { model: 'claude-haiku-5-5', max_tokens: 200, thinking: { type: 'disabled' }, system: sys, messages }, false);
      if (res.status === 400 || res.status === 404) res = await post(key, { model: 'claude-sonnet-5-5', max_tokens: 200, system, messages }, false);
    } else {
      // 1re tentative : modèle le plus fort ; si l'API la refuse (réglage inconnu, modèle absent),
      // 2e tentative toute simple avec un modèle courant : l'IA marche ainsi dans tous les cas.
      res = await post(key, { model: 'claude-opus-5', max_tokens: 400, output_config: { effort: 'low' }, fallbacks: 'default', system, messages }, true);
      if (res.status === 400 || res.status === 404) res = await post(key, { model: 'claude-sonnet-5-5', max_tokens: 400, system, messages }, false);
    }
    if (!res.ok) throw new Error(await errText(res));
    const data = await res.json();
    if (data.stop_reason === 'refusal') throw new Error("L'IA n'a pas pu répondre à cette demande.");
    return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  }

  /** Reconstitution par l'IA. Renvoie { phrase, alternatives }. */
  async function reconstruct(items) {
    // Suite de cases déjà corrigée une fois → on connaît la réponse
    const known = window.Learn ? Learn.knownPhrase(items) : null;
    if (known) return { phrase: known, alternatives: [], fromMemory: true };
    const fmt = list => list.map(it => it.kind === 'sound' ? it.value : `[${it.value}]`).join(' ');
    const seq = fmt(items);
    // Exemples appris (corrections faites à la main) : montrent à l'IA
    // la façon d'écrire de la personne.
    let system = SYSTEM;
    const ex = (window.Learn ? Learn.examplesForIA(40) : []);
    if (ex.length) {
      system += '\n\nVoici des phrases réelles de cette personne, avec la suite de cases pointées et la phrase correcte (confirmée par un proche). Imite sa façon d\'écrire, ses raccourcis et ses habitudes :\n' +
        ex.map(e => `- ${e.labels.join(' ')}  →  ${e.phrase}`).join('\n');
    }
    const text = await call(system, `Cases pointées (les mots entiers sont entre crochets) : ${seq}`, 400);
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('Réponse IA inattendue.');
    const obj = JSON.parse(m[0]);
    const phrase = String(obj.phrase || '').trim();
    if (window.Learn && phrase) Learn.remember(items, phrase);        // on garde toutes les phrases reconstituées
    return { phrase, alternatives: Array.isArray(obj.alternatives) ? obj.alternatives.map(String) : [] };
  }

  return { getKey, setKey, getRelay, setRelay, hasAccess, naive, reconstruct, testKey };
})();
