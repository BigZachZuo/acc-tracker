import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  analyzeLapScreenshot,
  extractImagePayload,
  mapGeminiError,
} from './server/gemini.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json({ limit: '20mb' }));

app.post('/api/analyze-lap', async (req, res) => {
  try {
    const extracted = extractImagePayload(req.body);
    if (!extracted) {
      res.status(400).json({
        error: '请上传有效的图片文件。',
        rawError: 'Invalid image payload',
      });
      return;
    }

    const result = await analyzeLapScreenshot(extracted.base64Data, extracted.mimeType);
    res.json(result);
  } catch (err: unknown) {
    console.error('AI Analysis Failed:', err);
    const { status, error, rawError } = mapGeminiError(err);
    res.status(status).json({ error, rawError });
  }
});

const distPath = path.resolve(__dirname, 'dist');
const isDev =
  process.argv.includes('--dev') ||
  process.env.NODE_ENV === 'development' ||
  (process.env.NODE_ENV !== 'production' && !fs.existsSync(path.join(distPath, 'index.html')));

if (isDev) {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
} else {
  app.use(express.static(distPath));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api')) {
      res.sendFile(path.join(distPath, 'index.html'));
      return;
    }
    next();
  });
}

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => {
  console.log(`Server listening on http://0.0.0.0:${port}`);
});
