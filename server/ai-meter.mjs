/**
 * NivasOS AI Electricity Meter Extractor
 * ---------------------------------------------------------------------------
 * Accepts a captured meter photo (base64 data URL) and extracts the numeric
 * kWh reading for pre-filling the billing/meter form:
 *   1. If `GEMINI_API_KEY` is configured in `.env`, sends the image to Google
 *      Gemini Vision API (`gemini-2.5-flash`) to read the digits from the meter.
 *   2. If no API key is configured, uses a transparent local fallback
 *      (extracts digits from filename if present, otherwise estimates a demo
 *      reading above `previous_units`) and clearly marks `source: 'local_demo_fallback'`
 *      so the user always verifies the number before saving.
 */

export async function extractMeterReadingFromPhoto({ imageDataUrl, previousUnits = 0, fileName = '' }) {
  const prev = Number(previousUnits || 0);
  const apiKey = process.env.GEMINI_API_KEY;

  if (apiKey && imageDataUrl) {
    const match = String(imageDataUrl).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!match) {
      throw new Error('Invalid image format for AI meter scan.');
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [
        {
          parts: [
            {
              text: `Read the electricity kWh meter number shown in this image. Previous recorded reading is ${prev}. Reply ONLY with JSON in the exact format {"reading": 1234.5, "confidence": "high"} containing only the numeric meter value.`
            },
            {
              inline_data: {
                mime_type: match[1],
                data: match[2]
              }
            }
          ]
        }
      ],
      generationConfig: { temperature: 0.1 }
    };

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 120)}`);
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    let reading = null;
    let confidence = 'medium';
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        reading = Number(parsed.reading);
        confidence = parsed.confidence || 'medium';
      } catch {
        // Fallback to numeric scan below
      }
    }
    if (!Number.isFinite(reading)) {
      const numMatch = rawText.match(/\d+(?:\.\d+)?/);
      reading = numMatch ? Number(numMatch[0]) : prev;
    }

    return {
      ok: true,
      extracted_units: reading,
      confidence,
      source: 'gemini_vision',
      note: 'Extracted from meter photo using Gemini Vision AI. Please confirm before saving.'
    };
  }

  // Local fallback when GEMINI_API_KEY is not configured in .env
  const nameNumMatch = String(fileName || '').match(/(\d{3,6}(?:\.\d+)?)/);
  const candidate = nameNumMatch ? Number(nameNumMatch[1]) : prev + 118;
  const safeUnits = Math.max(prev, candidate);

  return {
    ok: true,
    extracted_units: safeUnits,
    confidence: nameNumMatch ? 'filename_match' : 'demo_estimate',
    source: 'local_demo_fallback',
    note: 'Local preview mode (set GEMINI_API_KEY in .env for live AI camera OCR). Review the pre-filled number before saving.'
  };
}
