import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import { CARS, TRACKS } from '../constants.ts';

let cachedAi: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
  if (!apiKey) {
    throw new Error('MISSING_API_KEY: Server Gemini API key is not configured.');
  }

  if (!cachedAi || cachedApiKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }

  return cachedAi;
}

export interface LapAnalysisResult {
  isValid: boolean;
  reasoning?: string;
  allLapTimesFound?: string[];
  rawLapTime?: string;
  minutes?: number;
  seconds?: number;
  milliseconds?: string;
  carId?: string;
  trackId?: string;
  trackTemp?: number;
}

export function extractImagePayload(
  body: unknown
): { base64Data: string; mimeType: string } | null {
  if (!body || typeof body !== 'object') {
    return null;
  }

  const record = body as Record<string, unknown>;
  let base64Data = typeof record.base64Data === 'string' ? record.base64Data : '';
  let mimeType = typeof record.mimeType === 'string' ? record.mimeType : '';

  if (typeof record.image === 'string' && record.image.includes(',')) {
    const [header, dataPart] = record.image.split(',');
    base64Data = dataPart || '';
    const mimeMatch = header.match(/^data:([^;]+);base64$/i);
    if (mimeMatch) {
      mimeType = mimeMatch[1];
    }
  }

  if (!base64Data || !mimeType || !mimeType.startsWith('image/')) {
    return null;
  }

  return { base64Data, mimeType };
}

export function mapGeminiError(err: unknown): {
  status: number;
  error: string;
  rawError: string;
} {
  const errObj = err as { message?: string; status?: number };
  const errorStr = errObj?.message || JSON.stringify(err) || 'Unknown error';

  let status = 500;
  let friendlyError = 'AI 识别失败，请稍后重试。';

  if (errorStr.includes('MISSING_API_KEY')) {
    status = 500;
    friendlyError = 'AI 服务尚未配置，请联系管理员检查服务端配置。';
  } else if (errorStr.includes('Project quota tier unavailable')) {
    status = 429;
    friendlyError = '服务端 AI 配额受限，请稍后再试或联系管理员。';
  } else if (errorStr.includes('403') || errorStr.includes('PERMISSION_DENIED')) {
    status = 403;
    friendlyError = 'AI 服务权限不足 (403)，请联系管理员检查服务端配置。';
  } else if (
    errorStr.includes('429') ||
    errorStr.includes('RESOURCE_EXHAUSTED') ||
    errorStr.includes('quota')
  ) {
    status = 429;
    friendlyError = 'API 配额已耗尽 (429)，请稍后再试。';
  } else if (errorStr.includes('503') || errorStr.includes('overloaded')) {
    status = 503;
    friendlyError = 'AI 服务繁忙 (503)，正在重试但仍未恢复，请稍后再试。';
  } else if (
    errorStr.includes('API_KEY_INVALID') ||
    errorStr.includes('API key') ||
    errorStr.includes('400')
  ) {
    status = 400;
    friendlyError = 'AI 服务配置或请求无效 (400)。';
  } else if (errorStr.includes('404') || errorStr.includes('NOT_FOUND')) {
    status = 404;
    friendlyError = '模型不可用 (404)，请联系管理员检查服务端模型配置。';
  } else if (errorStr.includes('SAFETY')) {
    status = 422;
    friendlyError = '图片可能包含敏感内容被拦截，请尝试其他截图。';
  } else if (errorStr.includes('INVALID_JSON') || errorStr.includes('EMPTY_RESPONSE')) {
    status = 502;
    friendlyError = 'AI 返回结果格式异常，请重试。';
  }

  return { status, error: friendlyError, rawError: errorStr };
}

export async function analyzeLapScreenshot(
  base64Data: string,
  mimeType: string
): Promise<LapAnalysisResult> {
  const ai = getGeminiClient();

  const carIds = CARS.map((c) => c.id);
  const trackIds = TRACKS.map((t) => t.id);

  const carListContext = CARS.map((c) => `ID: "${c.id}", Name: "${c.brand} ${c.name}"`).join('\n');
  const trackListContext = TRACKS.map((t) => `ID: "${t.id}", Name: "${t.name}"`).join('\n');

  const prompt = `
        Analyze this Assetto Corsa Competizione screenshot.
        
        Tasks:
        1. **Fastest Lap**: Identify the FASTEST (lowest) valid lap time.
           - CRITICAL: Scan the ENTIRE image. Do NOT stop at the first row.
           - SCENARIO A (List/Leaderboard): The list is NOT always sorted. You MUST compare ALL valid times found.
           - SCENARIO B (Single Lap/HUD): If only one valid lap time is visible, use that time.
           - SCENARIO C (Pattern Match): Look for "M:SS.mmm" (e.g. "1:45.123").
           - SCENARIO E (Driver Stats): On "Driver Stats" pages, the rightmost column contains lap times. Check EVERY row.
           - List ALL valid times found in the \`allLapTimesFound\` field.
           - Compare them numerically and select the ABSOLUTE LOWEST value.
           - Ignore invalid laps (red text, '--:--', or marked with 'Invalid', 'C', '*').
           - STRICT FORMAT: "Minutes:Seconds.Milliseconds" (e.g., 2:24.123 or 01:31.110).
           - The number BEFORE the colon (:) is MINUTES.
           - The number AFTER the colon (:) is SECONDS.
           - The number AFTER the dot (.) is MILLISECONDS (must be 3 digits).
           - WARNING: Do NOT swap Minutes and Seconds. 
           - MILLISECONDS: Return as a STRING to preserve leading zeros (e.g. "097" for .097).
        2. **Car**: Identify the Car Model for the FASTEST lap.
           - Ensure the car matches the row where the fastest lap was found.
        3. **Track**: Identify the Track Name. Match to the provided Track List.
           - Look in UI headers, loading screens, or track map overlays.
        4. **Conditions**: Identify Track Temperature (e.g., "Track: 24°C").

        VALIDATION RULES:
        - If a valid lap time is found, set "isValid" to true.
        - If Car or Track cannot be identified (e.g. HUD doesn't show them), return null for those fields but KEEP "isValid" as true.
        - Only return "isValid": false if NO valid lap time can be found or the image is clearly not from ACC.
        - REASONING: You MUST populate the "reasoning" field. Explain which times you saw and why you picked the winner.

        Lists:
        [CARS]
        ${carListContext}

        [TRACKS]
        ${trackListContext}
      `;

  let response;
  let attempt = 0;
  const maxAttempts = 3;

  while (attempt < maxAttempts) {
    try {
      response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType, data: base64Data } },
              { text: prompt },
            ],
          },
        ],
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              isValid: {
                type: Type.BOOLEAN,
                description: 'True if image contains valid ACC lap time data',
              },
              reasoning: {
                type: Type.STRING,
                description: 'Explain step-by-step how the fastest lap was selected. List the times compared.',
              },
              allLapTimesFound: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "List of all valid lap times found in the image (e.g. ['2:15.123', '2:14.567'])",
              },
              rawLapTime: {
                type: Type.STRING,
                description: "The exact string of the fastest lap time found (e.g. '2:14.567')",
              },
              minutes: { type: Type.INTEGER },
              seconds: { type: Type.INTEGER },
              milliseconds: {
                type: Type.STRING,
                description: "The milliseconds part as a STRING (e.g. '097', '123'). Must be 3 digits.",
              },
              carId: { type: Type.STRING, enum: carIds, description: 'ID from Car List' },
              trackId: { type: Type.STRING, enum: trackIds, description: 'ID from Track List' },
              trackTemp: { type: Type.INTEGER },
            },
            required: ['isValid'],
          },
        },
      });
      break;
    } catch (err: unknown) {
      const errObj = err as { message?: string; status?: number };
      const message = errObj?.message || '';
      const isOverloaded =
        message.includes('503') || message.includes('overloaded') || errObj?.status === 503;
      const isQuotaExhausted =
        message.includes('429') ||
        message.includes('quota') ||
        message.includes('exhausted') ||
        message.includes('RESOURCE_EXHAUSTED') ||
        errObj?.status === 429;

      if ((isOverloaded || isQuotaExhausted) && attempt < maxAttempts - 1) {
        attempt++;
        console.warn(`Gemini API error. Retrying (Attempt ${attempt}/${maxAttempts})...`);
        await new Promise((resolve) => setTimeout(resolve, 1000 * Math.pow(2, attempt)));
        continue;
      }

      throw err;
    }
  }

  const resultText = response?.text;
  if (!resultText) {
    throw new Error('EMPTY_RESPONSE: AI returned an empty response.');
  }

  let cleanText = resultText.trim();
  if (cleanText.startsWith('```')) {
    cleanText = cleanText
      .replace(/^```json\s?/, '')
      .replace(/^```\s?/, '')
      .replace(/```$/, '')
      .trim();
  }

  try {
    return JSON.parse(cleanText) as LapAnalysisResult;
  } catch (parseErr) {
    console.error('JSON Parse Error:', parseErr, 'Raw Text:', cleanText.slice(0, 500));
    throw new Error('INVALID_JSON: AI returned invalid JSON. Please try again.');
  }
}
