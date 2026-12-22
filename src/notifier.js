/**
 * Student Notification Generator
 *
 * Generates clear, separate announcements for each rescheduled class.
 * Supports multiple styles so "Regenerate Notice" produces a fresh tone while
 * keeping all exact factual details accurate.
 */

const { formatDisplayHour } = require('./validator');

function displayFaculty(name, facultyList = []) {
  const found = facultyList.find(f => f.name === name);
  return found && found.displayName ? found.displayName : `${name} Sir`;
}

function displayRoom(name, roomList = []) {
  const found = roomList.find(r => r.name === name);
  if (found && found.displayName) return found.displayName;
  return /^\d+$/.test(String(name)) ? `Room ${name}` : name;
}

function formatNoticeText(proposal, style = 0, facultyList = [], roomList = []) {
  const fac = displayFaculty(proposal.newFaculty, facultyList);
  const rm = displayRoom(proposal.newRoom, roomList);
  const startDisp = formatDisplayHour(proposal.newStart);
  const endDisp = formatDisplayHour(proposal.newEnd);
  const origStartDisp = formatDisplayHour(proposal.originalStart);
  const origEndDisp = formatDisplayHour(proposal.originalEnd);
  const cls = proposal.className;
  const subj = proposal.subject;

  const shiftClause = proposal.timeShifted
    ? ` (rescheduled from ${origStartDisp}–${origEndDisp})`
    : '';

  const variants = [
    // Style 0: Standard clear college notice (matches prompt example)
    `Attention ${cls} students: Your ${subj} lecture from ${startDisp} to ${endDisp}${shiftClause} will now be conducted by ${fac} in ${rm}.`,
    // Style 1: Formal academic notice
    `TIMETABLE UPDATE [${cls}] – Please note that today's ${subj} session (${startDisp} – ${endDisp}${shiftClause}) has been assigned to ${fac} at ${rm}. Students are requested to report on time.`,
    // Style 2: Concise mobile/WhatsApp alert
    `ClassRescue Alert (${cls}): ${subj} | ${startDisp}–${endDisp}${shiftClause} | Faculty: ${fac} | Venue: ${rm}. Please share with your classmates.`
  ];

  return variants[style % variants.length];
}

function generateNotifications(proposals, facultyList = [], roomList = [], disruptionId = null) {
  return proposals.map((prop, i) => ({
    id: `notif-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
    disruptionId,
    lectureId: prop.lectureId,
    className: prop.className,
    subject: prop.subject,
    time: `${formatDisplayHour(prop.newStart)} – ${formatDisplayHour(prop.newEnd)}`,
    newFaculty: prop.newFaculty,
    newRoom: prop.newRoom,
    originalFaculty: prop.originalFaculty,
    originalRoom: prop.originalRoom,
    styleIndex: 0,
    message: formatNoticeText(prop, 0, facultyList, roomList),
    createdAt: new Date().toISOString()
  }));
}

function regenerateNotification(notification, facultyList = [], roomList = [], proposalSnapshot = null) {
  const nextStyle = ((notification.styleIndex || 0) + 1) % 3;
  const prop = proposalSnapshot || {
    className: notification.className,
    subject: notification.subject,
    newFaculty: notification.newFaculty,
    newRoom: notification.newRoom,
    newStart: notification.newStart,
    newEnd: notification.newEnd,
    originalStart: notification.originalStart,
    originalEnd: notification.originalEnd,
    timeShifted: notification.timeShifted
  };

  // Fallback if hour integers weren't stored on old notification
  let updatedMessage;
  if (prop.newStart !== undefined && prop.newEnd !== undefined) {
    updatedMessage = formatNoticeText(prop, nextStyle, facultyList, roomList);
  } else {
    const fac = displayFaculty(notification.newFaculty, facultyList);
    const rm = displayRoom(notification.newRoom, roomList);
    const variants = [
      `Attention ${notification.className} students: Your ${notification.subject} lecture from ${notification.time} will now be conducted by ${fac} in ${rm}.`,
      `TIMETABLE UPDATE [${notification.className}] – Please note that today's ${notification.subject} session (${notification.time}) has been assigned to ${fac} at ${rm}. Students are requested to report on time.`,
      `ClassRescue Alert (${notification.className}): ${notification.subject} | ${notification.time} | Faculty: ${fac} | Venue: ${rm}. Please share with your classmates.`
    ];
    updatedMessage = variants[nextStyle];
  }

  return {
    ...notification,
    styleIndex: nextStyle,
    message: updatedMessage,
    regeneratedAt: new Date().toISOString()
  };
}

module.exports = {
  formatNoticeText,
  generateNotifications,
  regenerateNotification
};
