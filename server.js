'use strict';
const path = require('node:path');
const express = require('express');
const { analyse } = require('./src/analyze');
const render = require('./src/render');

const app = express();
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ ok: true, rendering: render.available() }));

app.post('/api/analyse', async (req, res) => {
  const started = Date.now();
  try {
    const report = await analyse(req.body?.url, { renderJs: req.body?.render !== false });
    report.durationMs = Date.now() - started;
    res.json(report);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message || 'Analysis failed' });
  }
});

// On Vercel the platform imports the app; locally we listen on a port.
if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const server = app.listen(PORT, () => {
    console.log(`Optimisation Reporter running at http://localhost:${PORT}`);
    console.log(render.available() ? 'JavaScript rendering: enabled (Playwright found)' : 'JavaScript rendering: disabled (run "npm run setup:render" to enable)');
  });
  const shutdown = async () => { await render.close(); server.close(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = app;
