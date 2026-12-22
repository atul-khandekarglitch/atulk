/**
 * Automatic Rescheduling Engine (Deterministic JavaScript)
 *
 * Handles:
 *  - Affected lecture identification from a structured disruption JSON
 *  - Valid replacement search (faculty, room, and optional time-slot shift for labs/blocked slots)
 *  - Zero resource invention: strictly uses faculty/rooms/freePeriods in state
 *  - Multiple disruptions: always starts from the latest updated timetable,
 *    preserves earlier valid modifications, and flags/repairs invalidated ones.
 */

const { clone } = require('./store');
const {
  overlaps,
  formatRange,
  formatDisplayHour,
  isUnavailableDuring,
  isResourceFreeForSlot,
  validateTimetable
} = require('./validator');

/**
 * Identify lectures affected by a structured disruption against a given timetable.
 */
function identifyAffectedLectures(timetable, disruption) {
  const { resource, resourceType, startTime, endTime } = disruption;
  const start = Number(startTime);
  const end = Number(endTime);

  return timetable.filter(lec => {
    if (!overlaps(lec.start, lec.end, start, end)) return false;

    if (resource === 'ALL_FACULTY' && resourceType === 'faculty') return true;
    if (resource === 'ALL_ROOMS' && resourceType === 'room') return true;

    if (resourceType === 'faculty') {
      return lec.faculty.toLowerCase() === String(resource).toLowerCase();
    }
    if (resourceType === 'room') {
      return lec.room.toLowerCase() === String(resource).toLowerCase();
    }
    return false;
  });
}

/**
 * Compute new faculty/room lists with the new disruption applied (without mutating live state).
 */
function applyDisruptionToResources(facultyList, roomList, disruption) {
  const nextFaculty = clone(facultyList);
  const nextRooms = clone(roomList);
  const period = {
    start: Number(disruption.startTime),
    end: Number(disruption.endTime),
    reason: disruption.reason || 'Reported disruption'
  };

  if (disruption.resourceType === 'faculty') {
    if (disruption.resource === 'ALL_FACULTY') {
      for (const f of nextFaculty) {
        f.unavailablePeriods = [...(f.unavailablePeriods || []), period];
      }
    } else {
      const target = nextFaculty.find(f => f.name.toLowerCase() === String(disruption.resource).toLowerCase());
      if (target) {
        target.unavailablePeriods = [...(target.unavailablePeriods || []), period];
      }
    }
  } else if (disruption.resourceType === 'room') {
    if (disruption.resource === 'ALL_ROOMS') {
      for (const r of nextRooms) {
        r.unavailablePeriods = [...(r.unavailablePeriods || []), period];
      }
    } else {
      const target = nextRooms.find(r => r.name.toLowerCase() === String(disruption.resource).toLowerCase());
      if (target) {
        target.unavailablePeriods = [...(target.unavailablePeriods || []), period];
      }
    }
  }

  return { nextFaculty, nextRooms };
}

function getFacultyLoad(timetable, facultyName) {
  return timetable.filter(l => l.faculty === facultyName).length;
}

/**
 * Find candidate replacements for a single affected lecture.
 * Ranks same-slot candidates ahead of time-shifted candidates.
 * Prefers keeping the original unaffected room/faculty to minimize disruption.
 */
function findCandidatesForLecture(lecture, workingTimetable, nextFaculty, nextRooms, slots, allowTimeShift = true) {
  const others = workingTimetable.filter(l => l.id !== lecture.id);
  const candidates = [];

  const sameSlot = { start: lecture.start, end: lecture.end, label: formatRange(lecture.start, lecture.end) };
  const candidateSlots = [sameSlot];
  if (allowTimeShift && Array.isArray(slots)) {
    for (const s of slots) {
      if (s.start === lecture.start && s.end === lecture.end) continue;
      candidateSlots.push(s);
    }
  }

  for (const slot of candidateSlots) {
    const isShifted = slot.start !== lecture.start || slot.end !== lecture.end;

    // Class clash check
    const classBusy = others.some(
      l => l.className === lecture.className && overlaps(l.start, l.end, slot.start, slot.end)
    );
    if (classBusy) continue;

    // Valid faculty options
    const validFaculties = nextFaculty.filter(fac =>
      isResourceFreeForSlot(fac, slot.start, slot.end, others, 'faculty', lecture.id, lecture)
    );

    // Valid room options
    const validRooms = nextRooms.filter(rm => {
      if (lecture.isLab && rm.type !== 'lab') return false;
      return isResourceFreeForSlot(rm, slot.start, slot.end, others, 'room', lecture.id, lecture);
    });

    for (const fac of validFaculties) {
      for (const rm of validRooms) {
        const facChanged = fac.name !== lecture.faculty;
        const roomChanged = rm.name !== lecture.room;
        // Skip unchanged no-op if lecture is actually broken (already filtered by caller)
        let score = 0;
        if (!isShifted) score += 100;
        if (!facChanged) score += 40;
        if (!roomChanged) score += 25;
        if (facChanged && (fac.subjects || []).some(s => lecture.subject.toLowerCase().includes(s.toLowerCase()) || s.toLowerCase().includes(lecture.subject.toLowerCase()))) {
          score += 15;
        }
        // Prefer lower current load to distribute work fairly
        score -= getFacultyLoad(others, fac.name) * 5;
        if (lecture.isLab && rm.type === 'lab') score += 10;

        const reasons = [];
        if (facChanged) {
          reasons.push(`${fac.displayName || fac.name} has a recorded free period during ${formatRange(slot.start, slot.end)} and no overlapping class`);
        } else {
          reasons.push(`${fac.displayName || fac.name} remains available during ${formatRange(slot.start, slot.end)}`);
        }
        if (roomChanged) {
          reasons.push(`${rm.displayName || rm.name} (${rm.type === 'lab' ? 'compatible computer lab' : 'classroom'}) is free during ${formatRange(slot.start, slot.end)}`);
        } else {
          reasons.push(`${rm.displayName || rm.name} remains available and unchanged`);
        }
        if (isShifted) {
          reasons.push(`Moved from ${formatRange(lecture.start, lecture.end)} to ${formatRange(slot.start, slot.end)} because no valid same-slot ${lecture.isLab ? 'laboratory' : 'resource'} was available`);
        }

        candidates.push({
          lectureId: lecture.id,
          className: lecture.className,
          subject: lecture.subject,
          isLab: lecture.isLab,
          originalFaculty: lecture.faculty,
          newFaculty: fac.name,
          originalRoom: lecture.room,
          newRoom: rm.name,
          originalStart: lecture.start,
          originalEnd: lecture.end,
          originalTime: formatRange(lecture.start, lecture.end),
          newStart: slot.start,
          newEnd: slot.end,
          newTime: formatRange(slot.start, slot.end),
          timeShifted: isShifted,
          score,
          explanation: reasons.join('; ') + '.'
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * Full rescheduling planner for a disruption against the CURRENT state.
 * Never mutates `state`; returns a preview plan with independent validation results.
 */
function planReschedule(state, disruption) {
  const baseTimetable = clone(state.timetable);
  const { nextFaculty, nextRooms } = applyDisruptionToResources(state.faculty, state.rooms, disruption);
  const slots = state.meta && state.meta.slots ? state.meta.slots : [
    { start: 10, end: 11, label: '10–11' },
    { start: 11, end: 12, label: '11–12' },
    { start: 12, end: 13, label: '12–1' }
  ];

  // Identify lectures directly affected by this disruption
  const affectedLectures = identifyAffectedLectures(baseTimetable, disruption);

  // Also check if ANY previously modified lecture is newly invalidated
  const repairedEarlierIds = [];
  for (const lec of affectedLectures) {
    if (lec.modified) {
      repairedEarlierIds.push(lec.id);
    }
  }

  if (affectedLectures.length === 0) {
    return {
      status: 'no_impact',
      message: `No scheduled lectures are affected by "${disruption.resource}" being unavailable from ${formatDisplayHour(disruption.startTime)} to ${formatDisplayHour(disruption.endTime)}.`,
      disruption,
      affectedLectures: [],
      proposals: [],
      unresolved: [],
      repairedEarlierIds: [],
      candidateTimetable: baseTimetable,
      validation: validateTimetable(baseTimetable, nextFaculty, nextRooms, {
        previousTimetable: baseTimetable,
        strictAvailability: false
      }),
      sameSlotFound: true
    };
  }

  const workingTimetable = clone(baseTimetable);
  const proposals = [];
  const unresolved = [];
  let usedTimeShift = false;

  // Deterministic order: labs & constrained slots first (MRV heuristic)
  const ordered = [...affectedLectures].sort((a, b) => {
    if (a.isLab !== b.isLab) return a.isLab ? -1 : 1;
    return a.start - b.start;
  });

  for (const lec of ordered) {
    const sameSlotCandidates = findCandidatesForLecture(lec, workingTimetable, nextFaculty, nextRooms, slots, false);
    const allCandidates = sameSlotCandidates.length > 0
      ? sameSlotCandidates
      : findCandidatesForLecture(lec, workingTimetable, nextFaculty, nextRooms, slots, true);

    if (allCandidates.length === 0) {
      const reason = lec.isLab
        ? `No compatible computer laboratory and free faculty combination exists for ${lec.className} ${lec.subject} (${formatRange(lec.start, lec.end)} or alternate slots). Ordinary classrooms cannot host lab sessions.`
        : `No free replacement faculty or classroom is available for ${lec.className} ${lec.subject} (${formatRange(lec.start, lec.end)}). No resources were invented.`;
      unresolved.push({
        lectureId: lec.id,
        className: lec.className,
        subject: lec.subject,
        isLab: lec.isLab,
        faculty: lec.faculty,
        room: lec.room,
        time: formatRange(lec.start, lec.end),
        reason
      });
      continue;
    }

    const best = allCandidates[0];
    if (best.timeShifted) usedTimeShift = true;
    const isRepairingEarlier = Boolean(lec.modified);

    const alternatives = allCandidates.slice(1, 5).map(c => ({
      newFaculty: c.newFaculty,
      newRoom: c.newRoom,
      newStart: c.newStart,
      newEnd: c.newEnd,
      newTime: c.newTime,
      timeShifted: c.timeShifted,
      explanation: c.explanation
    }));

    // Update working timetable so subsequent affected lectures in the same disruption see this allocation
    const wIdx = workingTimetable.findIndex(l => l.id === lec.id);
    workingTimetable[wIdx] = {
      ...workingTimetable[wIdx],
      faculty: best.newFaculty,
      room: best.newRoom,
      start: best.newStart,
      end: best.newEnd,
      time: best.newTime,
      status: 'rescheduled',
      modified: true,
      changeReason: best.explanation
    };

    proposals.push({
      ...best,
      sameSlotUnavailable: sameSlotCandidates.length === 0,
      repairedEarlierChange: isRepairingEarlier,
      previousChangeNote: isRepairingEarlier
        ? `Earlier modification for ${lec.className} ${lec.subject} was invalidated by the new disruption (${disruption.reason || disruption.resource}) and has been repaired.`
        : null,
      alternatives
    });
  }

  // Run the INDEPENDENT validator on the full candidate timetable!
  const validation = validateTimetable(workingTimetable, nextFaculty, nextRooms, {
    previousTimetable: baseTimetable,
    strictAvailability: true
  });

  let status = 'solved';
  let message = `Found valid replacements for all ${proposals.length} affected lecture${proposals.length > 1 ? 's' : ''}.`;
  if (unresolved.length > 0 && proposals.length === 0) {
    status = 'no_solution';
    message = `No valid replacement exists for the ${unresolved.length} affected lecture${unresolved.length > 1 ? 's' : ''}. ClassRescue never invents teachers, classrooms, or free periods.`;
  } else if (unresolved.length > 0) {
    status = 'partial';
    message = `Found replacements for ${proposals.length} lecture(s), but ${unresolved.length} lecture(s) have no valid replacement.`;
  } else if (usedTimeShift) {
    message = `No same-slot replacement was available for a constrained session; found a valid time-shifted replacement across ${proposals.length} lecture(s).`;
  }

  return {
    status,
    message,
    disruption,
    affectedLectures: affectedLectures.map(l => ({
      id: l.id,
      className: l.className,
      subject: l.subject,
      isLab: l.isLab,
      faculty: l.faculty,
      room: l.room,
      start: l.start,
      end: l.end,
      time: formatRange(l.start, l.end),
      wasPreviouslyModified: Boolean(l.modified)
    })),
    proposals,
    unresolved,
    repairedEarlierIds,
    candidateTimetable: workingTimetable,
    nextFaculty,
    nextRooms,
    validation,
    sameSlotFound: !usedTimeShift
  };
}

/**
 * Re-run independent validation when a coordinator selects an alternative option
 * for one of the proposals in the UI before clicking Apply Changes.
 */
function revalidateWithSelections(state, disruption, selectedProposals) {
  const baseTimetable = clone(state.timetable);
  const { nextFaculty, nextRooms } = applyDisruptionToResources(state.faculty, state.rooms, disruption);
  const candidateTimetable = clone(baseTimetable);

  for (const prop of selectedProposals) {
    const idx = candidateTimetable.findIndex(l => l.id === prop.lectureId);
    if (idx === -1) continue;
    candidateTimetable[idx] = {
      ...candidateTimetable[idx],
      faculty: prop.newFaculty,
      room: prop.newRoom,
      start: Number(prop.newStart),
      end: Number(prop.newEnd),
      time: formatRange(prop.newStart, prop.newEnd),
      status: 'rescheduled',
      modified: true,
      changeReason: prop.explanation || 'Coordinator-selected valid replacement.'
    };
  }

  const validation = validateTimetable(candidateTimetable, nextFaculty, nextRooms, {
    previousTimetable: baseTimetable,
    strictAvailability: true
  });

  return { candidateTimetable, nextFaculty, nextRooms, validation };
}

module.exports = {
  identifyAffectedLectures,
  applyDisruptionToResources,
  planReschedule,
  revalidateWithSelections
};
