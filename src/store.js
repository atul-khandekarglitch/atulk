const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const SEED_PATH = path.join(DATA_DIR, 'seed.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadSeed() {
  const raw = fs.readFileSync(SEED_PATH, 'utf8');
  return JSON.parse(raw);
}

function initState() {
  const seed = loadSeed();
  seed.originalTimetable = clone(seed.timetable);
  seed.createdAt = new Date().toISOString();
  seed.updatedAt = seed.createdAt;
  return seed;
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    const fresh = initState();
    saveState(fresh);
    return fresh;
  }
  try {
    const raw = fs.readFileSync(STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed.originalTimetable) {
      parsed.originalTimetable = clone(loadSeed().timetable);
    }
    return parsed;
  } catch (err) {
    console.error('Failed to read state.json, resetting to seed:', err.message);
    const fresh = initState();
    saveState(fresh);
    return fresh;
  }
}

function saveState(state) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  state.updatedAt = new Date().toISOString();
  const tmpPath = STATE_PATH + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, STATE_PATH);
  return state;
}

function resetState() {
  const fresh = initState();
  saveState(fresh);
  return fresh;
}

module.exports = {
  clone,
  loadSeed,
  initState,
  loadState,
  saveState,
  resetState
};
