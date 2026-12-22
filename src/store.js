const fs = require('fs');
const os = require('os');
const path = require('path');

const SEED_PATH = path.join(__dirname, '..', 'data', 'seed.json');
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT);
const DATA_DIR = IS_SERVERLESS ? path.join(os.tmpdir(), 'classrescue-data') : path.join(__dirname, '..', 'data');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

// In-memory fallback so serverless cold starts or read-only filesystems never crash API requests
let memoryState = null;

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
  try {
    if (fs.existsSync(STATE_PATH)) {
      const raw = fs.readFileSync(STATE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed.originalTimetable) {
        parsed.originalTimetable = clone(loadSeed().timetable);
      }
      memoryState = parsed;
      return parsed;
    }
  } catch (err) {
    console.warn('Could not read persisted state.json, using memory/seed:', err.message);
  }

  if (memoryState) {
    return memoryState;
  }

  const fresh = initState();
  memoryState = fresh;
  try {
    saveState(fresh);
  } catch (err) {
    console.warn('Could not persist initial state.json (read-only filesystem?), continuing in memory:', err.message);
  }
  return fresh;
}

function saveState(state) {
  state.updatedAt = new Date().toISOString();
  memoryState = state;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = STATE_PATH + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, STATE_PATH);
  } catch (err) {
    // Gracefully stay functional in memory on read-only serverless environments
    console.warn('Persistence skipped (using in-memory state):', err.message);
  }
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
