/* ClassRescue – Frontend SPA Controller */
(() => {
  'use strict';

  const PAGE_TITLES = {
    dashboard: 'Dashboard',
    timetable: "Today's Timetable",
    reschedule: 'AI Rescheduling',
    faculty: 'Faculty Management',
    rooms: 'Classroom Management',
    notifications: 'Student Notifications',
    history: 'Change History'
  };

  let appState = null;
  let timetableView = 'updated'; // 'updated' | 'original'
  let pendingPlan = null;        // Active AI/scheduler plan preview
  let clarificationContext = null;

  // Searchable multi-class selection state (displays ONLY ONE division timetable at a time)
  const DEFAULT_CLASS_OPTIONS = ['SY-A', 'SY-B', 'SY-C', 'SY-D'];
  let customClasses = [];
  let selectedClasses = ['SY-A', 'SY-B', 'SY-C', 'SY-D'];
  let activeClass = 'SY-A';

  function getAvailableClasses() {
    const fromMeta = appState && appState.meta && Array.isArray(appState.meta.divisions) ? appState.meta.divisions : [];
    const fromTimetable = appState ? appState.timetable.map(l => l.className) : [];
    const fromOriginal = appState && appState.originalTimetable ? appState.originalTimetable.map(l => l.className) : [];
    return [...new Set([...DEFAULT_CLASS_OPTIONS, ...fromMeta, ...fromTimetable, ...fromOriginal, ...customClasses])];
  }

  function addClassToSelection(rawName) {
    const name = String(rawName || '').trim().toUpperCase();
    if (!name) return;
    if (!getAvailableClasses().some(c => c.toUpperCase() === name)) {
      customClasses.push(name);
    }
    const existing = getAvailableClasses().find(c => c.toUpperCase() === name) || name;
    if (!selectedClasses.includes(existing)) {
      selectedClasses.push(existing);
    }
    activeClass = existing;
    renderClassSelector();
    renderTimetablePage();
  }

  function removeClassFromSelection(name) {
    selectedClasses = selectedClasses.filter(c => c !== name);
    if (activeClass === name) {
      activeClass = selectedClasses.length > 0 ? selectedClasses[0] : null;
    }
    renderClassSelector();
    renderTimetablePage();
  }

  function renderClassDropdown(query = '') {
    const dd = $('#classDropdown');
    if (!dd) return;
    const q = query.trim().toLowerCase();
    const all = getAvailableClasses();
    const matches = all.filter(c => !q || c.toLowerCase().includes(q));
    const exactExists = all.some(c => c.toLowerCase() === q);

    let html = matches.map(cls => {
      const isSel = selectedClasses.includes(cls);
      const count = appState ? appState.timetable.filter(l => l.className === cls).length : 0;
      return `
        <button type="button" class="class-option ${isSel ? 'selected' : ''}" data-pick-class="${esc(cls)}">
          <span><strong>${esc(cls)}</strong> <span class="muted small">${count > 0 ? `(${count} lecture${count > 1 ? 's' : ''})` : '(No lectures scheduled)'}</span></span>
          <span class="small">${isSel ? '✓ Selected' : '+ Select'}</span>
        </button>
      `;
    }).join('');

    if (q && !exactExists) {
      html += `<button type="button" class="class-option class-option-add" data-pick-class="${esc(query.trim().toUpperCase())}">+ Add "${esc(query.trim().toUpperCase())}" as a new class</button>`;
    }

    if (!html) {
      html = `<div class="muted small" style="padding:10px;">No matching classes found.</div>`;
    }

    dd.innerHTML = html;
    dd.querySelectorAll('[data-pick-class]').forEach(btn => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        addClassToSelection(btn.dataset.pickClass);
        $('#classSearchInput').value = '';
        dd.classList.add('hidden');
      });
    });
  }

  function renderClassSelector() {
    const bar = $('#selectedClassesBar');
    if (!bar) return;

    if (selectedClasses.length === 0) {
      bar.innerHTML = `<span class="muted small">No classes selected. Search and select one or more classes above to view a timetable.</span>`;
      return;
    }

    bar.innerHTML = `<span class="tiny-label">Selected Classes (click one to view):</span>` + selectedClasses.map(cls => `
      <span class="class-chip ${activeClass === cls ? 'active' : ''}" data-activate-class="${esc(cls)}" role="button" tabindex="0" title="View ${esc(cls)} timetable">
        <span>${esc(cls)}</span>
        <button type="button" class="class-chip-remove" data-remove-class="${esc(cls)}" aria-label="Remove ${esc(cls)}">&times;</button>
      </span>
    `).join('');

    bar.querySelectorAll('[data-activate-class]').forEach(chip => {
      chip.addEventListener('click', (e) => {
        if (e.target.closest('[data-remove-class]')) return;
        activeClass = chip.dataset.activateClass;
        renderClassSelector();
        renderTimetablePage();
      });
    });

    bar.querySelectorAll('[data-remove-class]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeClassFromSelection(btn.dataset.removeClass);
      });
    });
  }

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatHour(h) {
    const n = Number(h);
    if (n === 12) return '12';
    return n > 12 ? String(n - 12) : String(n);
  }

  function formatPeriod(p) {
    return `${formatHour(p.start)}–${formatHour(p.end)}`;
  }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function showToast(msg, type = 'info') {
    const container = $('#toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return { status: res.status, ok: res.ok, data };
  }

  function navigateTo(page) {
    $$('.nav-item').forEach(btn => btn.classList.toggle('active', btn.dataset.page === page));
    $$('.page').forEach(sec => sec.classList.toggle('active', sec.id === `page-${page}`));
    $('#pageTitle').textContent = PAGE_TITLES[page] || 'ClassRescue';
    $('#sidebar').classList.remove('open');
    $('#sidebarBackdrop').classList.remove('open');
  }

  async function loadState() {
    try {
      const { data } = await api('/api/state');
      appState = data;
      renderAll();
    } catch (err) {
      showToast('Failed to load state: ' + err.message, 'error');
    }
  }

  function renderAll() {
    if (!appState) return;
    // Header & Sidebar metadata
    $('#todayDateLabel').textContent = new Date().toLocaleDateString('en-IN', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }) + ` • ${appState.meta?.academicTerm || 'Academic Year 2026–27'}`;

    const aiLabel = appState.aiStatus?.label || 'Built-in NLP Parser';
    $('#aiModeChip').textContent = appState.aiStatus?.geminiConfigured ? 'AI: Gemini API Active' : 'AI: Smart NLP Active';
    $('#dashboardAiLabel').textContent = aiLabel;
    $('#rescheduleAiBadge').textContent = aiLabel;

    const badge = $('#systemStatusBadge');
    if (appState.currentValidation?.valid) {
      badge.className = 'status-pill status-green';
      badge.textContent = 'All constraints valid';
    } else {
      badge.className = 'status-pill status-red';
      badge.textContent = 'Constraint conflict detected';
    }

    const notifCount = appState.notifications?.length || 0;
    const notifBadge = $('#notifBadge');
    notifBadge.textContent = String(notifCount);
    notifBadge.classList.toggle('hidden', notifCount === 0);

    renderDashboard();
    renderTimetablePage();
    renderFacultyPage();
    renderRoomsPage();
    renderNotificationsPage();
    renderHistoryPage();
    populateClashTester();
  }

  function renderTimetableRow(lec, isOriginalView = false, includeClassCol = true) {
    const isMod = !isOriginalView && lec.modified;
    const facChanged = isMod && lec.originalFaculty && lec.originalFaculty !== lec.faculty;
    const roomChanged = isMod && lec.originalRoom && lec.originalRoom !== lec.room;
    const timeChanged = isMod && lec.originalStart !== undefined && (lec.originalStart !== lec.start || lec.originalEnd !== lec.end);
    const origTime = lec.originalStart !== undefined ? `${formatHour(lec.originalStart)}–${formatHour(lec.originalEnd)}` : lec.time;

    const timeCell = timeChanged
      ? `<span class="diff-old">${esc(origTime)}</span><span class="diff-new">${esc(lec.time)}</span>`
      : `<strong>${esc(lec.time)}</strong>`;

    const facCell = facChanged
      ? `<span class="diff-old">${esc(lec.originalFaculty)}</span><span class="diff-new">${esc(lec.faculty)}</span>`
      : esc(lec.faculty);

    const roomCell = roomChanged
      ? `<span class="diff-old">${esc(lec.originalRoom)}</span><span class="diff-new">${esc(lec.room)}</span>`
      : esc(lec.room);

    const statusBadge = isMod
      ? `<span class="badge badge-green">Rescheduled</span>`
      : `<span class="badge badge-blue">${isOriginalView ? 'Original' : 'Scheduled'}</span>`;

    const labBadge = lec.isLab ? ` <span class="badge badge-purple">Lab</span>` : '';

    return `
      <tr class="${isMod ? 'row-modified' : ''}">
        <td>${timeCell}</td>
        ${includeClassCol ? `<td><strong>${esc(lec.className)}</strong></td>` : ''}
        <td>${esc(lec.subject)}${labBadge}</td>
        <td>${facCell}</td>
        <td>${roomCell}</td>
        <td>${statusBadge}</td>
      </tr>
    `;
  }

  function renderDashboard() {
    const s = appState.stats;
    const kpis = [
      { label: 'Total Classes Today', value: s.totalClasses, meta: '10 AM – 1 PM window', cls: '' },
      { label: 'Total Faculty', value: s.totalFaculty, meta: 'Active teaching staff', cls: '' },
      { label: 'Available Faculty', value: s.availableFaculty, meta: `of ${s.totalFaculty} not fully down`, cls: 'kpi-green' },
      { label: 'Available Classrooms', value: s.availableRooms, meta: `of ${s.totalRooms} rooms & labs`, cls: 'kpi-green' },
      { label: 'Reported Disruptions', value: s.reportedDisruptions, meta: s.reportedDisruptions ? 'Handled safely' : 'No disruptions yet', cls: s.reportedDisruptions ? 'kpi-orange' : '' },
      { label: 'Rescheduled Classes', value: s.rescheduledClasses, meta: 'Validated zero-clash', cls: 'kpi-purple' }
    ];

    $('#kpiGrid').innerHTML = kpis.map(k => `
      <div class="kpi-card ${k.cls}">
        <span class="kpi-label">${esc(k.label)}</span>
        <span class="kpi-value">${esc(k.value)}</span>
        <span class="kpi-meta">${esc(k.meta)}</span>
      </div>
    `).join('');

    $('#dashboardTimetableBody').innerHTML = appState.timetable.map(l => renderTimetableRow(l, false)).join('');

    // Recent disruptions
    const disList = appState.disruptions || [];
    $('#recentDisruptions').innerHTML = disList.length === 0
      ? `<div class="muted small">No disruptions reported yet. Use AI Rescheduling to report one.</div>`
      : disList.slice(0, 4).map(d => `
        <div class="activity-item">
          <strong>${esc(d.resource)} (${formatPeriod({ start: d.startTime, end: d.endTime })})</strong>
          <div class="muted small">${esc(d.reason)} • "${esc(d.rawMessage)}"</div>
          <div class="mt-8"><span class="badge badge-orange">${d.affectedCount} class(es) updated</span> <span class="muted small">${formatTimestamp(d.createdAt)}</span></div>
        </div>
      `).join('');

    // Recent schedule modifications
    const mods = appState.timetable.filter(l => l.modified);
    $('#recentModifications').innerHTML = mods.length === 0
      ? `<div class="muted small">No timetable modifications applied yet.</div>`
      : mods.map(m => `
        <div class="activity-item">
          <strong>${esc(m.className)} – ${esc(m.subject)} (${esc(m.time)})</strong>
          <div class="small">Faculty: <span class="diff-old">${esc(m.originalFaculty)}</span> <span class="diff-new">${esc(m.faculty)}</span> • Room: <span class="diff-old">${esc(m.originalRoom)}</span> <span class="diff-new">${esc(m.room)}</span></div>
          <div class="muted small mt-8">${esc(m.changeReason || 'Validated replacement applied.')}</div>
        </div>
      `).join('');
  }

  function isPracticalEntry(lec) {
    return lec.lectureType === 'practical' || Boolean(lec.isLab);
  }

  function renderLectureDetailRow(lec, isOriginalView = false, isPractical = false) {
    const isMod = !isOriginalView && lec.modified;
    const facChanged = isMod && lec.originalFaculty && lec.originalFaculty !== lec.faculty;
    const roomChanged = isMod && lec.originalRoom && lec.originalRoom !== lec.room;
    const timeChanged = isMod && lec.originalStart !== undefined && (lec.originalStart !== lec.start || lec.originalEnd !== lec.end);
    const origTime = lec.originalStart !== undefined ? `${formatHour(lec.originalStart)}–${formatHour(lec.originalEnd)}` : lec.time;
    const duration = lec.duration || `${Math.max(1, Number(lec.end) - Number(lec.start))} hr`;
    const dateStr = lec.date || new Date().toISOString().slice(0, 10);
    const typeKey = lec.lectureType || (lec.isLab ? 'practical' : 'regular');

    const timeCell = timeChanged
      ? `<span class="diff-old">${esc(origTime)}</span><span class="diff-new">${esc(lec.time)}</span>`
      : `<strong>${esc(lec.time)}</strong>`;

    const facCell = facChanged
      ? `<span class="diff-old">${esc(lec.originalFaculty)}</span><span class="diff-new">${esc(lec.faculty)}</span>`
      : esc(lec.faculty);

    const roomCell = roomChanged
      ? `<span class="diff-old">${esc(lec.originalRoom)}</span><span class="diff-new">${esc(lec.room)}</span>`
      : esc(lec.room);

    const typeBadge = typeKey === 'practical'
      ? `<span class="badge badge-purple">Practical</span>`
      : typeKey === 'extra'
        ? `<span class="badge badge-orange">Extra Lecture</span>`
        : `<span class="badge badge-blue">Regular</span>`;

    const statusBadge = isMod
      ? `<span class="badge badge-green">Rescheduled</span>`
      : isOriginalView
        ? `<span class="badge badge-gray">Original</span>`
        : '';

    const actionsHtml = isOriginalView
      ? `<span class="muted small">Read-only</span>`
      : `<div class="action-btn-group">
          <button type="button" class="btn btn-outline btn-sm" data-edit-lecture="${esc(lec.id)}">Edit</button>
          <button type="button" class="btn btn-sm btn-danger-ghost" data-delete-lecture="${esc(lec.id)}">Delete</button>
        </div>`;

    return `
      <tr class="${isMod ? 'row-modified' : ''}">
        <td>
          ${timeCell}
          <div class="lecture-meta-line">${esc(duration)} • ${esc(dateStr)}</div>
        </td>
        <td>
          <strong>${esc(lec.subject)}</strong>
          ${lec.notes ? `<div class="lecture-meta-line">${esc(lec.notes)}</div>` : ''}
        </td>
        ${isPractical ? `<td>${lec.batch ? `<span class="badge badge-gray">${esc(lec.batch)}</span>` : '<span class="muted small">All</span>'}</td>` : ''}
        <td>${facCell}</td>
        <td>${roomCell}</td>
        <td><div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">${typeBadge}${statusBadge}</div></td>
        <td>${actionsHtml}</td>
      </tr>
    `;
  }

  function renderTimetablePage() {
    renderClassSelector();

    // Populate filter dropdowns once per state load while preserving selected values
    const facSel = $('#filterFaculty');
    const prevFac = facSel.value;
    const facNames = [...new Set(appState.faculty.map(f => f.name))];
    facSel.innerHTML = `<option value="">All Faculty</option>` + facNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    facSel.value = prevFac;

    const rmSel = $('#filterRoom');
    const prevRm = rmSel.value;
    const rmNames = [...new Set(appState.rooms.map(r => r.name))];
    rmSel.innerHTML = `<option value="">All Rooms</option>` + rmNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    rmSel.value = prevRm;

    const banner = $('#activeClassBanner');
    const switcher = $('#activeClassSwitcher');
    const heading = $('#singleTimetableHeading');

    if (!activeClass) {
      banner.classList.add('hidden');
      heading.textContent = 'Division Timetable';
      $('#lectureCountBadge').textContent = '0';
      $('#practicalCountBadge').textContent = '0';
      $('#fullTimetableBody').innerHTML = `<tr><td colspan="6" class="empty-class-state">Select a division above to display its timetable. Only one division timetable is shown at a time.</td></tr>`;
      $('#practicalsTableBody').innerHTML = `<tr><td colspan="7" class="empty-class-state">Select a division above to view its practical sessions.</td></tr>`;
      return;
    }

    banner.classList.remove('hidden');
    $('#activeClassLabel').textContent = activeClass;
    heading.textContent = `${activeClass} Division Timetable`;

    switcher.innerHTML = selectedClasses.map(cls =>
      `<option value="${esc(cls)}" ${cls === activeClass ? 'selected' : ''}>${esc(cls)}</option>`
    ).join('');

    const fFac = facSel.value;
    const fRm = rmSel.value;
    const fTime = $('#filterTime').value;

    const isOrig = timetableView === 'original';
    const source = isOrig ? (appState.originalTimetable || appState.timetable) : appState.timetable;

    // STRICTLY show only the single activeClass timetable
    const filtered = source.filter(l => {
      if (l.className !== activeClass) return false;
      if (fFac && l.faculty !== fFac) return false;
      if (fRm && l.room !== fRm) return false;
      if (fTime && l.time !== fTime) return false;
      return true;
    });

    const regularLectures = filtered.filter(l => !isPracticalEntry(l));
    const practicalSessions = filtered.filter(l => isPracticalEntry(l));

    $('#lectureCountBadge').textContent = String(regularLectures.length);
    $('#practicalCountBadge').textContent = String(practicalSessions.length);

    $('#fullTimetableBody').innerHTML = regularLectures.length === 0
      ? `<tr><td colspan="6" class="empty-class-state">No regular or extra lectures scheduled for <strong>${esc(activeClass)}</strong>. Click <strong>+ Add Extra Lecture</strong> to add one.</td></tr>`
      : regularLectures.map(l => renderLectureDetailRow(l, isOrig, false)).join('');

    $('#practicalsTableBody').innerHTML = practicalSessions.length === 0
      ? `<tr><td colspan="7" class="empty-class-state">No practical sessions scheduled for <strong>${esc(activeClass)}</strong>. Click <strong>+ Add Practical</strong> to add one.</td></tr>`
      : practicalSessions.map(l => renderLectureDetailRow(l, isOrig, true)).join('');

    $$('[data-edit-lecture]').forEach(btn => {
      btn.addEventListener('click', () => {
        const found = appState.timetable.find(x => x.id === btn.dataset.editLecture);
        if (found) openLectureModal({ mode: 'edit', lecture: found });
      });
    });

    $$('[data-delete-lecture]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const found = appState.timetable.find(x => x.id === btn.dataset.deleteLecture);
        if (!found) return;
        if (!confirm(`Delete "${found.subject}" (${found.className}, ${found.time})?`)) return;
        try {
          await api(`/api/lectures/${encodeURIComponent(found.id)}`, { method: 'DELETE' });
          showToast(`Deleted "${found.subject}" from ${found.className}.`, 'success');
          await loadState();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  function populateClashTester() {
    $('#ctLecture').innerHTML = appState.timetable.map(l =>
      `<option value="${esc(l.id)}">${esc(l.className)} – ${esc(l.subject)} (${esc(l.time)})</option>`
    ).join('');
    $('#ctFaculty').innerHTML = appState.faculty.map(f =>
      `<option value="${esc(f.name)}">${esc(f.name)}</option>`
    ).join('');
    $('#ctRoom').innerHTML = appState.rooms.map(r =>
      `<option value="${esc(r.name)}">${esc(r.displayName || r.name)} (${esc(r.type)})</option>`
    ).join('');
  }

  function renderFacultyPage() {
    $('#facultyTableBody').innerHTML = appState.faculty.map(f => {
      const assigned = appState.timetable.filter(l => l.faculty === f.name);
      const freeStr = (f.freePeriods || []).length
        ? f.freePeriods.map(formatPeriod).join(', ')
        : 'None recorded';
      const unavail = f.unavailablePeriods || [];
      const isDown = f.status === 'unavailable' || unavail.length > 0;
      const statusHtml = isDown
        ? `<span class="badge badge-red">Unavailable ${unavail.map(formatPeriod).join(', ')}</span>`
        : `<span class="badge badge-green">Available</span>`;

      return `
        <tr>
          <td><strong>${esc(f.displayName || f.name)}</strong><div class="muted small">${esc((f.subjects || []).join(', '))}</div></td>
          <td>${esc(f.department || '—')}</td>
          <td>${esc(freeStr)}</td>
          <td>${assigned.length ? assigned.map(a => `<span class="badge badge-blue">${esc(a.className)} ${esc(a.subject)} (${esc(a.time)})</span>`).join(' ') : '<span class="muted small">None</span>'}</td>
          <td>${statusHtml}</td>
          <td><button class="btn btn-outline btn-sm" data-edit-faculty="${esc(f.id)}">Edit</button></td>
        </tr>
      `;
    }).join('');

    $$('[data-edit-faculty]').forEach(btn => {
      btn.addEventListener('click', () => openEditFacultyModal(btn.dataset.editFaculty));
    });
  }

  function renderRoomCard(r) {
    const assigned = appState.timetable.filter(l => l.room === r.name);
    const unavail = r.unavailablePeriods || [];
    const isDown = r.status === 'unavailable' || r.status === 'maintenance' || unavail.length > 0;
    const freeStr = (r.freePeriods || []).length ? r.freePeriods.map(formatPeriod).join(', ') : 'None recorded';

    return `
      <div class="resource-card ${isDown ? 'down' : ''}">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${esc(r.displayName || r.name)}</strong>
            <span class="badge ${r.type === 'lab' ? 'badge-purple' : 'badge-blue'}">${r.type === 'lab' ? 'Computer Lab' : 'Classroom'}</span>
            ${isDown ? `<span class="badge badge-red">${r.status === 'maintenance' ? 'Maintenance' : 'Unavailable'} ${unavail.map(formatPeriod).join(', ')}</span>` : `<span class="badge badge-green">Available</span>`}
          </div>
          <div class="muted small mt-8">Capacity: ${esc(r.capacity || 60)} • Recorded Free: ${esc(freeStr)}</div>
          <div class="small mt-8"><strong>Current Allocation:</strong> ${assigned.length ? assigned.map(a => `${esc(a.className)} ${esc(a.subject)} (${esc(a.time)})`).join(', ') : '<span class="muted">None</span>'}</div>
          ${r.notes ? `<div class="muted small mt-8">${esc(r.notes)}</div>` : ''}
        </div>
        <button class="btn btn-outline btn-sm" data-edit-room="${esc(r.id)}">Edit</button>
      </div>
    `;
  }

  function renderRoomsPage() {
    $('#ordinaryRoomsList').innerHTML = appState.rooms.filter(r => r.type !== 'lab').map(renderRoomCard).join('');
    $('#labRoomsList').innerHTML = appState.rooms.filter(r => r.type === 'lab').map(renderRoomCard).join('');

    $$('[data-edit-room]').forEach(btn => {
      btn.addEventListener('click', () => openEditRoomModal(btn.dataset.editRoom));
    });
  }

  function renderNotificationsPage() {
    const list = appState.notifications || [];
    if (list.length === 0) {
      $('#notificationsList').innerHTML = `<div class="muted">No student notifications generated yet. Reschedule a disrupted class to generate separate announcements automatically.</div>`;
      return;
    }
    $('#notificationsList').innerHTML = list.map(n => `
      <div class="notice-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div>
            <span class="badge badge-green">${esc(n.className)}</span>
            <strong>${esc(n.subject)}</strong>
            <span class="muted small">• ${esc(n.time)} • Faculty: ${esc(n.newFaculty)} • Room: ${esc(n.newRoom)}</span>
          </div>
          <span class="muted small">${formatTimestamp(n.createdAt)}</span>
        </div>
        <div class="notice-quote">${esc(n.message)}</div>
        <div class="notice-actions">
          <button class="btn btn-primary btn-sm" data-copy-notice="${esc(n.id)}">Copy Notice</button>
          <button class="btn btn-outline btn-sm" data-regen-notice="${esc(n.id)}">Regenerate Notice</button>
        </div>
      </div>
    `).join('');

    $$('[data-copy-notice]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const found = appState.notifications.find(x => x.id === btn.dataset.copyNotice);
        if (!found) return;
        try {
          await navigator.clipboard.writeText(found.message);
          showToast(`Copied notice for ${found.className}!`, 'success');
        } catch {
          showToast('Copy failed – select text manually.', 'error');
        }
      });
    });

    $$('[data-regen-notice]').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          const { data } = await api(`/api/notifications/${encodeURIComponent(btn.dataset.regenNotice)}/regenerate`, { method: 'POST' });
          const idx = appState.notifications.findIndex(x => x.id === btn.dataset.regenNotice);
          if (idx !== -1) appState.notifications[idx] = data.notification;
          renderNotificationsPage();
          showToast('Notice regenerated with alternate tone.', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  function renderHistoryPage() {
    const hist = appState.history || [];
    if (hist.length === 0) {
      $('#historyList').innerHTML = `<div class="muted">No schedule changes recorded yet. Applied rescheduling actions will appear here with full before/after snapshots.</div>`;
      return;
    }
    $('#historyList').innerHTML = hist.map(h => `
      <div class="history-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
          <div>
            <strong>"${esc(h.disruption.rawMessage)}"</strong>
            <div class="muted small">Resource: ${esc(h.disruption.resource)} (${esc(h.disruption.resourceType)}) • ${formatPeriod({ start: h.disruption.startTime, end: h.disruption.endTime })} • Reason: ${esc(h.disruption.reason)}</div>
          </div>
          <div style="text-align:right;">
            <span class="badge ${h.validation?.valid ? 'badge-green' : 'badge-red'}">${h.validation?.valid ? 'Validation Passed' : 'Validation Failed'}</span>
            <div class="muted small mt-8">${formatTimestamp(h.createdAt)}</div>
          </div>
        </div>
        <div class="mt-16">
          ${h.affectedClasses.map(c => `
            <div class="activity-item" style="margin-bottom:8px;">
              <strong>${esc(c.className)} – ${esc(c.subject)} (${esc(c.time)}) ${c.repairedEarlierChange ? '<span class="badge badge-orange">Repaired Earlier Change</span>' : ''}</strong>
              <div class="small">Faculty: <span class="diff-old">${esc(c.originalFaculty)}</span> <span class="diff-new">${esc(c.newFaculty)}</span> • Room: <span class="diff-old">${esc(c.originalRoom)}</span> <span class="diff-new">${esc(c.newRoom)}</span></div>
              <div class="muted small mt-8">${esc(c.explanation)}</div>
            </div>
          `).join('')}
        </div>
        <details class="mt-8">
          <summary class="small" style="cursor:pointer;font-weight:600;color:#2563eb;">View Previous Timetable Snapshot (${h.previousTimetable.length} classes)</summary>
          <div class="table-wrap mt-8">
            <table class="data-table">
              <thead><tr><th>Time</th><th>Class</th><th>Subject</th><th>Faculty</th><th>Room</th></tr></thead>
              <tbody>
                ${h.previousTimetable.map(p => `<tr><td>${esc(p.time)}</td><td>${esc(p.className)}</td><td>${esc(p.subject)}</td><td>${esc(p.faculty)}</td><td>${esc(p.room)}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    `).join('');
  }

  /* AI Rescheduling Flow */
  async function analyzeDisruption(message, context = null) {
    const btn = $('#analyzeBtn');
    const txt = $('#analyzeBtnText');
    btn.disabled = true;
    txt.textContent = 'Analyzing...';
    $('#rescheduleResults').innerHTML = `<div class="card"><div class="muted">Running AI extraction, affected-class scan, scheduling engine, and independent clash detection...</div></div>`;

    try {
      const { data } = await api('/api/disruption/analyze', {
        method: 'POST',
        body: JSON.stringify({ message, context })
      });

      if (data.step === 'clarification_needed') {
        clarificationContext = data.disruption;
        renderClarification(data);
        return;
      }

      clarificationContext = null;
      pendingPlan = data;
      renderPlan(data);
    } catch (err) {
      $('#rescheduleResults').innerHTML = `<div class="error-card"><strong>Error:</strong> ${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
      txt.textContent = 'Analyze & Find Replacements';
    }
  }

  function renderClarification(data) {
    $('#rescheduleResults').innerHTML = `
      <div class="clarify-card">
        <div class="ai-badge-row">
          <span class="ai-tag">Clarification Required</span>
          <span class="badge badge-purple">${esc(data.ai.model)}</span>
        </div>
        <h3>${esc(data.message)}</h3>
        <p class="muted small">ClassRescue never guesses missing time periods or ambiguous resources. Please reply with the missing detail or click a quick option below:</p>
        <div class="prompt-chips mt-8">
          <button type="button" class="chip chip-ai" data-clarify="All day today">All day (10–1)</button>
          <button type="button" class="chip chip-ai" data-clarify="After 11 AM">After 11 AM</button>
          <button type="button" class="chip chip-ai" data-clarify="10 to 11">10–11</button>
          <button type="button" class="chip chip-ai" data-clarify="11 to 12">11–12</button>
          <button type="button" class="chip chip-ai" data-clarify="From 12 PM">From 12 PM</button>
        </div>
        <pre class="json-box">${esc(JSON.stringify(data.disruption, null, 2))}</pre>
      </div>
    `;

    $$('[data-clarify]').forEach(btn => {
      btn.addEventListener('click', () => {
        analyzeDisruption(btn.dataset.clarify, clarificationContext);
      });
    });
  }

  function renderPlan(plan) {
    const htmlParts = [];

    // 1. Structured JSON Extraction Card
    htmlParts.push(`
      <div class="card">
        <div class="ai-badge-row">
          <span class="ai-tag">Step 1: Structured JSON</span>
          <span class="badge badge-purple">${esc(plan.ai.mode === 'gemini' ? 'Gemini API' : 'Built-in NLP Parser')}</span>
          <span class="muted small">${esc(plan.ai.model)}</span>
        </div>
        ${plan.ai.warning ? `<div class="warning-card mt-8 small">${esc(plan.ai.warning)}</div>` : ''}
        <pre class="json-box">${esc(JSON.stringify({
          resource: plan.disruption.resource,
          resourceType: plan.disruption.resourceType,
          startTime: plan.disruption.startTime,
          endTime: plan.disruption.endTime,
          reason: plan.disruption.reason
        }, null, 2))}</pre>
      </div>
    `);

    // 2. Affected Classes Warning Cards
    if (plan.affectedLectures.length === 0) {
      htmlParts.push(`
        <div class="success-card">
          <h3>No Lectures Affected</h3>
          <p>${esc(plan.message)}</p>
        </div>
      `);
      $('#rescheduleResults').innerHTML = htmlParts.join('');
      return;
    }

    htmlParts.push(`
      <div class="card">
        <h3>Step 2: Affected Classes (${plan.affectedLectures.length})</h3>
        <div class="affected-grid">
          ${plan.affectedLectures.map(a => `
            <div class="warning-card">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>${esc(a.className)} – ${esc(a.subject)}</strong>
                <span class="badge badge-orange">${esc(a.time)}</span>
              </div>
              <div class="small mt-8">Original Faculty: <strong>${esc(a.faculty)}</strong></div>
              <div class="small">Original Room: <strong>${esc(a.room)}</strong> ${a.isLab ? '<span class="badge badge-purple">Lab</span>' : ''}</div>
              ${a.wasPreviouslyModified ? `<div class="mt-8"><span class="badge badge-red">Previously Modified – Needs Repair</span></div>` : ''}
            </div>
          `).join('')}
        </div>
      </div>
    `);

    // 3. Unresolved / No-Solution Warnings (Test 4)
    if (plan.unresolved && plan.unresolved.length > 0) {
      htmlParts.push(`
        <div class="error-card">
          <h3>No Valid Replacement Available (${plan.unresolved.length})</h3>
          <p class="small">${esc(plan.message)}</p>
          ${plan.unresolved.map(u => `
            <div class="mt-8 small">
              <strong>${esc(u.className)} – ${esc(u.subject)} (${esc(u.time)}):</strong> ${esc(u.reason)}
            </div>
          `).join('')}
        </div>
      `);
    }

    // 4. Replacement Proposals + Independent Validation
    if (plan.proposals && plan.proposals.length > 0) {
      const proposalCards = plan.proposals.map((p, idx) => {
        const allOptions = [
          {
            newFaculty: p.newFaculty,
            newRoom: p.newRoom,
            newStart: p.newStart,
            newEnd: p.newEnd,
            newTime: p.newTime,
            timeShifted: p.timeShifted,
            explanation: p.explanation
          },
          ...(p.alternatives || [])
        ];

        return `
          <div class="proposal-card" data-prop-idx="${idx}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <div>
                <strong>${esc(p.className)} – ${esc(p.subject)}</strong>
                ${p.timeShifted ? `<span class="badge badge-orange">Time Shifted (${esc(p.originalTime)} → ${esc(p.newTime)})</span>` : `<span class="badge badge-green">Same Slot (${esc(p.newTime)})</span>`}
                ${p.repairedEarlierChange ? `<span class="badge badge-purple">Repairs Earlier Change</span>` : ''}
              </div>
              <span class="badge badge-blue">Lecture ID: ${esc(p.lectureId)}</span>
            </div>
            ${p.previousChangeNote ? `<div class="warning-card small mt-8">${esc(p.previousChangeNote)}</div>` : ''}
            ${p.sameSlotUnavailable ? `<div class="warning-card small mt-8">No compatible resource was free in the original ${esc(p.originalTime)} slot. Showing the nearest clash-free alternative slot instead.</div>` : ''}
            <div class="proposal-grid">
              <div class="prop-kv"><span>Original Faculty</span><strong>${esc(p.originalFaculty)}</strong></div>
              <div class="prop-kv"><span>Replacement Faculty</span><strong class="diff-new">${esc(p.newFaculty)}</strong></div>
              <div class="prop-kv"><span>Original Room</span><strong>${esc(p.originalRoom)}</strong></div>
              <div class="prop-kv"><span>Replacement Room</span><strong class="diff-new">${esc(p.newRoom)}</strong></div>
              <div class="prop-kv"><span>Time</span><strong>${esc(p.newTime)}</strong></div>
            </div>
            <div class="proposal-explain"><strong>Reason:</strong> ${esc(p.explanation)}</div>
            ${allOptions.length > 1 ? `
              <div class="mt-8">
                <label class="small" style="font-weight:600;color:#475569;">Choose alternate valid option:
                  <select class="select" style="margin-left:8px;padding:5px 10px;font-size:12.5px;" data-alt-select="${idx}">
                    ${allOptions.map((opt, oi) => `<option value="${oi}">${esc(opt.newFaculty)} • ${esc(opt.newRoom)} • ${esc(opt.newTime)}${oi === 0 ? ' (Recommended)' : ''}</option>`).join('')}
                  </select>
                </label>
              </div>
            ` : ''}
          </div>
        `;
      }).join('');

      const v = plan.validation;
      const valCard = v.valid
        ? `<div class="success-card mt-16" id="liveValidationBanner">
            <strong>✓ ${esc(v.message)}</strong>
            <div class="check-list">
              ${(v.checkedConstraints || []).map(c => `<span class="badge badge-green">✓ ${esc(c)}</span>`).join('')}
            </div>
          </div>`
        : `<div class="error-card mt-16" id="liveValidationBanner">
            <strong>✕ ${esc(v.message)}</strong>
            <ul class="mt-8 small">${(v.errors || []).map(e => `<li>${esc(e.message)}</li>`).join('')}</ul>
          </div>`;

      htmlParts.push(`
        <div class="card">
          <h3>Step 3: Suggested Replacements &amp; Step 4: Independent Clash Validation</h3>
          ${proposalCards}
          ${valCard}
          <div class="apply-bar">
            <span class="muted small">Timetable will only be updated after server-side validation passes and you confirm.</span>
            <button id="applyChangesBtn" class="btn btn-success" ${v.valid ? '' : 'disabled'}>
              Apply Changes &amp; Generate Notices
            </button>
          </div>
        </div>
      `);
    }

    $('#rescheduleResults').innerHTML = htmlParts.join('');

    // Wire alternate dropdowns -> live server revalidation
    $$('[data-alt-select]').forEach(sel => {
      sel.addEventListener('change', async () => {
        const idx = Number(sel.dataset.altSelect);
        const optIdx = Number(sel.value);
        const p = pendingPlan.proposals[idx];
        const allOptions = [
          {
            newFaculty: p.originalRecommended?.newFaculty || p.newFaculty,
            newRoom: p.originalRecommended?.newRoom || p.newRoom,
            newStart: p.originalRecommended?.newStart || p.newStart,
            newEnd: p.originalRecommended?.newEnd || p.newEnd,
            newTime: p.originalRecommended?.newTime || p.newTime,
            timeShifted: p.originalRecommended?.timeShifted ?? p.timeShifted,
            explanation: p.originalRecommended?.explanation || p.explanation
          },
          ...(p.alternatives || [])
        ];
        if (!p.originalRecommended) {
          p.originalRecommended = { ...allOptions[0] };
        }
        const chosen = allOptions[optIdx];
        p.newFaculty = chosen.newFaculty;
        p.newRoom = chosen.newRoom;
        p.newStart = chosen.newStart;
        p.newEnd = chosen.newEnd;
        p.newTime = chosen.newTime;
        p.timeShifted = chosen.timeShifted;
        p.explanation = chosen.explanation;

        try {
          const { data } = await api('/api/disruption/revalidate', {
            method: 'POST',
            body: JSON.stringify({
              disruption: pendingPlan.disruption,
              selectedProposals: pendingPlan.proposals
            })
          });
          pendingPlan.validation = data.validation;
          const banner = $('#liveValidationBanner');
          const applyBtn = $('#applyChangesBtn');
          if (data.validation.valid) {
            banner.className = 'success-card mt-16';
            banner.innerHTML = `<strong>✓ ${esc(data.validation.message)}</strong><div class="check-list">${(data.validation.checkedConstraints || []).map(c => `<span class="badge badge-green">✓ ${esc(c)}</span>`).join('')}</div>`;
            applyBtn.disabled = false;
          } else {
            banner.className = 'error-card mt-16';
            banner.innerHTML = `<strong>✕ ${esc(data.validation.message)}</strong><ul class="mt-8 small">${(data.validation.errors || []).map(e => `<li>${esc(e.message)}</li>`).join('')}</ul>`;
            applyBtn.disabled = true;
          }
          // Update the card's displayed faculty/room/explain text
          const card = sel.closest('.proposal-card');
          const strongs = card.querySelectorAll('.prop-kv strong');
          if (strongs[1]) strongs[1].textContent = chosen.newFaculty;
          if (strongs[3]) strongs[3].textContent = chosen.newRoom;
          if (strongs[4]) strongs[4].textContent = chosen.newTime;
          card.querySelector('.proposal-explain').innerHTML = `<strong>Reason:</strong> ${esc(chosen.explanation)}`;
        } catch (err) {
          showToast('Revalidation error: ' + err.message, 'error');
        }
      });
    });

    const applyBtn = $('#applyChangesBtn');
    if (applyBtn) {
      applyBtn.addEventListener('click', applyPendingPlan);
    }
  }

  async function applyPendingPlan() {
    if (!pendingPlan) return;
    const btn = $('#applyChangesBtn');
    btn.disabled = true;
    btn.textContent = 'Applying...';

    try {
      const { ok, data } = await api('/api/disruption/apply', {
        method: 'POST',
        body: JSON.stringify({
          disruption: pendingPlan.disruption,
          selectedProposals: pendingPlan.proposals,
          aiMode: pendingPlan.ai.mode,
          aiModel: pendingPlan.ai.model
        })
      });

      if (!ok) {
        showToast(data.error || 'Schedule rejected by validator.', 'error');
        btn.disabled = false;
        btn.textContent = 'Apply Changes & Generate Notices';
        return;
      }

      appState = data.state;
      renderAll();

      const noticesHtml = (data.notifications || []).map(n => `
        <div class="notice-card mt-8">
          <strong>${esc(n.className)} – ${esc(n.subject)} (${esc(n.time)})</strong>
          <div class="notice-quote">${esc(n.message)}</div>
        </div>
      `).join('');

      $('#rescheduleResults').innerHTML = `
        <div class="success-card">
          <h3>✓ Timetable Updated Successfully!</h3>
          <p>${esc(data.message)}</p>
          <div class="check-list">
            <span class="badge badge-green">Updated timetable saved</span>
            <span class="badge badge-green">History logged</span>
            <span class="badge badge-green">${data.notifications.length} student notice(s) generated</span>
          </div>
          <div class="mt-16">${noticesHtml}</div>
          <div class="header-actions mt-16">
            <button class="btn btn-primary btn-sm" id="gotoUpdatedTt">View Updated Timetable</button>
            <button class="btn btn-outline btn-sm" id="gotoNoticesBtn">Open Notifications</button>
            <button class="btn btn-ghost btn-sm" id="reportSecondBtn">Report Another Disruption</button>
          </div>
        </div>
      `;

      $('#gotoUpdatedTt').addEventListener('click', () => navigateTo('timetable'));
      $('#gotoNoticesBtn').addEventListener('click', () => navigateTo('notifications'));
      $('#reportSecondBtn').addEventListener('click', () => {
        $('#disruptionInput').value = '';
        $('#disruptionInput').focus();
      });

      pendingPlan = null;
      showToast('Timetable updated & student notices generated!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Apply Changes & Generate Notices';
    }
  }

  /* Modal for Add / Edit Lecture & Practical Details */
  function openLectureModal({ mode = 'create', defaultType = 'extra', lecture = null } = {}) {
    const isEdit = mode === 'edit' && lecture;
    const typeVal = isEdit ? (lecture.lectureType || (lecture.isLab ? 'practical' : 'regular')) : defaultType;
    const divisions = getAvailableClasses();
    const todayIso = new Date().toISOString().slice(0, 10);
    const title = isEdit
      ? `Edit Details: ${lecture.subject}`
      : (defaultType === 'practical' ? 'Add Practical Session' : 'Add Extra Lecture');

    const startVal = isEdit ? Number(lecture.start) : 10;
    const endVal = isEdit ? Number(lecture.end) : 11;

    openModal(title, `
      <form id="lectureDetailForm" style="display:flex;flex-direction:column;gap:12px;">
        <div class="inline-form-grid">
          <label>
            <span>Subject Name *</span>
            <input id="ldSubject" class="input" required value="${esc(isEdit ? lecture.subject : '')}" placeholder="${typeVal === 'practical' ? 'e.g. OS Lab' : 'e.g. Computer Networks'}" />
          </label>
          <label>
            <span>Division *</span>
            <select id="ldDivision" class="select">
              ${divisions.map(d => `<option value="${esc(d)}" ${(isEdit ? lecture.className : (activeClass || 'SY-A')) === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}
            </select>
          </label>
        </div>

        <div class="inline-form-grid">
          <label>
            <span>Lecture Type *</span>
            <select id="ldType" class="select">
              <option value="regular" ${typeVal === 'regular' ? 'selected' : ''}>Regular Lecture</option>
              <option value="extra" ${typeVal === 'extra' ? 'selected' : ''}>Extra Lecture</option>
              <option value="practical" ${typeVal === 'practical' ? 'selected' : ''}>Practical Session (Lab only)</option>
            </select>
          </label>
          <label id="ldBatchWrap" class="${typeVal === 'practical' ? '' : 'hidden'}">
            <span>Batch / Group</span>
            <input id="ldBatch" class="input" value="${esc(isEdit ? (lecture.batch || '') : 'Batch A1')}" placeholder="e.g. Batch A1" />
          </label>
        </div>

        <div class="inline-form-grid">
          <label>
            <span>Faculty / Instructor *</span>
            <select id="ldFaculty" class="select">
              ${appState.faculty.map(f => `<option value="${esc(f.name)}" ${(isEdit ? lecture.faculty : '') === f.name ? 'selected' : ''}>${esc(f.displayName || f.name)}</option>`).join('')}
            </select>
          </label>
          <label>
            <span>Classroom / Laboratory *</span>
            <select id="ldRoom" class="select">
              ${appState.rooms.map(r => `<option value="${esc(r.name)}" ${(isEdit ? lecture.room : '') === r.name ? 'selected' : ''}>${esc(r.displayName || r.name)} (${r.type === 'lab' ? 'Lab' : 'Classroom'})</option>`).join('')}
            </select>
          </label>
        </div>

        <div class="inline-form-grid">
          <label>
            <span>Date</span>
            <input id="ldDate" type="date" class="input" value="${esc(isEdit ? (lecture.date || todayIso) : todayIso)}" />
          </label>
          <label>
            <span>Start Time *</span>
            <select id="ldStart" class="select">
              <option value="10" ${startVal === 10 ? 'selected' : ''}>10:00 AM</option>
              <option value="11" ${startVal === 11 ? 'selected' : ''}>11:00 AM</option>
              <option value="12" ${startVal === 12 ? 'selected' : ''}>12:00 PM</option>
            </select>
          </label>
          <label>
            <span>End Time *</span>
            <select id="ldEnd" class="select">
              <option value="11" ${endVal === 11 ? 'selected' : ''}>11:00 AM</option>
              <option value="12" ${endVal === 12 ? 'selected' : ''}>12:00 PM</option>
              <option value="13" ${endVal === 13 ? 'selected' : ''}>1:00 PM</option>
            </select>
          </label>
        </div>

        <label style="display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:600;color:#d4d4d8;">
          Additional Description / Notes
          <textarea id="ldNotes" rows="2" class="textarea" placeholder="Topic, lab instructions, or remarks...">${esc(isEdit ? (lecture.notes || '') : '')}</textarea>
        </label>

        <div id="ldError"></div>
        <div class="form-actions-right">
          <button type="button" class="btn btn-ghost btn-sm" id="ldCancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm">${isEdit ? 'Save Details' : (typeVal === 'practical' ? 'Save Practical' : 'Save Lecture')}</button>
        </div>
      </form>
    `);

    $('#ldType').addEventListener('change', (e) => {
      $('#ldBatchWrap').classList.toggle('hidden', e.target.value !== 'practical');
    });
    $('#ldCancel').addEventListener('click', closeModal);

    $('#lectureDetailForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const start = Number($('#ldStart').value);
      const end = Number($('#ldEnd').value);
      const errBox = $('#ldError');
      if (end <= start) {
        errBox.innerHTML = `<div class="error-card small">End time must be after start time.</div>`;
        return;
      }

      const payload = {
        subject: $('#ldSubject').value.trim(),
        className: $('#ldDivision').value,
        lectureType: $('#ldType').value,
        batch: $('#ldBatch').value.trim(),
        faculty: $('#ldFaculty').value,
        room: $('#ldRoom').value,
        date: $('#ldDate').value,
        start,
        end,
        duration: `${end - start} hr${end - start > 1 ? 's' : ''}`,
        notes: $('#ldNotes').value.trim()
      };

      try {
        const url = isEdit ? `/api/lectures/${encodeURIComponent(lecture.id)}` : '/api/lectures';
        const { ok, data } = await api(url, {
          method: isEdit ? 'PUT' : 'POST',
          body: JSON.stringify(payload)
        });
        if (!ok) {
          const reasons = (data.validation?.errors || []).map(x => `<li>${esc(x.message)}</li>`).join('');
          errBox.innerHTML = `<div class="error-card small"><strong>${esc(data.error)}</strong>${reasons ? `<ul class="mt-8">${reasons}</ul>` : ''}</div>`;
          return;
        }
        closeModal();
        if (!selectedClasses.includes(payload.className)) {
          selectedClasses.push(payload.className);
        }
        activeClass = payload.className;
        showToast(isEdit ? 'Lecture details updated!' : 'Added to timetable with zero clashes!', 'success');
        await loadState();
      } catch (err) {
        errBox.innerHTML = `<div class="error-card small">${esc(err.message)}</div>`;
      }
    });
  }

  /* Modals for Faculty & Room editing */
  function openModal(title, html) {
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    $('#editModal').classList.remove('hidden');
  }

  function closeModal() {
    $('#editModal').classList.add('hidden');
  }

  function openEditFacultyModal(facId) {
    const f = appState.faculty.find(x => x.id === facId);
    if (!f) return;
    const currentFree = (f.freePeriods || []).map(p => `${p.start}-${p.end}`).join(', ');
    openModal(`Edit Faculty: ${f.displayName || f.name}`, `
      <form id="editFacForm" style="display:flex;flex-direction:column;gap:12px;">
        <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;">
          Department
          <input id="efDept" class="input" value="${esc(f.department || '')}" />
        </label>
        <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;">
          Recorded Free Periods (e.g. 10-12, 12-13)
          <input id="efFree" class="input" value="${esc(currentFree)}" placeholder="e.g. 10-12" />
        </label>
        <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;">
          Status
          <select id="efStatus" class="select">
            <option value="available" ${f.status === 'available' ? 'selected' : ''}>Available</option>
            <option value="unavailable" ${f.status === 'unavailable' ? 'selected' : ''}>Unavailable (blocked if assigned)</option>
          </select>
        </label>
        <div id="efError"></div>
        <div class="form-actions-right">
          <button type="button" class="btn btn-ghost btn-sm" id="efCancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm">Save Changes</button>
        </div>
      </form>
    `);
    $('#efCancel').addEventListener('click', closeModal);
    $('#editFacForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const freePeriods = $('#efFree').value.split(',').map(s => s.trim()).filter(Boolean).map(tok => {
        const [a, b] = tok.split('-').map(Number);
        return { start: a, end: b };
      }).filter(p => !Number.isNaN(p.start) && !Number.isNaN(p.end) && p.end > p.start);

      const { ok, data } = await api(`/api/faculty/${encodeURIComponent(f.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          department: $('#efDept').value.trim(),
          freePeriods,
          status: $('#efStatus').value
        })
      });
      if (!ok) {
        $('#efError').innerHTML = `<div class="error-card small">${esc(data.error)}</div>`;
        return;
      }
      closeModal();
      showToast(`Updated ${f.name} availability.`, 'success');
      await loadState();
    });
  }

  function openEditRoomModal(roomId) {
    const r = appState.rooms.find(x => x.id === roomId);
    if (!r) return;
    const currentFree = (r.freePeriods || []).map(p => `${p.start}-${p.end}`).join(', ');
    openModal(`Edit ${r.displayName || r.name}`, `
      <form id="editRoomForm" style="display:flex;flex-direction:column;gap:12px;">
        <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;">
          Room Type
          <select id="erType" class="select">
            <option value="classroom" ${r.type === 'classroom' ? 'selected' : ''}>Ordinary Classroom</option>
            <option value="lab" ${r.type === 'lab' ? 'selected' : ''}>Computer Laboratory</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;">
          Recorded Free Periods (e.g. 10-13)
          <input id="erFree" class="input" value="${esc(currentFree)}" />
        </label>
        <label style="display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;">
          Status
          <select id="erStatus" class="select">
            <option value="available" ${r.status === 'available' ? 'selected' : ''}>Available</option>
            <option value="maintenance" ${r.status === 'maintenance' ? 'selected' : ''}>Under Maintenance</option>
            <option value="unavailable" ${r.status === 'unavailable' ? 'selected' : ''}>Unavailable</option>
          </select>
        </label>
        <div id="erError"></div>
        <div class="form-actions-right">
          <button type="button" class="btn btn-ghost btn-sm" id="erCancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm">Save Changes</button>
        </div>
      </form>
    `);
    $('#erCancel').addEventListener('click', closeModal);
    $('#editRoomForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const freePeriods = $('#erFree').value.split(',').map(s => s.trim()).filter(Boolean).map(tok => {
        const [a, b] = tok.split('-').map(Number);
        return { start: a, end: b };
      }).filter(p => !Number.isNaN(p.start) && !Number.isNaN(p.end) && p.end > p.start);

      const { ok, data } = await api(`/api/rooms/${encodeURIComponent(r.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          type: $('#erType').value,
          freePeriods,
          status: $('#erStatus').value
        })
      });
      if (!ok) {
        $('#erError').innerHTML = `<div class="error-card small">${esc(data.error)}</div>`;
        return;
      }
      closeModal();
      showToast(`Updated ${r.displayName || r.name}.`, 'success');
      await loadState();
    });
  }

  /* Wire Global Events */
  function bindEvents() {
    $$('.nav-item').forEach(btn => btn.addEventListener('click', () => navigateTo(btn.dataset.page)));
    $$('[data-goto]').forEach(btn => btn.addEventListener('click', () => navigateTo(btn.dataset.goto)));

    $('#mobileMenuBtn').addEventListener('click', () => {
      $('#sidebar').classList.toggle('open');
      $('#sidebarBackdrop').classList.toggle('open');
    });
    $('#sidebarBackdrop').addEventListener('click', () => {
      $('#sidebar').classList.remove('open');
      $('#sidebarBackdrop').classList.remove('open');
    });

    $('#closeModalBtn').addEventListener('click', closeModal);
    $('#editModal .modal-backdrop').addEventListener('click', closeModal);

    // Quick prompts on Dashboard
    $$('[data-quick-prompt]').forEach(btn => {
      btn.addEventListener('click', () => {
        navigateTo('reschedule');
        $('#disruptionInput').value = btn.dataset.quickPrompt;
        analyzeDisruption(btn.dataset.quickPrompt);
      });
    });

    // Test scenario chips on AI Rescheduling
    $$('[data-sample]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('#disruptionInput').value = btn.dataset.sample;
        analyzeDisruption(btn.dataset.sample);
      });
    });

    $('#disruptionForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const msg = $('#disruptionInput').value.trim();
      if (!msg) return showToast('Please type a disruption message.', 'error');
      analyzeDisruption(msg, clarificationContext);
    });

    // Searchable Multi-Class Selector
    const classInput = $('#classSearchInput');
    const classDd = $('#classDropdown');
    classInput.addEventListener('focus', () => {
      renderClassDropdown(classInput.value);
      classDd.classList.remove('hidden');
    });
    classInput.addEventListener('input', () => {
      renderClassDropdown(classInput.value);
      classDd.classList.remove('hidden');
    });
    classInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (classInput.value.trim()) {
          addClassToSelection(classInput.value);
          classInput.value = '';
          classDd.classList.add('hidden');
        }
      } else if (e.key === 'Escape') {
        classDd.classList.add('hidden');
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.class-dropdown-wrap')) {
        classDd.classList.add('hidden');
      }
    });
    $('#addCustomClassBtn').addEventListener('click', () => {
      if (classInput.value.trim()) {
        addClassToSelection(classInput.value);
        classInput.value = '';
        classDd.classList.add('hidden');
      } else {
        renderClassDropdown('');
        classDd.classList.remove('hidden');
        classInput.focus();
      }
    });
    $('#clearClassSelectionBtn').addEventListener('click', () => {
      selectedClasses = [];
      activeClass = null;
      renderClassSelector();
      renderTimetablePage();
    });
    $('#activeClassSwitcher').addEventListener('change', (e) => {
      activeClass = e.target.value;
      renderClassSelector();
      renderTimetablePage();
    });

    // Add Extra Lecture & Add Practical buttons
    $('#addExtraLectureBtn').addEventListener('click', () => openLectureModal({ mode: 'create', defaultType: 'extra' }));
    $('#addPracticalBtn').addEventListener('click', () => openLectureModal({ mode: 'create', defaultType: 'practical' }));

    // Timetable filters & toggle
    ['#filterFaculty', '#filterRoom', '#filterTime'].forEach(sel => {
      $(sel).addEventListener('input', renderTimetablePage);
      $(sel).addEventListener('change', renderTimetablePage);
    });
    $('#clearFiltersBtn').addEventListener('click', () => {
      $('#filterFaculty').value = '';
      $('#filterRoom').value = '';
      $('#filterTime').value = '';
      renderTimetablePage();
    });
    $('#viewUpdatedBtn').addEventListener('click', () => {
      timetableView = 'updated';
      $('#viewUpdatedBtn').classList.add('active');
      $('#viewOriginalBtn').classList.remove('active');
      renderTimetablePage();
    });
    $('#viewOriginalBtn').addEventListener('click', () => {
      timetableView = 'original';
      $('#viewOriginalBtn').classList.add('active');
      $('#viewUpdatedBtn').classList.remove('active');
      renderTimetablePage();
    });

    // Clash Tester (Test 7)
    $('#openClashTesterBtn').addEventListener('click', () => {
      $('#clashTesterCard').classList.remove('hidden');
      $('#clashTesterCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    $('#closeClashTesterBtn').addEventListener('click', () => $('#clashTesterCard').classList.add('hidden'));
    $('#clashTestForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const [start, end] = $('#ctSlot').value.split('-').map(Number);
      const { ok, data } = await api('/api/validate-manual', {
        method: 'POST',
        body: JSON.stringify({
          lectureId: $('#ctLecture').value,
          faculty: $('#ctFaculty').value,
          room: $('#ctRoom').value,
          start,
          end
        })
      });
      if (ok && data.valid) {
        $('#clashTestResult').innerHTML = `<div class="success-card"><strong>✓ ${esc(data.message)}</strong></div>`;
      } else {
        $('#clashTestResult').innerHTML = `
          <div class="error-card">
            <strong>✕ Rejected: ${esc(data.message)}</strong>
            <ul class="small mt-8">${(data.errors || []).map(err => `<li>${esc(err.message)}</li>`).join('')}</ul>
            ${(data.suggestions || []).length ? `
              <div class="mt-8 small"><strong>Suggested valid alternatives:</strong>
                <ul>${data.suggestions.map(s => `<li><strong>${esc(s.faculty)}</strong> in <strong>${esc(s.room)}</strong> (${esc(s.time)}) — ${esc(s.reason)}</li>`).join('')}</ul>
              </div>` : ''}
          </div>
        `;
      }
    });

    // Add Faculty
    $('#toggleAddFacultyBtn').addEventListener('click', () => $('#addFacultyForm').classList.toggle('hidden'));
    $('#cancelAddFacultyBtn').addEventListener('click', () => $('#addFacultyForm').classList.add('hidden'));
    $('#addFacultyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const freeVal = $('#newFacFree').value;
      const freePeriods = freeVal ? [{ start: Number(freeVal.split('-')[0]), end: Number(freeVal.split('-')[1]) }] : [];
      try {
        await api('/api/faculty', {
          method: 'POST',
          body: JSON.stringify({
            name: $('#newFacName').value.trim(),
            department: $('#newFacDept').value.trim(),
            subjects: $('#newFacSubjects').value.trim(),
            freePeriods
          })
        });
        $('#addFacultyForm').reset();
        $('#addFacultyForm').classList.add('hidden');
        showToast('Faculty member added!', 'success');
        await loadState();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Reset Timetable Data
    $('#resetDemoBtn').addEventListener('click', async () => {
      if (!confirm('Reset timetable, faculty, rooms, notifications, and history to the default schedule?')) return;
      try {
        await api('/api/reset', { method: 'POST' });
        pendingPlan = null;
        clarificationContext = null;
        $('#rescheduleResults').innerHTML = `<div class="card empty-guide"><h3>Timetable Data Reset</h3><p class="muted">All tables have been restored to the default academic schedule. Enter a disruption above to begin.</p></div>`;
        await loadState();
        showToast('Timetable data reset to default schedule.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    loadState();
  });
})();
