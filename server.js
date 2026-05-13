const express = require('express');
const path = require('path');
const https = require('https');
const fs = require('fs');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Claude API proxy ───────────────────────────────────
app.post('/api/claude', async (req, res) => {
  try {
    const { system, userMessage, apiKey } = req.body;
    const key = apiKey || process.env.ANTHROPIC_API_KEY;
    if (!key) return res.status(400).json({ error: 'No API key provided. Click ⚙️ API Settings in the widget.' });

    const client = new Anthropic({ apiKey: key });
    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userMessage }]
    });
    res.json({ content: message.content[0].text });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Unknown error' });
  }
});

// ── Granola helpers ────────────────────────────────────
const GRANOLA_SUPABASE = path.join(
  process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'),
  'Granola', 'supabase.json'
);

function getGranolaToken() {
  try {
    const raw = JSON.parse(fs.readFileSync(GRANOLA_SUPABASE, 'utf8'));
    const tokens = JSON.parse(raw.workos_tokens);
    const expiresAt = tokens.obtained_at + (tokens.expires_in - 60) * 1000;
    if (Date.now() > expiresAt) return { error: 'Granola session expired — please reopen Granola to refresh it.' };
    return { token: tokens.access_token };
  } catch (e) {
    return { error: 'Could not read Granola credentials. Make sure Granola is installed and you are signed in.' };
  }
}

function granolaPost(apiPath, body, token) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const opts = {
      hostname: 'api.granola.ai',
      path: apiPath,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };
    const req = https.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch (e) { reject(new Error('Invalid JSON from Granola API')); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// ── GET /api/granola/search?q=CompanyName ──────────────
app.get('/api/granola/search', async (req, res) => {
  const { token, error } = getGranolaToken();
  if (error) return res.status(401).json({ error });

  const query = (req.query.q || '').toLowerCase().trim();

  try {
    const { status, body } = await granolaPost('/v1/get-documents', { limit: 100 }, token);
    if (status !== 200) return res.status(status).json({ error: 'Granola API error: ' + JSON.stringify(body) });

    const docs = Array.isArray(body) ? body : Object.values(body);

    // Filter: company name appears in the meeting title
    const matches = (query
      ? docs.filter(d => d.title && d.title.toLowerCase().includes(query) && !d.was_trashed)
      : docs.filter(d => !d.was_trashed).slice(0, 10)
    )
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 10)
      .map(d => ({
        id: d.id,
        title: d.title || 'Untitled Meeting',
        date: d.created_at,
        preview: (d.notes_markdown || '').replace(/\n+/g, ' ').substring(0, 120),
        hasNotes: !!(d.notes_markdown && d.notes_markdown.trim().length > 20)
      }));

    res.json({ meetings: matches });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/granola/document/:id ──────────────────────
app.get('/api/granola/document/:id', async (req, res) => {
  const { token, error } = getGranolaToken();
  if (error) return res.status(401).json({ error });

  try {
    const { status, body } = await granolaPost('/v1/get-documents', { limit: 100 }, token);
    if (status !== 200) return res.status(status).json({ error: 'Granola API error' });

    const docs = Array.isArray(body) ? body : Object.values(body);
    const doc = docs.find(d => d.id === req.params.id);
    if (!doc) return res.status(404).json({ error: 'Meeting not found' });

    res.json({
      id: doc.id,
      title: doc.title || 'Untitled Meeting',
      date: doc.created_at,
      notes: doc.notes_markdown || '',
      summary: doc.summary || ''
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n  Incode Sales Assistant → http://localhost:${PORT}\n`);
});
