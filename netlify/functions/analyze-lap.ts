import {
  analyzeLapScreenshot,
  extractImagePayload,
  mapGeminiError,
} from '../../server/gemini.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method Not Allowed' }, 405);
  }

  try {
    const body = await req.json().catch(() => null);
    const extracted = extractImagePayload(body);

    if (!extracted) {
      return jsonResponse(
        {
          error: '请上传有效的图片文件。',
          rawError: 'Invalid image payload',
        },
        400
      );
    }

    const result = await analyzeLapScreenshot(extracted.base64Data, extracted.mimeType);
    return jsonResponse(result, 200);
  } catch (err: unknown) {
    console.error('AI Analysis Failed:', err);
    const { status, error, rawError } = mapGeminiError(err);
    return jsonResponse({ error, rawError }, status);
  }
};
