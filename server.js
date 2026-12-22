/**
 * ClassRescue – Backend HTTP Server & REST API
 * Zero external dependencies (runs on Node 18+, tested on Node 24).
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadState, saveState, resetState, clone } = require('./src/store');
const { parseDisruptionMessage } = require('./src/aiParser');
const { planReschedule, revalidateWithSelections } = require('./src/scheduler');
const { validateTimetable, validateManualAssignment, overlaps, formatRange } = require('./src/validator');
const { generateNotifications, regenerateNotification } = require('./src/notifier');

// Load .env if present (never expose values to client)
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => {
      chunks.push(chunk);
      if (chunks.reduce((s, c) => s + c.length, 0) > 1e6) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function computeStats(state) {
  const totalClasses = state.timetable.length;
  const totalFaculty = state.faculty.length;
  const availableFaculty = state.faculty.filter(f => {
    const unavail = f.unavailablePeriods || [];
    const fullyDown = unavail.some(p => Number(p.start) <= 10 && Number(p.end) >= 13) || f.status === 'unavailable';
    return !fullyDown;
  }).length;
  const availableRooms = state.rooms.filter(r => {
    const unavail = r.unavailablePeriods || [];
    const fullyDown = unavail.some(p => Number(p.start) <= 10 && Number(p.end) >= 13) || r.status === 'unavailable';
    return !fullyDown;
  }).length;
  const reportedDisruptions = state.disruptions.length;
  const rescheduledClasses = state.timetable.filter(l => l.modified).length;

  return {
    totalClasses,
    totalFaculty,
    availableFaculty,
    totalRooms: state.rooms.length,
    availableRooms,
    reportedDisruptions,
    rescheduledClasses
  };
}

function getAiStatus() {
  const key = process.env.GEMINI_API_KEY;
  const configured = Boolean(key && key !== 'your_gemini_api_key_here');
  return {
    geminiConfigured: configured,
    mode: configured ? 'gemini' : 'demo',
    label: configured ? `Gemini API (${process.env.GEMINI_MODEL || 'gemini-2.5-flash'})` : 'Built-in NLP Parser'
  };
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(fallback).pipe(res);
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  // GET /api/state
  if (method === 'GET' && pathname === '/api/state') {
    const state = loadState();
    return sendJson(res, 200, {
      ...state,
      stats: computeStats(state),
      aiStatus: getAiStatus(),
      currentValidation: validateTimetable(state.timetable, state.faculty, state.rooms, {
        strictAvailability: false
      })
    });
  }

  // POST /api/reset
  if (method === 'POST' && pathname === '/api/reset') {
    const fresh = resetState();
    return sendJson(res, 200, {
      ok: true,
      message: 'Timetable reset to initial seed state.',
      state: {
        ...fresh,
        stats: computeStats(fresh),
        aiStatus: getAiStatus()
      }
    });
  }

  // POST /api/disruption/analyze
  if (method === 'POST' && pathname === '/api/disruption/analyze') {
    const body = await readBody(req);
    const message = String(body.message || '').trim();
    if (!message) {
      return sendJson(res, 400, { error: 'Please enter a disruption message.' });
    }
    const state = loadState();
    const parseResult = await parseDisruptionMessage(message, state, body.context || null);

    if (parseResult.structured.needsClarification) {
      return sendJson(res, 200, {
        step: 'clarification_needed',
        ai: parseResult,
        disruption: parseResult.structured,
        message: parseResult.structured.clarificationQuestion
      });
    }

    const plan = planReschedule(state, {
      ...parseResult.structured,
      rawMessage: message
    });

    return sendJson(res, 200, {
      step: 'planned',
      ai: parseResult,
      ...plan
    });
  }

  // POST /api/disruption/revalidate
  if (method === 'POST' && pathname === '/api/disruption/revalidate') {
    const body = await readBody(req);
    const state = loadState();
    const { disruption, selectedProposals } = body;
    if (!disruption || !Array.isArray(selectedProposals)) {
      return sendJson(res, 400, { error: 'disruption and selectedProposals are required.' });
    }
    const result = revalidateWithSelections(state, disruption, selectedProposals);
    return sendJson(res, 200, {
      validation: result.validation,
      candidateTimetable: result.candidateTimetable
    });
  }

  // POST /api/disruption/apply
  if (method === 'POST' && pathname === '/api/disruption/apply') {
    const body = await readBody(req);
    const state = loadState();
    const { disruption, selectedProposals, aiMode, aiModel } = body;
    if (!disruption || !Array.isArray(selectedProposals) || selectedProposals.length === 0) {
      return sendJson(res, 400, { error: 'Valid disruption and at least one replacement proposal are required.' });
    }

    const previousTimetable = clone(state.timetable);
    const { candidateTimetable, nextFaculty, nextRooms, validation } = revalidateWithSelections(
      state,
      disruption,
      selectedProposals
    );

    // Server-side independent validation gate: NEVER apply an invalid timetable
    if (!validation.valid) {
      return sendJson(res, 409, {
        error: 'Schedule rejected by independent clash detector.',
        validation
      });
    }

    const disruptionId = `dis-${Date.now()}`;
    const timestamp = new Date().toISOString();

    // Tag modified lectures with disruptionId & keep true original values
    const finalTimetable = candidateTimetable.map(lec => {
      const prop = selectedProposals.find(p => p.lectureId === lec.id);
      if (prop) {
        const orig = state.originalTimetable.find(o => o.id === lec.id);
        return {
          ...lec,
          status: 'rescheduled',
          modified: true,
          disruptionId,
          originalFaculty: orig ? orig.faculty : lec.originalFaculty,
          originalRoom: orig ? orig.room : lec.originalRoom,
          originalStart: orig ? orig.start : lec.originalStart,
          originalEnd: orig ? orig.end : lec.originalEnd,
          changeReason: prop.explanation || lec.changeReason
        };
      }
      return lec;
    });

    const newDisruption = {
      id: disruptionId,
      rawMessage: disruption.rawMessage || `${disruption.resource} unavailable (${formatRange(disruption.startTime, disruption.endTime)})`,
      resource: disruption.resource,
      resourceType: disruption.resourceType,
      startTime: Number(disruption.startTime),
      endTime: Number(disruption.endTime),
      reason: disruption.reason || 'Reported disruption',
      status: 'resolved',
      affectedCount: selectedProposals.length,
      aiMode: aiMode || 'demo',
      aiModel: aiModel || 'Built-in Structured Parser',
      createdAt: timestamp
    };

    const newNotifications = generateNotifications(
      selectedProposals,
      nextFaculty,
      nextRooms,
      disruptionId
    ).map((n, i) => ({
      ...n,
      newStart: Number(selectedProposals[i].newStart),
      newEnd: Number(selectedProposals[i].newEnd),
      originalStart: Number(selectedProposals[i].originalStart),
      originalEnd: Number(selectedProposals[i].originalEnd),
      timeShifted: Boolean(selectedProposals[i].timeShifted)
    }));

    const historyEntry = {
      id: `hist-${Date.now()}`,
      disruptionId,
      disruption: newDisruption,
      affectedClasses: selectedProposals.map(p => ({
        lectureId: p.lectureId,
        className: p.className,
        subject: p.subject,
        time: `${formatRange(p.originalStart, p.originalEnd)} → ${formatRange(p.newStart, p.newEnd)}`,
        originalFaculty: p.originalFaculty,
        newFaculty: p.newFaculty,
        originalRoom: p.originalRoom,
        newRoom: p.newRoom,
        explanation: p.explanation,
        repairedEarlierChange: Boolean(p.repairedEarlierChange)
      })),
      previousTimetable,
      updatedTimetable: clone(finalTimetable),
      validation,
      createdAt: timestamp
    };

    state.timetable = finalTimetable;
    state.faculty = nextFaculty;
    state.rooms = nextRooms;
    state.disruptions.unshift(newDisruption);
    state.notifications = [...newNotifications, ...state.notifications];
    state.history.unshift(historyEntry);

    saveState(state);

    return sendJson(res, 200, {
      ok: true,
      message: 'Timetable updated successfully. All scheduling constraints passed – No clashes detected.',
      disruption: newDisruption,
      notifications: newNotifications,
      historyEntry,
      validation,
      state: {
        ...state,
        stats: computeStats(state),
        aiStatus: getAiStatus()
      }
    });
  }

  // POST /api/lectures (Add Regular / Extra Lecture / Practical Session with strict clash detection)
  if (method === 'POST' && pathname === '/api/lectures') {
    const body = await readBody(req);
    const subject = String(body.subject || '').trim();
    const className = String(body.className || '').trim().toUpperCase();
    const faculty = String(body.faculty || '').trim();
    const room = String(body.room || '').trim();
    const start = Number(body.start);
    const end = Number(body.end);
    const lectureType = ['regular', 'extra', 'practical'].includes(body.lectureType) ? body.lectureType : 'extra';
    const isLab = lectureType === 'practical' || Boolean(body.isLab);

    if (!subject || !className || !faculty || !room) {
      return sendJson(res, 400, { error: 'Subject, division, faculty, and room/laboratory are required.' });
    }
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
      return sendJson(res, 400, { error: 'End time must be after start time.' });
    }

    const state = loadState();
    const durationHrs = end - start;
    const duration = body.duration || `${durationHrs} hr${durationHrs > 1 ? 's' : ''}`;
    const newLecture = {
      id: `${lectureType === 'practical' ? 'prac' : 'lec'}-${Date.now()}`,
      start,
      end,
      time: formatRange(start, end),
      className,
      subject,
      isLab,
      lectureType,
      batch: lectureType === 'practical' ? String(body.batch || '').trim() : '',
      date: body.date || new Date().toISOString().slice(0, 10),
      duration,
      notes: String(body.notes || '').trim(),
      faculty,
      room,
      status: lectureType === 'extra' ? 'extra' : 'scheduled',
      modified: false,
      originalFaculty: faculty,
      originalRoom: room,
      originalStart: start,
      originalEnd: end,
      changeReason: null,
      disruptionId: null
    };

    const candidate = [...state.timetable, newLecture];
    const validation = validateTimetable(candidate, state.faculty, state.rooms, {
      strictAvailability: false
    });

    if (!validation.valid) {
      return sendJson(res, 409, {
        error: 'Cannot save entry because a scheduling clash was detected.',
        validation
      });
    }

    state.timetable.push(newLecture);
    state.timetable.sort((a, b) => a.start - b.start || a.className.localeCompare(b.className));
    if (state.meta) {
      const divs = new Set(state.meta.divisions || ['SY-A', 'SY-B', 'SY-C', 'SY-D']);
      divs.add(className);
      state.meta.divisions = [...divs];
    }
    saveState(state);
    return sendJson(res, 201, { ok: true, lecture: newLecture, validation, stats: computeStats(state) });
  }

  // PUT /api/lectures/:id (Edit lecture/practical details with clash validation)
  const lecMatch = pathname.match(/^\/api\/lectures\/([^/]+)$/);
  if (method === 'PUT' && lecMatch) {
    const id = decodeURIComponent(lecMatch[1]);
    const body = await readBody(req);
    const state = loadState();
    const idx = state.timetable.findIndex(l => l.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Lecture/practical not found.' });

    const current = state.timetable[idx];
    const subject = body.subject !== undefined ? String(body.subject).trim() : current.subject;
    const className = body.className !== undefined ? String(body.className).trim().toUpperCase() : current.className;
    const faculty = body.faculty !== undefined ? String(body.faculty).trim() : current.faculty;
    const room = body.room !== undefined ? String(body.room).trim() : current.room;
    const start = body.start !== undefined ? Number(body.start) : current.start;
    const end = body.end !== undefined ? Number(body.end) : current.end;
    const lectureType = ['regular', 'extra', 'practical'].includes(body.lectureType)
      ? body.lectureType
      : (current.lectureType || (current.isLab ? 'practical' : 'regular'));
    const isLab = lectureType === 'practical' || Boolean(body.isLab);

    if (!subject || !className || !faculty || !room) {
      return sendJson(res, 400, { error: 'Subject, division, faculty, and room/laboratory are required.' });
    }
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) {
      return sendJson(res, 400, { error: 'End time must be after start time.' });
    }

    const durationHrs = end - start;
    const updated = {
      ...current,
      subject,
      className,
      faculty,
      room,
      start,
      end,
      time: formatRange(start, end),
      lectureType,
      isLab,
      batch: lectureType === 'practical' ? String(body.batch !== undefined ? body.batch : (current.batch || '')).trim() : '',
      date: body.date !== undefined ? body.date : (current.date || new Date().toISOString().slice(0, 10)),
      duration: body.duration || `${durationHrs} hr${durationHrs > 1 ? 's' : ''}`,
      notes: body.notes !== undefined ? String(body.notes).trim() : (current.notes || '')
    };

    const candidate = clone(state.timetable);
    candidate[idx] = updated;
    const validation = validateTimetable(candidate, state.faculty, state.rooms, {
      strictAvailability: false
    });

    if (!validation.valid) {
      return sendJson(res, 409, {
        error: 'Cannot update entry because a scheduling clash was detected.',
        validation
      });
    }

    state.timetable[idx] = updated;
    state.timetable.sort((a, b) => a.start - b.start || a.className.localeCompare(b.className));
    saveState(state);
    return sendJson(res, 200, { ok: true, lecture: updated, validation, stats: computeStats(state) });
  }

  // DELETE /api/lectures/:id (Delete lecture or practical session)
  if (method === 'DELETE' && lecMatch) {
    const id = decodeURIComponent(lecMatch[1]);
    const state = loadState();
    const idx = state.timetable.findIndex(l => l.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Lecture/practical not found.' });
    const [removed] = state.timetable.splice(idx, 1);
    saveState(state);
    return sendJson(res, 200, { ok: true, removed, stats: computeStats(state) });
  }

  // POST /api/validate-manual (Test 7 clash detector demo)
  if (method === 'POST' && pathname === '/api/validate-manual') {
    const body = await readBody(req);
    const state = loadState();
    const result = validateManualAssignment(state, {
      lectureId: body.lectureId,
      faculty: body.faculty,
      room: body.room,
      start: body.start,
      end: body.end
    });
    return sendJson(res, result.valid ? 200 : 409, result);
  }

  // POST /api/faculty
  if (method === 'POST' && pathname === '/api/faculty') {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: 'Faculty name is required.' });
    const state = loadState();
    if (state.faculty.some(f => f.name.toLowerCase() === name.toLowerCase())) {
      return sendJson(res, 409, { error: `Faculty "${name}" already exists.` });
    }
    const newFac = {
      id: `fac-${name.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString(36).slice(-4)}`,
      name,
      displayName: body.displayName || `${name} Sir`,
      department: body.department || 'Computer Engineering',
      subjects: Array.isArray(body.subjects)
        ? body.subjects
        : String(body.subjects || '').split(',').map(s => s.trim()).filter(Boolean),
      freePeriods: Array.isArray(body.freePeriods) ? body.freePeriods : [],
      unavailablePeriods: [],
      status: 'available'
    };
    state.faculty.push(newFac);
    saveState(state);
    return sendJson(res, 201, { ok: true, faculty: newFac, stats: computeStats(state) });
  }

  // PUT /api/faculty/:id
  const facMatch = pathname.match(/^\/api\/faculty\/([^/]+)$/);
  if (method === 'PUT' && facMatch) {
    const id = decodeURIComponent(facMatch[1]);
    const body = await readBody(req);
    const state = loadState();
    const idx = state.faculty.findIndex(f => f.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Faculty member not found.' });

    const current = state.faculty[idx];
    const nextUnavail = Array.isArray(body.unavailablePeriods) ? body.unavailablePeriods : current.unavailablePeriods;
    const nextStatus = body.status || current.status;

    // Prevent silently invalidating the live timetable
    const conflicts = state.timetable.filter(lec => {
      if (lec.faculty !== current.name) return false;
      if (nextStatus === 'unavailable') return true;
      return nextUnavail.some(p => overlaps(Number(p.start), Number(p.end), lec.start, lec.end));
    });

    if (conflicts.length > 0 && !body.forceViaReschedule) {
      return sendJson(res, 409, {
        error: `Cannot mark ${current.name} unavailable because they are currently assigned to: ${conflicts.map(c => `${c.className} ${c.subject} (${formatRange(c.start, c.end)})`).join(', ')}. Use AI Rescheduling to safely reassign first.`,
        conflicts
      });
    }

    state.faculty[idx] = {
      ...current,
      department: body.department !== undefined ? body.department : current.department,
      subjects: Array.isArray(body.subjects) ? body.subjects : current.subjects,
      freePeriods: Array.isArray(body.freePeriods) ? body.freePeriods : current.freePeriods,
      unavailablePeriods: nextUnavail,
      status: nextStatus
    };
    saveState(state);
    return sendJson(res, 200, { ok: true, faculty: state.faculty[idx], stats: computeStats(state) });
  }

  // PUT /api/rooms/:id
  const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
  if (method === 'PUT' && roomMatch) {
    const id = decodeURIComponent(roomMatch[1]);
    const body = await readBody(req);
    const state = loadState();
    const idx = state.rooms.findIndex(r => r.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Room not found.' });

    const current = state.rooms[idx];
    const nextUnavail = Array.isArray(body.unavailablePeriods) ? body.unavailablePeriods : current.unavailablePeriods;
    const nextStatus = body.status || current.status;
    const nextType = body.type || current.type;

    const conflicts = state.timetable.filter(lec => {
      if (lec.room !== current.name) return false;
      if (lec.isLab && nextType !== 'lab') return true;
      if (nextStatus === 'unavailable' || nextStatus === 'maintenance') return true;
      return nextUnavail.some(p => overlaps(Number(p.start), Number(p.end), lec.start, lec.end));
    });

    if (conflicts.length > 0) {
      return sendJson(res, 409, {
        error: `Cannot update ${current.displayName || current.name} directly because it is actively allocated to: ${conflicts.map(c => `${c.className} ${c.subject} (${formatRange(c.start, c.end)})`).join(', ')}. Use AI Rescheduling to safely reassign first.`,
        conflicts
      });
    }

    state.rooms[idx] = {
      ...current,
      type: nextType,
      capacity: body.capacity !== undefined ? Number(body.capacity) : current.capacity,
      freePeriods: Array.isArray(body.freePeriods) ? body.freePeriods : current.freePeriods,
      unavailablePeriods: nextUnavail,
      status: nextStatus,
      notes: body.notes !== undefined ? body.notes : current.notes
    };
    saveState(state);
    return sendJson(res, 200, { ok: true, room: state.rooms[idx], stats: computeStats(state) });
  }

  // POST /api/notifications/:id/regenerate
  const notifMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/regenerate$/);
  if (method === 'POST' && notifMatch) {
    const id = decodeURIComponent(notifMatch[1]);
    const state = loadState();
    const idx = state.notifications.findIndex(n => n.id === id);
    if (idx === -1) return sendJson(res, 404, { error: 'Notification not found.' });
    state.notifications[idx] = regenerateNotification(state.notifications[idx], state.faculty, state.rooms);
    saveState(state);
    return sendJson(res, 200, { ok: true, notification: state.notifications[idx] });
  }

  return sendJson(res, 404, { error: `API route not found: ${method} ${pathname}` });
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (err) {
    console.error('Server error:', err);
    sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    const ai = getAiStatus();
    console.log(`ClassRescue server running at http://localhost:${PORT}`);
    console.log(`AI Parser Mode: ${ai.label}`);
  });
}

module.exports = server;
