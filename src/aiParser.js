/**
 * AI Natural-Language Understanding Module
 *
 * Uses Gemini API (via GEMINI_API_KEY env var) when configured to convert everyday
 * coordinator disruption messages into structured JSON.
 *
 * IMPORTANT:
 *  - Never exposes GEMINI_API_KEY to the frontend.
 *  - Never lets AI decide whether a replacement is valid (that is strictly done
 *    by src/scheduler.js and src/validator.js).
 *  - If input is unclear or missing time period, returns needsClarification: true
 *    instead of guessing.
 *  - If GEMINI_API_KEY is absent, clearly reports mode: "demo" so the UI labels
 *    it transparently while keeping the real scheduling/validation engine 100% live.
 */

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function buildSystemPrompt(state) {
  const facultyNames = state.faculty.map(f => f.name).join(', ');
  const roomNames = state.rooms.map(r => `${r.name} (${r.type})`).join(', ');
  return `You are a structured information extractor for a college timetable coordinator system called ClassRescue.
Operating hours for today's schedule: 10 (10:00 AM) to 13 (1:00 PM). Hours are represented as 24-hour integers: 10, 11, 12, 13.
Known faculty: ${facultyNames}.
Known rooms: ${roomNames}.

Extract the disruption into strict JSON matching these exact fields:
{
  "resource": string | null,        // Exact faculty name (e.g. "Patil"), room name (e.g. "Lab 2", "302"), "ALL_FACULTY", or "ALL_ROOMS"
  "resourceType": "faculty" | "room" | null,
  "startTime": integer | null,      // 10, 11, 12 (24-hour). null if missing/unclear!
  "endTime": integer | null,        // 11, 12, 13 (24-hour). null if missing/unclear!
  "reason": string,
  "needsClarification": boolean,
  "clarificationQuestion": string | null
}

Strict rules:
- If the message says "after 11", "post 11 AM", or "from 11", startTime=11, endTime=13.
- If the message says "from 12 PM" or "after 12", startTime=12, endTime=13.
- If the message says "today", "all day", "absent today", or "not working today", startTime=10, endTime=13.
- If the message says "all teachers" / "all faculty" are unavailable, resource="ALL_FACULTY", resourceType="faculty", startTime=10, endTime=13.
- If the message does NOT specify a time period (e.g. "Patil sir is unavailable."), DO NOT GUESS! Set startTime=null, endTime=null, needsClarification=true, and ask a concise clarificationQuestion.
- If the message does NOT identify a known teacher or room, set needsClarification=true and ask which teacher or room is affected.
- Do NOT suggest replacement teachers or rooms. Only extract the disruption.`;
}

function parseHourToken(token) {
  const num = parseInt(token, 10);
  if (Number.isNaN(num)) return null;
  if (num >= 1 && num <= 5) return num + 12; // 1 PM -> 13
  return num;
}

/**
 * Clearly-labelled offline Demo Mode parser used when GEMINI_API_KEY is not configured.
 */
function demoParseDisruption(message, state, context = null) {
  const text = String(message || '').trim();
  const lower = text.toLowerCase();

  // Merge prior context if user is replying to a clarification prompt
  let resource = context && context.resource ? context.resource : null;
  let resourceType = context && context.resourceType ? context.resourceType : null;
  let reason = context && context.reason ? context.reason : null;

  // 1. Check "all teachers" / "all faculty"
  if (/\b(all|every)\s+(teachers?|faculty|professors?|staff)\b/i.test(text)) {
    resource = 'ALL_FACULTY';
    resourceType = 'faculty';
  } else if (/\b(all|every)\s+(rooms?|classrooms?|labs?|laboratories)\b/i.test(text)) {
    resource = 'ALL_ROOMS';
    resourceType = 'room';
  }

  // 2. Match known faculty
  if (!resource) {
    for (const fac of state.faculty) {
      const escaped = fac.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(text)) {
        resource = fac.name;
        resourceType = 'faculty';
        break;
      }
    }
  }

  // 3. Match known rooms (prefer longer names like "Lab 2" before "2")
  if (!resource) {
    const sortedRooms = [...state.rooms].sort((a, b) => b.name.length - a.name.length);
    for (const rm of sortedRooms) {
      const escaped = rm.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(text)) {
        resource = rm.name;
        resourceType = 'room';
        break;
      }
    }
  }

  // 4. Parse time range
  let startTime = null;
  let endTime = null;

  // Explicit range: e.g. "10 to 12", "11-12", "12-1"
  const rangeMatch = lower.match(/\b(\d{1,2})\s*(?:am|pm)?\s*(?:-|–|to)\s*(\d{1,2})\s*(?:am|pm)?\b/);
  if (rangeMatch) {
    startTime = parseHourToken(rangeMatch[1]);
    endTime = parseHourToken(rangeMatch[2]);
  }

  // "after 11", "post 11 am", "from 12 pm", "starting 11"
  if (startTime === null) {
    const afterMatch = lower.match(/\b(?:after|post|from|starting(?:\s+at)?|since)\s+(\d{1,2})(?::00)?\s*(?:am|pm)?\b/);
    if (afterMatch) {
      startTime = parseHourToken(afterMatch[1]);
      endTime = 13;
    }
  }

  // "before 12", "until 11", "till 12"
  if (startTime === null) {
    const beforeMatch = lower.match(/\b(?:before|until|till|up\s*to)\s+(\d{1,2})(?::00)?\s*(?:am|pm)?\b/);
    if (beforeMatch) {
      startTime = 10;
      endTime = parseHourToken(beforeMatch[1]);
    }
  }

  // "today", "all day", "full day", "whole day", "entire day"
  if (startTime === null && (/\b(today|all\s+day|full\s+day|whole\s+day|entire\s+day)\b/.test(lower) || resource === 'ALL_FACULTY' || resource === 'ALL_ROOMS')) {
    startTime = 10;
    endTime = 13;
  }

  // Single hour mention only when answering a clarification prompt, e.g. "11"
  if (startTime === null && context && context.needsClarification) {
    const singleHour = lower.match(/\b(10|11|12|1)\b/);
    if (singleHour) {
      startTime = parseHourToken(singleHour[1]);
      endTime = Math.min(13, startTime + 1);
    }
  }

  // 5. Extract human-readable reason
  if (!reason) {
    if (/leave/i.test(text)) reason = 'On leave';
    else if (/absent/i.test(text)) reason = 'Absent';
    else if (/pc|computer|system|not working|down|broken/i.test(text)) reason = 'Equipment/PCs not working';
    else if (/maintenance|repair/i.test(text)) reason = 'Under maintenance';
    else if (/all\s+teachers/i.test(lower)) reason = 'All teachers unavailable';
    else if (/unavailable|not available|busy|sick/i.test(text)) reason = 'Unavailable';
    else reason = text || 'Reported disruption';
  }

  // Clamp valid range within operating hours
  if (startTime !== null && endTime !== null) {
    startTime = Math.max(10, Math.min(12, startTime));
    endTime = Math.max(startTime + 1, Math.min(13, endTime));
  }

  if (!resource || !resourceType) {
    return {
      mode: 'demo',
      model: 'Built-in Structured Parser',
      rawMessage: text,
      structured: {
        resource: null,
        resourceType: null,
        startTime,
        endTime,
        reason,
        needsClarification: true,
        clarificationQuestion: 'Which faculty member or classroom is affected? (e.g., Patil, Kulkarni, Joshi, Deshmukh, Room 302, Lab 2)'
      }
    };
  }

  if (startTime === null || endTime === null) {
    const displayRes = resourceType === 'faculty' ? `${resource} sir` : resource;
    return {
      mode: 'demo',
      model: 'Built-in Structured Parser',
      rawMessage: text,
      structured: {
        resource,
        resourceType,
        startTime: null,
        endTime: null,
        reason,
        needsClarification: true,
        clarificationQuestion: `During which time period is ${displayRes} unavailable? (e.g., All day today, After 11 AM, 10–11, 11–12, or From 12 PM)`
      }
    };
  }

  return {
    mode: 'demo',
    model: 'Built-in Structured Parser',
    rawMessage: text,
    structured: {
      resource,
      resourceType,
      startTime,
      endTime,
      reason,
      needsClarification: false,
      clarificationQuestion: null
    }
  };
}

/**
 * Main entry point: calls Gemini API if GEMINI_API_KEY is present, otherwise uses demo parser.
 */
async function parseDisruptionMessage(message, state, context = null) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'your_gemini_api_key_here') {
    return demoParseDisruption(message, state, context);
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const promptText = context && context.resource
    ? `Previous partial extraction: ${JSON.stringify(context)}\nCoordinator follow-up: "${message}"`
    : `Coordinator message: "${message}"`;

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: buildSystemPrompt(state) }]
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: promptText }]
          }
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini API HTTP ${resp.status}: ${errText.slice(0, 200)}`);
    }

    const data = await resp.json();
    const rawJson = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawJson) {
      throw new Error('Empty response from Gemini API.');
    }

    const parsed = JSON.parse(rawJson);
    return {
      mode: 'gemini',
      model: GEMINI_MODEL,
      rawMessage: String(message || '').trim(),
      structured: {
        resource: parsed.resource || null,
        resourceType: parsed.resourceType || null,
        startTime: parsed.startTime === null || parsed.startTime === undefined ? null : Number(parsed.startTime),
        endTime: parsed.endTime === null || parsed.endTime === undefined ? null : Number(parsed.endTime),
        reason: parsed.reason || 'Reported disruption',
        needsClarification: Boolean(parsed.needsClarification),
        clarificationQuestion: parsed.clarificationQuestion || null
      }
    };
  } catch (err) {
    console.warn('Gemini API failed, falling back to demo parser:', err.message);
    const fallback = demoParseDisruption(message, state, context);
    fallback.mode = 'demo-fallback';
    fallback.warning = `External AI API unavailable (${err.message}); used Built-in Structured Parser instead.`;
    return fallback;
  }
}

module.exports = {
  parseDisruptionMessage,
  demoParseDisruption
};
