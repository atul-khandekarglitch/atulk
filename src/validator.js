/**
 * Independent Clash-Detection & Constraint Validation Engine
 *
 * Completely independent from the AI model and from the scheduler's search loop.
 * Every proposed timetable change MUST pass this validator before being applied.
 */

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

function formatHour(h) {
  const hr = Number(h);
  if (hr === 12) return '12';
  if (hr > 12) return String(hr - 12);
  return String(hr);
}

function formatRange(start, end) {
  return `${formatHour(start)}–${formatHour(end)}`;
}

function formatDisplayHour(h) {
  const hr = Number(h);
  if (hr === 12) return '12:00 PM';
  if (hr === 0) return '12:00 AM';
  if (hr > 12) return `${hr - 12}:00 PM`;
  return `${hr}:00 AM`;
}

function isRangeCovered(periods, start, end) {
  if (!Array.isArray(periods) || periods.length === 0) return false;
  // Merge contiguous/overlapping periods and verify full coverage of [start, end]
  const sorted = periods
    .map(p => ({ start: Number(p.start), end: Number(p.end) }))
    .filter(p => p.end > p.start)
    .sort((a, b) => a.start - b.start);

  const merged = [];
  for (const p of sorted) {
    if (!merged.length || p.start > merged[merged.length - 1].end) {
      merged.push({ ...p });
    } else {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, p.end);
    }
  }

  return merged.some(m => m.start <= start && m.end >= end);
}

function isUnavailableDuring(resource, start, end) {
  if (!resource) return true;
  if (resource.status === 'unavailable' && (!resource.unavailablePeriods || resource.unavailablePeriods.length === 0)) {
    return true;
  }
  const unavail = resource.unavailablePeriods || [];
  return unavail.some(p => overlaps(Number(p.start), Number(p.end), start, end));
}

function isResourceFreeForSlot(resource, start, end, occupiedTimetable, resourceField, excludeLectureId, originalOwnerEntry) {
  if (!resource) return false;
  if (isUnavailableDuring(resource, start, end)) return false;

  // Check if another lecture already occupies this resource in [start, end)
  const conflict = occupiedTimetable.find(
    lec => lec.id !== excludeLectureId &&
      lec[resourceField] === resource.name &&
      overlaps(lec.start, lec.end, start, end)
  );
  if (conflict) return false;

  // If this lecture originally kept this exact resource in this exact slot, it is already assigned here
  if (
    originalOwnerEntry &&
    originalOwnerEntry[resourceField] === resource.name &&
    originalOwnerEntry.start === start &&
    originalOwnerEntry.end === end
  ) {
    return true;
  }

  // Otherwise, the resource MUST have an explicit free period covering [start, end)
  return isRangeCovered(resource.freePeriods, start, end);
}

/**
 * Validate an entire candidate timetable independently.
 * Checks:
 *  - Faculty clash
 *  - Class clash
 *  - Classroom clash
 *  - Lab compatibility
 *  - Resource existence & unavailability constraints
 *  - Availability coverage for reassigned faculty/rooms
 */
function validateTimetable(candidateTimetable, facultyList, roomList, options = {}) {
  const { previousTimetable = null, strictAvailability = true } = options;
  const errors = [];
  const warnings = [];

  const facultyMap = new Map(facultyList.map(f => [f.name, f]));
  const roomMap = new Map(roomList.map(r => [r.name, r]));
  const prevMap = previousTimetable ? new Map(previousTimetable.map(l => [l.id, l])) : null;

  for (let i = 0; i < candidateTimetable.length; i++) {
    const lec = candidateTimetable[i];
    const label = `${lec.className} ${lec.subject} (${formatRange(lec.start, lec.end)})`;

    // 1. Existence & Availability checks
    const fac = facultyMap.get(lec.faculty);
    if (!fac) {
      errors.push({
        type: 'UNKNOWN_FACULTY',
        lectureId: lec.id,
        message: `Faculty "${lec.faculty}" does not exist for ${label}.`
      });
    } else {
      if (isUnavailableDuring(fac, lec.start, lec.end)) {
        errors.push({
          type: 'FACULTY_UNAVAILABLE',
          lectureId: lec.id,
          message: `Faculty "${fac.name}" is marked unavailable during ${formatRange(lec.start, lec.end)} for ${label}.`
        });
      } else if (strictAvailability && prevMap) {
        const prev = prevMap.get(lec.id);
        const changedFacultyOrTime = !prev || prev.faculty !== lec.faculty || prev.start !== lec.start || prev.end !== lec.end;
        if (changedFacultyOrTime && !isRangeCovered(fac.freePeriods, lec.start, lec.end)) {
          // Allow only if faculty previously held this exact slot
          const previouslyHeldSlot = prev && prev.faculty === lec.faculty && prev.start === lec.start && prev.end === lec.end;
          if (!previouslyHeldSlot) {
            errors.push({
              type: 'FACULTY_NOT_FREE',
              lectureId: lec.id,
              message: `Faculty "${fac.name}" has no recorded free period covering ${formatRange(lec.start, lec.end)} for ${label}.`
            });
          }
        }
      }
    }

    const room = roomMap.get(lec.room);
    if (!room) {
      errors.push({
        type: 'UNKNOWN_ROOM',
        lectureId: lec.id,
        message: `Room "${lec.room}" does not exist for ${label}.`
      });
    } else {
      if (isUnavailableDuring(room, lec.start, lec.end)) {
        errors.push({
          type: 'ROOM_UNAVAILABLE',
          lectureId: lec.id,
          message: `Room "${room.name}" is unavailable during ${formatRange(lec.start, lec.end)} for ${label}.`
        });
      } else if (strictAvailability && prevMap) {
        const prev = prevMap.get(lec.id);
        const changedRoomOrTime = !prev || prev.room !== lec.room || prev.start !== lec.start || prev.end !== lec.end;
        if (changedRoomOrTime && !isRangeCovered(room.freePeriods, lec.start, lec.end)) {
          const previouslyHeldSlot = prev && prev.room === lec.room && prev.start === lec.start && prev.end === lec.end;
          if (!previouslyHeldSlot) {
            errors.push({
              type: 'ROOM_NOT_FREE',
              lectureId: lec.id,
              message: `Room "${room.name}" has no recorded free period covering ${formatRange(lec.start, lec.end)} for ${label}.`
            });
          }
        }
      }

      // 2. Laboratory compatibility
      if (lec.isLab && room.type !== 'lab') {
        errors.push({
          type: 'LAB_INCOMPATIBLE',
          lectureId: lec.id,
          message: `Lab incompatibility: "${lec.subject}" is a laboratory session and cannot be assigned to ordinary classroom "${room.name}".`
        });
      }
    }

    // 3. Pairwise clash checks (Faculty, Class, Room)
    for (let j = i + 1; j < candidateTimetable.length; j++) {
      const other = candidateTimetable[j];
      if (!overlaps(lec.start, lec.end, other.start, other.end)) continue;

      const otherLabel = `${other.className} ${other.subject} (${formatRange(other.start, other.end)})`;

      if (lec.faculty === other.faculty) {
        errors.push({
          type: 'FACULTY_CLASH',
          lectureId: lec.id,
          conflictWith: other.id,
          message: `Faculty clash: "${lec.faculty}" cannot conduct both ${label} and ${otherLabel} simultaneously.`
        });
      }
      if (lec.className === other.className) {
        errors.push({
          type: 'CLASS_CLASH',
          lectureId: lec.id,
          conflictWith: other.id,
          message: `Class clash: "${lec.className}" cannot attend both ${label} and ${otherLabel} simultaneously.`
        });
      }
      if (lec.room === other.room) {
        errors.push({
          type: 'ROOM_CLASH',
          lectureId: lec.id,
          conflictWith: other.id,
          message: `Classroom clash: Room "${lec.room}" cannot be allocated to both ${label} and ${otherLabel} simultaneously.`
        });
      }
    }
  }

  const valid = errors.length === 0;
  return {
    valid,
    status: valid ? 'passed' : 'failed',
    message: valid
      ? 'All scheduling constraints passed – No clashes detected.'
      : `Validation failed: ${errors.length} constraint violation${errors.length > 1 ? 's' : ''} detected.`,
    errors,
    warnings,
    checkedConstraints: [
      'Faculty clash check',
      'Class clash check',
      'Classroom clash check',
      'Laboratory compatibility check',
      'Resource availability check'
    ],
    validatedAt: new Date().toISOString()
  };
}

/**
 * Check a proposed single-lecture manual assignment (used for Test 7 and Faculty/Room edits)
 * and suggest valid alternatives if a clash is detected.
 */
function validateManualAssignment(state, { lectureId, faculty, room, start, end }) {
  const idx = state.timetable.findIndex(l => l.id === lectureId);
  if (idx === -1) {
    return {
      valid: false,
      status: 'failed',
      message: 'Lecture not found.',
      errors: [{ type: 'NOT_FOUND', message: `No lecture with ID "${lectureId}".` }],
      suggestions: []
    };
  }

  const target = state.timetable[idx];
  const candidate = state.timetable.map(l => ({ ...l }));
  const nextStart = start !== undefined ? Number(start) : target.start;
  const nextEnd = end !== undefined ? Number(end) : target.end;
  candidate[idx] = {
    ...candidate[idx],
    faculty: faculty || target.faculty,
    room: room || target.room,
    start: nextStart,
    end: nextEnd,
    time: formatRange(nextStart, nextEnd)
  };

  const result = validateTimetable(candidate, state.faculty, state.rooms, {
    previousTimetable: state.timetable,
    strictAvailability: true
  });

  const suggestions = [];
  if (!result.valid) {
    const others = state.timetable.filter(l => l.id !== lectureId);
    for (const fac of state.faculty) {
      if (!isResourceFreeForSlot(fac, nextStart, nextEnd, others, 'faculty', lectureId, target)) continue;
      for (const rm of state.rooms) {
        if (target.isLab && rm.type !== 'lab') continue;
        if (!isResourceFreeForSlot(rm, nextStart, nextEnd, others, 'room', lectureId, target)) continue;
        // Also ensure class itself has no clash
        const classBusy = others.some(
          l => l.className === target.className && overlaps(l.start, l.end, nextStart, nextEnd)
        );
        if (classBusy) continue;
        suggestions.push({
          faculty: fac.name,
          room: rm.name,
          start: nextStart,
          end: nextEnd,
          time: formatRange(nextStart, nextEnd),
          reason: `${fac.displayName || fac.name} is free ${formatRange(nextStart, nextEnd)} and ${rm.displayName || rm.name} is compatible and free.`
        });
      }
    }
  }

  return {
    ...result,
    attempted: candidate[idx],
    suggestions: suggestions.slice(0, 4)
  };
}

module.exports = {
  overlaps,
  formatHour,
  formatRange,
  formatDisplayHour,
  isRangeCovered,
  isUnavailableDuring,
  isResourceFreeForSlot,
  validateTimetable,
  validateManualAssignment
};
