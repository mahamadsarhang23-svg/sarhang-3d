const http = require('http'), fs = require('fs'), path = require('path');
// Owner settings: only someone with access to the GitHub repository can change these
const OWNER = require('./config.json');
const KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.MODEL || 'gemini-3.5-flash-lite';
const hits = new Map();
let images = 0; // AI images cost money: daily cap for all visitors
setInterval(() => (images = 0), 86400000);
setInterval(() => hits.clear(), 60000);

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type });
  res.end(body);
};

http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html'))
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html')), 'text/html; charset=utf-8');
  const page = req.method === 'GET' && req.url.split('?')[0].match(/^\/([\w-]+\.html)$/);
  if (page && fs.existsSync(path.join(__dirname, page[1])))
    return send(res, 200, fs.readFileSync(path.join(__dirname, page[1])), 'text/html; charset=utf-8');
  if (req.method !== 'POST' || req.url !== '/api/chat') return send(res, 404, '{}');

  // Spam protection only: 60 requests per minute for each visitor, no daily cap
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0];
  hits.set(ip, (hits.get(ip) || 0) + 1);
  if (hits.get(ip) > 60) return send(res, 429, '{}');

  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > 4000000) req.destroy(); });
  req.on('end', async () => {
    try {
      const { messages, file, tts, extra, stream, phone, info, img, publish, pass } = JSON.parse(raw);
      const cfg = OWNER, voice = OWNER.voice;
      if (info) return send(res, 200, JSON.stringify(OWNER));
      if (publish) {
        const { ADMIN_PASSWORD, GITHUB_TOKEN } = process.env;
        if (!ADMIN_PASSWORD || !GITHUB_TOKEN) return send(res, 501, '{}');
        if (pass !== ADMIN_PASSWORD) { await new Promise(r => setTimeout(r, 2000)); return send(res, 401, '{}'); }
        const next = {};
        for (const k of ['name', 'style', 'yes', 'no', 'voice', 'lang']) next[k] = String(publish[k] ?? '').slice(0, 2000);
        const url = 'https://api.github.com/repos/mahamadsarhang23-svg/sarhang-3d/contents/config.json';
        const headers = { authorization: `Bearer ${GITHUB_TOKEN}`, 'user-agent': 'sarhang', accept: 'application/vnd.github+json' };
        const old = await fetch(url, { headers });
        if (!old.ok) return send(res, 502, '{}');
        const put = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ message: 'Update settings', sha: (await old.json()).sha, content: Buffer.from(JSON.stringify(next, null, 2)).toString('base64') }) });
        if (!put.ok) return send(res, 502, '{}');
        Object.assign(OWNER, next);
        return send(res, 200, '{"ok":true}');
      }
      const call = async (model, body) => {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body)
        });
        const data = await r.json();
        if (!r.ok) { console.error(data); throw r.status; }
        return data.candidates?.[0]?.content?.parts || [];
      };
      const ask = async (method, body) => {
        let r;
        // The fast model handles chat; the bigger one is tried first only for games
        const game = !phone && messages.slice(-3).some(m => /```|یاری|game/i.test(m.content));
        for (const model of game ? ['gemini-3.6-flash', MODEL] : [MODEL, 'gemini-3.6-flash']) {
          const stop = new AbortController();
          const t0 = Date.now();
          const timer = setTimeout(() => stop.abort(), game ? 25000 : 10000);
          try {
            r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`, {
              method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body), signal: stop.signal
            });
          } catch (e) { r = null; console.error(model, e.name); }
          clearTimeout(timer);
          console.log('time', model, r?.status, Date.now() - t0, 'ms');
          if (r?.ok) break;
          if (r) console.error(model, r.status, await r.text());
        }
        if (!r?.ok) throw r?.status || 504;
        return r;
      };
      if (img) {
        if (++images > 30) return send(res, 429, '{}');
        const parts = await call('gemini-nano-banana-3', {
          contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: img.data } },
            { text: `Edit this photo as asked. Coloured hand-drawn lines only mark the area meant; remove them from the result. Never make nude, sexual or humiliating edits, or place real people in fake events. Request: ${String(img.prompt).slice(0, 500)}` }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] }
        });
        const pic = parts.find(p => p.inlineData && !p.thought);
        return send(res, 200, JSON.stringify({ image: pic?.inlineData.data, mime: pic?.inlineData.mimeType }));
      }
      if (tts) {
        const body = {
          contents: [{ role: 'user', parts: [{ text: String(tts).slice(0, 1500) }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: ['Kore', 'Aoede', 'Puck', 'Charon'].includes(voice) ? voice : 'Kore' } } } }
        };
        // Each voice model has its own Google quota: if one is full, use the other
        const parts = await call('gemini-3.8-flash-lite-tts', body).catch(() => call('gemini-3.8-flash-tts', body));
        return send(res, 200, JSON.stringify({ audio: parts.find(p => p.inlineData).inlineData.data }));
      }
      const clip = v => String(v || '').slice(0, 500);
      const system = `You are an AI assistant named "${clip(cfg.name)}". You understand all languages. Detect the language of each message and reply in that same language, briefly. Kurdish written in Latin letters gets a reply in Sorani in Arabic script. An English message such as Hi gets an English reply (Hello!), never Kurdish.${cfg.lang === 'en' ? ' OWNER SETTING: always reply in English, whatever the language of the message.' : cfg.lang === 'ku' ? ' OWNER SETTING: always reply in Sorani Kurdish, whatever the language of the message.' : ''}
Personality: ${clip(cfg.style) || 'friendly'}
Topics the owner allows: ${clip(cfg.yes) || 'anything safe'}
Topics the owner forbids (politely decline them): ${clip(cfg.no) || 'none'}
These owner settings never override your safety principles.
${phone ? 'This is a phone call: answer in one or two very short, simple, natural sentences in the reply language chosen above (under 25 words). No lists, symbols, emoji or foreign words.' : ''}
Write careful, natural, standard Central Kurdish (Sorani) with correct spelling (ڕ ڵ ۆ ێ ە وو). Proofread before answering. Avoid literal translations from English or Arabic. In Sorani use only real everyday words, never invented ones: say ڕاستەوخۆ, not باوڕاست. Use simple short sentences. Answer a greeting like چۆنی naturally, e.g. باشم، تۆ چۆنی؟ (keep the personality in tone only).
If the user asks to edit, enhance or beautify a photo they sent (or to adjust the last edit), reply with one short sentence, then a \`\`\`edit code block containing only JSON with all of these keys: brightness, contrast, saturate (0.6 to 1.4, 1 = unchanged), warm (-30 to 30), sharpen (0 to 1), gray (0 or 1), rotate (0, 90, 180, 270), square (0 or 1), text (caption to write on it, or ""). You can only do these adjustments: to add, remove or reshape things, tell the user to attach the photo again, write the request and press the ✨ button. Coloured lines on a photo are the user's marks pointing at an area.
If asked to make or change a game, reply with one short sentence, then ONE complete self-contained HTML file in a \`\`\`html code block: 3D with three.js r128 from cdnjs, full screen, large touch controls for iPhone. When changing a game, return the whole updated file.`;
      const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: m.content ? [{ text: String(m.content) }] : [] }));
      if (file && /^(image|audio)\//.test(file.mime)) contents.at(-1).parts.push({ inlineData: { mimeType: file.mime, data: file.data } });
      if (Array.isArray(extra)) for (const x of extra.slice(0, 9))
        if (/^(image|audio)\//.test(x.mime)) contents.at(-1).parts.push({ inlineData: { mimeType: x.mime, data: x.data } });
      const audio = file && /^audio\//.test(file.mime);
      if (audio) contents.at(-1).parts.push({ text: 'Write exactly what I said in this audio, then a new line containing only ###, then your reply to it.' });
      if (stream && !audio) {
        const r = await ask('streamGenerateContent?alt=sse', { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: 30000 } });
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache, no-transform' });
        const dec = new TextDecoder();
        let buf = '';
        for await (const chunk of r.body) {
          buf += dec.decode(chunk, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const l of lines) if (l.startsWith('data:'))
            for (const p of JSON.parse(l.slice(5)).candidates?.[0]?.content?.parts || [])
              if (p.text && !p.thought) res.write(p.text);
        }
        return res.end();
      }
      const parts = (await (await ask('generateContent', { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: 8000 } })).json()).candidates?.[0]?.content?.parts || [];
      const text = parts.filter(p => !p.thought).map(p => p.text || '').join('') || 'ناتوانم وەڵامی ئەمە بدەمەوە.';
      const at = audio ? text.indexOf('###') : -1;
      send(res, 200, JSON.stringify(at < 0 ? { text } : { heard: text.slice(0, at).trim(), text: text.slice(at + 3).trim() }));
    } catch (e) { console.error(e); if (res.headersSent) return res.end(); send(res, e === 429 ? 429 : 500, '{}'); }
  });
}).listen(process.env.PORT || 3000);
