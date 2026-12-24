// ═══════════════════════════════════════════════════════════════
// Relais Cloudflare : garde la clé Anthropic à l'abri.
// L'appli envoie ses demandes ici ; le relais ajoute la clé (secret
// ANTHROPIC_KEY, rangé dans Cloudflare) puis les transmet à l'IA.
// ═══════════════════════════════════════════════════════════════
const AUTORISES = ['https://achacheben-jpg.github.io'];            // sites autorisés à utiliser le relais
const MODELES = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5'];
const MAX_TOKENS = 600;

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, anthropic-beta',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (!AUTORISES.includes(origin)) return new Response('Site non autorisé', { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== 'POST') return new Response('POST seulement', { status: 405, headers: cors(origin) });
    if (!env.ANTHROPIC_KEY) return new Response('Clé non configurée dans le relais', { status: 500, headers: cors(origin) });

    let body;
    try { body = await request.json(); } catch (e) { return new Response('Demande illisible', { status: 400, headers: cors(origin) }); }
    if (!MODELES.includes(body.model)) return new Response('Modèle non autorisé', { status: 400, headers: cors(origin) });
    if (!(body.max_tokens <= MAX_TOKENS)) body.max_tokens = MAX_TOKENS;

    const headers = {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_KEY,
      'anthropic-version': '2023-06-01'
    };
    const beta = request.headers.get('anthropic-beta');
    if (beta) headers['anthropic-beta'] = beta;

    const rep = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body) });
    return new Response(rep.body, { status: rep.status, headers: Object.assign({ 'Content-Type': 'application/json' }, cors(origin)) });
  }
};
