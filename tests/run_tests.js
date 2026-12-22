/**
 * Automated Verification Suite for All 7 Required ClassRescue Test Scenarios
 * Run: npm test
 */

const assert = require('assert');
const { initState, clone } = require('../src/store');
const { demoParseDisruption } = require('../src/aiParser');
const { planReschedule } = require('../src/scheduler');
const { validateManualAssignment } = require('../src/validator');
const { generateNotifications } = require('../src/notifier');

function run() {
  let passed = 0;
  function test(name, fn) {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  }

  console.log('\nRunning ClassRescue Core Engine Tests...\n');

  // Helper to apply a plan onto an in-memory state (mirroring server.js /api/disruption/apply)
  function applyPlanInMemory(state, plan) {
    assert.strictEqual(plan.validation.valid, true, 'Cannot apply invalid plan');
    const next = clone(state);
    next.timetable = clone(plan.candidateTimetable);
    next.faculty = clone(plan.nextFaculty);
    next.rooms = clone(plan.nextRooms);
    for (const p of plan.proposals) {
      const l = next.timetable.find(x => x.id === p.lectureId);
      if (l) {
        l.modified = true;
        l.status = 'rescheduled';
      }
    }
    return next;
  }

  // TEST 1: "Patil sir is on leave after 11."
  let stateAfterTest1;
  test('TEST 1: Patil sir is on leave after 11.', () => {
    const state = initState();
    const parsed = demoParseDisruption('Patil sir is on leave after 11.', state);
    assert.strictEqual(parsed.structured.resource, 'Patil');
    assert.strictEqual(parsed.structured.resourceType, 'faculty');
    assert.strictEqual(parsed.structured.startTime, 11);
    assert.strictEqual(parsed.structured.endTime, 13);
    assert.strictEqual(parsed.structured.needsClarification, false);

    const plan = planReschedule(state, parsed.structured);
    assert.strictEqual(plan.affectedLectures.length, 1);
    assert.strictEqual(plan.affectedLectures[0].className, 'SY-B');
    assert.strictEqual(plan.affectedLectures[0].subject, 'DSA');
    assert.strictEqual(plan.affectedLectures[0].time, '11–12');
    assert.strictEqual(plan.status, 'solved');
    assert.strictEqual(plan.validation.valid, true);
    assert.ok(['Deshmukh', 'Joshi'].includes(plan.proposals[0].newFaculty));
    assert.notStrictEqual(plan.proposals[0].newFaculty, 'Kulkarni'); // Kulkarni is busy 11-12!

    const notices = generateNotifications(plan.proposals, plan.nextFaculty, plan.nextRooms);
    assert.strictEqual(notices.length, 1);
    assert.ok(notices[0].message.includes('SY-B'));
    assert.ok(notices[0].message.includes('DSA'));

    stateAfterTest1 = applyPlanInMemory(state, plan);
  });

  // TEST 2: "Lab 2 PCs are down today."
  test('TEST 2: Lab 2 PCs are down today. (lab compatibility enforced)', () => {
    const state = initState();
    const parsed = demoParseDisruption('Lab 2 PCs are down today.', state);
    assert.strictEqual(parsed.structured.resource, 'Lab 2');
    assert.strictEqual(parsed.structured.resourceType, 'room');
    assert.strictEqual(parsed.structured.startTime, 10);
    assert.strictEqual(parsed.structured.endTime, 13);

    const plan = planReschedule(state, parsed.structured);
    assert.strictEqual(plan.affectedLectures.length, 1);
    assert.strictEqual(plan.affectedLectures[0].subject, 'DBMS Lab');
    assert.strictEqual(plan.proposals.length, 1);
    // Must NEVER assign ordinary classroom 303 to a Lab session!
    assert.strictEqual(plan.proposals[0].newRoom, 'Lab 1');
    assert.strictEqual(plan.proposals[0].newStart, 12);
    assert.strictEqual(plan.proposals[0].newEnd, 13);
    assert.strictEqual(plan.proposals[0].timeShifted, true);
    assert.strictEqual(plan.validation.valid, true);
  });

  // TEST 3: "Room 302 is unavailable from 12 PM."
  test('TEST 3: Room 302 is unavailable from 12 PM.', () => {
    const state = initState();
    const parsed = demoParseDisruption('Room 302 is unavailable from 12 PM.', state);
    assert.strictEqual(parsed.structured.resource, '302');
    assert.strictEqual(parsed.structured.startTime, 12);
    assert.strictEqual(parsed.structured.endTime, 13);

    const plan = planReschedule(state, parsed.structured);
    assert.strictEqual(plan.affectedLectures.length, 1);
    assert.strictEqual(plan.affectedLectures[0].className, 'SY-B');
    assert.strictEqual(plan.affectedLectures[0].subject, 'Maths');
    assert.strictEqual(plan.proposals[0].newRoom, '303');
    assert.strictEqual(plan.validation.valid, true);
  });

  // TEST 4: "All teachers are unavailable."
  test('TEST 4: All teachers are unavailable. (no invented resources)', () => {
    const state = initState();
    const parsed = demoParseDisruption('All teachers are unavailable.', state);
    assert.strictEqual(parsed.structured.resource, 'ALL_FACULTY');

    const plan = planReschedule(state, parsed.structured);
    assert.strictEqual(plan.status, 'no_solution');
    assert.strictEqual(plan.proposals.length, 0);
    assert.strictEqual(plan.unresolved.length, 4);
    assert.strictEqual(plan.validation.valid, false);
  });

  // TEST 5: "Patil sir is unavailable." (missing time period)
  test('TEST 5: Patil sir is unavailable. (asks clarification)', () => {
    const state = initState();
    const parsed = demoParseDisruption('Patil sir is unavailable.', state);
    assert.strictEqual(parsed.structured.needsClarification, true);
    assert.strictEqual(parsed.structured.startTime, null);
    assert.strictEqual(parsed.structured.endTime, null);
    assert.ok(parsed.structured.clarificationQuestion.toLowerCase().includes('time'));
  });

  // TEST 6: Second disruption after applying first solution
  test('TEST 6: Multiple disruptions preserve earlier valid changes.', () => {
    assert.ok(stateAfterTest1, 'State from Test 1 required');
    const firstMod = stateAfterTest1.timetable.find(l => l.id === 'lec-3');
    const firstNewFac = firstMod.faculty;
    assert.notStrictEqual(firstNewFac, 'Patil');

    const parsed2 = demoParseDisruption('Lab 2 PCs are down today.', stateAfterTest1);
    const plan2 = planReschedule(stateAfterTest1, parsed2.structured);
    assert.strictEqual(plan2.status, 'solved');
    assert.strictEqual(plan2.validation.valid, true);

    const stateAfterTest2 = applyPlanInMemory(stateAfterTest1, plan2);
    // Earlier modification to SY-B DSA must STILL be preserved!
    const preserved = stateAfterTest2.timetable.find(l => l.id === 'lec-3');
    assert.strictEqual(preserved.faculty, firstNewFac);
    assert.strictEqual(preserved.modified, true);
    // Second modification to SY-A DBMS Lab must also be applied cleanly!
    const labMod = stateAfterTest2.timetable.find(l => l.id === 'lec-2');
    assert.strictEqual(labMod.room, 'Lab 1');
    assert.strictEqual(labMod.modified, true);
  });

  // TEST 7: Attempt conflicting teacher/room/lab assignment
  test('TEST 7: Independent clash detector rejects conflicts.', () => {
    const state = initState();
    // Try assigning Kulkarni (already teaching SY-A DBMS Lab at 11-12) to SY-B DSA at 11-12
    const facClash = validateManualAssignment(state, {
      lectureId: 'lec-3',
      faculty: 'Kulkarni',
      room: '302',
      start: 11,
      end: 12
    });
    assert.strictEqual(facClash.valid, false);
    assert.ok(facClash.errors.some(e => e.type === 'FACULTY_CLASH'));
    assert.ok(facClash.suggestions.length > 0);

    // Try assigning Room 302 (occupied by SY-B DSA at 11-12) to SY-A DBMS Lab (also non-lab!)
    const roomLabClash = validateManualAssignment(state, {
      lectureId: 'lec-2',
      faculty: 'Kulkarni',
      room: '302',
      start: 11,
      end: 12
    });
    assert.strictEqual(roomLabClash.valid, false);
    assert.ok(roomLabClash.errors.some(e => e.type === 'ROOM_CLASH'));
    assert.ok(roomLabClash.errors.some(e => e.type === 'LAB_INCOMPATIBLE'));
  });

  console.log(`\nAll ${passed} tests PASSED!\n`);
}

run();
