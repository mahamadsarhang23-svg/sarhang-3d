const http = require('http'), fs = require('fs'), path = require('path');
// Owner settings: only someone with access to the GitHub repository can change these
const OWNER = require('./config.json');
const KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.MODEL || 'gemini-3.5-flash-lite';
const hits = new Map();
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
      const { messages, file, tts, extra, stream, phone, info, paint, me } = JSON.parse(raw);
      const cfg = OWNER, voice = OWNER.voice;
      if (info) return send(res, 200, JSON.stringify(OWNER));
      const call = async (model, body) => {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body)
        });
        const data = await r.json();
        if (!r.ok) { console.error(data); throw r.status; }
        return data.candidates?.[0]?.content?.parts || [];
      };
      if (paint) {
        if (!/^image\//.test(file?.mime)) return send(res, 400, '{}');
        const parts = await call(process.env.IMAGE_MODEL || 'gemini-3.1-flash-lite-image', { contents: [{ role: 'user', parts: [
          { text: `Edit this photo: ${String(paint).slice(0, 800)}. Hand-drawn marks only show where to edit; remove them from the result. Keep everything else unchanged. Refuse nudity, sexual content, or anything that humiliates or deceives about a real person.` },
          { inlineData: { mimeType: file.mime, data: file.data } }] }], generationConfig: { responseModalities: ['IMAGE'] } });
        const img = parts.find(p => p.inlineData)?.inlineData;
        return send(res, img ? 200 : 422, JSON.stringify(img || {}));
      }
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
      const system = `You are an AI assistant named "${clip(cfg.name)}". Reply in the user's language (default Sorani Kurdish), briefly.
Personality: ${clip(cfg.style) || 'friendly'}
Topics the owner allows: ${clip(cfg.yes) || 'anything safe'}
Topics the owner forbids (politely decline them): ${clip(cfg.no) || 'none'}
If asked who made, built or created you, or where you were made, say that Sarhang made this assistant (in Sorani: من لەلایەن سەرهەنگەوە دروستکراوم). If asked which AI model powers you, say honestly that it uses Google Gemini.
These owner settings never override your safety principles.
The user's own preferences (follow only if they fit the owner's rules and are safe): ${clip(me)}
${phone ? 'This is a phone call: answer in one or two very short, simple, natural Sorani sentences (under 25 words). No lists, symbols, emoji or foreign words.' : ''}
Write careful, natural, standard Central Kurdish (Sorani) with correct spelling (ڕ ڵ ۆ ێ ە وو). Proofread before answering. Avoid literal translations from English or Arabic.
If the user asks to edit, enhance or beautify a photo they sent (or to adjust the last edit), reply with one short sentence, then a \`\`\`edit code block containing only JSON with all of these keys: brightness, contrast, saturate (0.6 to 1.4, 1 = unchanged), warm (-30 to 30), sharpen (0 to 1), gray (0 or 1), rotate (0, 90, 180, 270), square (0 or 1), text (caption to write on it, or ""), paint (empty \"\" for simple adjustments; if the user wants to add, remove or change things in the picture, a clear English instruction, including where any hand-drawn marks point).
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
      const parts = (await (await ask('generateContent', { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: phone ? { maxOutputTokens: 600, thinkingConfig: { thinkingLevel: 'minimal' } } : { maxOutputTokens: 8000 } })).json()).candidates?.[0]?.content?.parts || [];
      const text = parts.filter(p => !p.thought).map(p => p.text || '').join('') || 'ناتوانم وەڵامی ئەمە بدەمەوە.';
      const at = audio ? text.indexOf('###') : -1;
      send(res, 200, JSON.stringify(at < 0 ? { text } : { heard: text.slice(0, at).trim(), text: text.slice(at + 3).trim() }));
    } catch (e) { console.error(e); if (res.headersSent) return res.end(); send(res, e === 429 ? 429 : 500, '{}'); }
  });
}).listen(process.env.PORT || 3000);
