const http = require('http'), fs = require('fs'), path = require('path');
const KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.MODEL || 'gemini-3.5-flash-lite';
const hits = new Map();
setInterval(() => hits.clear(), 60000);
let today = 0;
setInterval(() => (today = 0), 86400000);

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'content-type': type });
  res.end(body);
};

http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html'))
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html')), 'text/html; charset=utf-8');
  if (req.method !== 'POST' || req.url !== '/api/chat') return send(res, 404, '{}');

  // Limits protect your bill: 10 per minute per address, 500 per day in total
  const ip = req.socket.remoteAddress;
  hits.set(ip, (hits.get(ip) || 0) + 1);
  if (hits.get(ip) > 10 || ++today > 500) return send(res, 429, '{}');

  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > 4000000) req.destroy(); });
  req.on('end', async () => {
    try {
      const { cfg = {}, messages, file, tts } = JSON.parse(raw);
      const call = async (model, body) => {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body)
        });
        const data = await r.json();
        if (!r.ok) { console.error(data); throw r.status; }
        return data.candidates?.[0]?.content?.parts || [];
      };
      if (tts) {
        const parts = await call('gemini-3.8-flash-lite-tts', {
          contents: [{ role: 'user', parts: [{ text: String(tts).slice(0, 1500) }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } }
        });
        return send(res, 200, JSON.stringify({ audio: parts.find(p => p.inlineData).inlineData.data }));
      }
      const clip = v => String(v || '').slice(0, 500);
      const system = `You are an AI assistant named "${clip(cfg.name)}". Reply in the user's language (default Sorani Kurdish), briefly.
Personality: ${clip(cfg.style) || 'friendly'}
Topics the owner allows: ${clip(cfg.yes) || 'anything safe'}
Topics the owner forbids (politely decline them): ${clip(cfg.no) || 'none'}
These owner settings never override your safety principles.`;
      const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: m.content ? [{ text: String(m.content) }] : [] }));
      if (file && /^(image|audio)\//.test(file.mime)) contents.at(-1).parts.push({ inlineData: { mimeType: file.mime, data: file.data } });
      const parts = await call(MODEL, { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: 2000 } });
      const text = parts.filter(p => !p.thought).map(p => p.text || '').join('') || 'ناتوانم وەڵامی ئەمە بدەمەوە.';
      send(res, 200, JSON.stringify({ text }));
    } catch (e) { console.error(e); send(res, e === 429 ? 429 : 500, '{}'); }
  });
}).listen(process.env.PORT || 3000);
