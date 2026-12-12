function getLocalDateISO() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatReadableDate(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let todayISO = getLocalDateISO();
let selectedDate = todayISO;
let selectedMonth = todayISO.slice(0, 7);
let editingStaffId = null;
let editingSalaryId = null;
let saveBannerTimer = null;

function formatCurrency(amount) {
  return '₹' + Number(amount || 0).toLocaleString('en-IN');
}

const todayDateLabel = document.getElementById('today-date-label');
const todayPresentCount = document.getElementById('today-present-count');
const todayAbsentCount = document.getElementById('today-absent-count');
const todayStaffStatus = document.getElementById('today-staff-status');
const attendanceDateInput = document.getElementById('attendance-date');
const jumpTodayBtn = document.getElementById('jump-today-btn');
const attendanceList = document.getElementById('attendance-list');
const reportMonthInput = document.getElementById('report-month');
const reportContainer = document.getElementById('report-container');
const saveBanner = document.getElementById('save-banner');

function showBanner(message, isError = false) {
  clearTimeout(saveBannerTimer);
  saveBanner.textContent = message;
  saveBanner.classList.toggle('error', isError);
  if (!isError && message) {
    saveBannerTimer = setTimeout(() => {
      saveBanner.textContent = '';
    }, 2500);
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

function statusBadge(status, sessionType) {
  if (status === 'present') {
    return sessionType === 'half'
      ? '<span class="badge badge-half">Present (Half Day)</span>'
      : '<span class="badge badge-present">Present</span>';
  }
  if (status === 'absent') return '<span class="badge badge-absent">Absent</span>';
  return '<span class="badge badge-unmarked">Not Marked</span>';
}

async function loadTodayDashboard() {
  todayDateLabel.textContent = formatReadableDate(todayISO);
  const data = await fetchJson(`/api/attendance?date=${encodeURIComponent(todayISO)}`);
  const records = data.records;

  const present = records.filter((r) => r.status === 'present').length;
  const absent = records.filter((r) => r.status === 'absent').length;

  todayPresentCount.textContent = String(present);
  todayAbsentCount.textContent = String(absent);

  todayStaffStatus.innerHTML = records
    .map(
      (r) => `
      <div class="kpi-card kpi-staff-card">
        <div class="kpi-staff-info">
          <div class="kpi-staff-name">${escapeHtml(r.name)}</div>
          <span class="kpi-staff-role">${escapeHtml(r.role)}</span>
        </div>
        ${statusBadge(r.status, r.session_type)}
      </div>
    `
    )
    .join('');
}

async function saveAttendanceRecord(staffId, status, workNote, sessionType = 'full') {
  try {
    await fetchJson('/api/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        staff_id: staffId,
        date: selectedDate,
        status,
        session_type: sessionType,
        work_note: workNote,
      }),
    });
    showBanner('Attendance saved.');
    await Promise.all([loadTodayDashboard(), loadMonthlyReport()]);
  } catch (err) {
    showBanner(err.message, true);
  }
}

async function loadDailyAttendance() {
  const data = await fetchJson(`/api/attendance?date=${encodeURIComponent(selectedDate)}`);
  const records = data.records;
  const isPastDate = selectedDate < todayISO;

  if (isPastDate) {
    saveBanner.textContent = 'Completed day — attendance is locked and cannot be changed.';
    saveBanner.classList.remove('error');
    saveBanner.classList.add('locked');
  } else {
    saveBanner.classList.remove('locked');
    if (saveBanner.textContent.startsWith('Completed day')) {
      saveBanner.textContent = '';
    }
  }

  attendanceList.innerHTML = records
    .map((r) => {
      const isEditing = editingStaffId === r.staff_id;
      const presentActive = r.status === 'present' ? 'active' : '';
      const absentActive = r.status === 'absent' ? 'active' : '';
      const sessionType = r.session_type === 'half' ? 'half' : 'full';
      const fullActive = r.status === 'present' && sessionType === 'full' ? 'active' : '';
      const halfActive = r.status === 'present' && sessionType === 'half' ? 'active' : '';
      const notePlaceholder =
        r.staff_id === 1
          ? 'e.g., Prepared lunch and cleaned kitchen'
          : 'e.g., Cleaned office and meeting room';

      return `
      <div class="staff-card" data-staff-id="${r.staff_id}" data-status="${r.status || ''}" data-session="${sessionType}">
        <div class="staff-header">
          ${
            isEditing
              ? `
            <form class="name-edit-form" data-staff-id="${r.staff_id}">
              <input type="text" class="name-edit-input" value="${escapeHtml(r.name)}" maxlength="60" required />
              <button type="submit" class="btn-soft">Save</button>
              <button type="button" class="btn-link cancel-edit-btn">Cancel</button>
            </form>
          `
              : `
            <div>
              <div class="staff-name-row">
                <h3 class="staff-name">${escapeHtml(r.name)}</h3>
                <button type="button" class="btn-link edit-name-btn" data-staff-id="${r.staff_id}">Edit</button>
              </div>
              <p class="staff-role">${escapeHtml(r.role)}</p>
            </div>
            ${statusBadge(r.status, r.session_type)}
          `
          }
        </div>

        ${
          r.auto_sunday
            ? `
          <div class="sunday-paid-box">
            <span class="sunday-paid-title">Sunday — Always Present (Paid)</span>
            <span class="sunday-paid-sub">No attendance required on Sundays for cleaning duty.</span>
          </div>
        `
            : `
          <div class="attendance-buttons">
            <button type="button" class="btn-status btn-present ${presentActive}" data-staff-id="${r.staff_id}" data-status="present" ${isPastDate ? 'disabled' : ''}>
              Present
            </button>
            <button type="button" class="btn-status btn-absent ${absentActive}" data-staff-id="${r.staff_id}" data-status="absent" ${isPastDate ? 'disabled' : ''}>
              Absent
            </button>
          </div>

          ${
            r.is_cooking_duty
              ? `
            <div class="session-group">
              <span class="session-label">Cooking Session</span>
              <div class="session-buttons">
                <button type="button" class="btn-session ${fullActive}" data-staff-id="${r.staff_id}" data-session="full" ${isPastDate ? 'disabled' : ''}>
                  Afternoon &amp; Night
                </button>
                <button type="button" class="btn-session btn-session-half ${halfActive}" data-staff-id="${r.staff_id}" data-session="half" ${isPastDate ? 'disabled' : ''}>
                  Afternoon Only (Half Day)
                </button>
              </div>
            </div>
          `
              : ''
          }

          <div class="note-group">
            <label for="note-${r.staff_id}">Work Note (optional)</label>
            <input
              type="text"
              id="note-${r.staff_id}"
              class="note-input"
              data-staff-id="${r.staff_id}"
              value="${escapeHtml(r.work_note)}"
              placeholder="${notePlaceholder}"
              maxlength="300"
              ${isPastDate ? 'disabled' : ''}
            />
            <div class="note-hint">
              ${
                isPastDate
                  ? 'Locked for completed days.'
                  : r.status
                    ? 'Saves automatically when you finish typing.'
                    : 'Select Present or Absent to save attendance & note.'
              }
            </div>
          </div>
        `
        }
      </div>
    `;
    })
    .join('');

  if (editingStaffId !== null) {
    const input = attendanceList.querySelector('.name-edit-input');
    if (input) input.focus();
  }
}

async function loadMonthlyReport() {
  const data = await fetchJson(`/api/report?month=${encodeURIComponent(selectedMonth)}`);
  const report = data.report;

  reportContainer.innerHTML = report
    .map((member) => {
      const isEditingSalary = editingSalaryId === member.staff_id;
      const historyHtml =
        member.history.length > 0
          ? `<ul class="history-list">
              ${member.history
                .map(
                  (item) => `
                <li class="history-item">
                  <div class="history-item-top">
                    <span class="history-date">${escapeHtml(item.date)}</span>
                    ${statusBadge(item.status, item.session_type)}
                  </div>
                  ${item.work_note ? `<span class="history-note">${escapeHtml(item.work_note)}</span>` : ''}
                </li>
              `
                )
                .join('')}
            </ul>`
          : `<p class="empty-history">No attendance recorded for this month yet.</p>`;

      return `
      <div class="report-card">
        <div class="report-card-top">
          <h3>${escapeHtml(member.name)}</h3>
          <span class="pct-pill">${member.percentage}% Attendance</span>
        </div>
        <div class="stats-row ${member.is_cooking_duty ? 'stats-row-4' : ''}">
          <div class="stat-box">
            <span class="stat-num">${member.total_days}</span>
            <span class="stat-label">Working Days</span>
          </div>
          <div class="stat-box present">
            <span class="stat-num">${member.present_days}</span>
            <span class="stat-label">Present</span>
          </div>
          ${
            member.is_cooking_duty
              ? `
            <div class="stat-box half">
              <span class="stat-num">${member.half_days}</span>
              <span class="stat-label">Half Days</span>
            </div>
          `
              : ''
          }
          <div class="stat-box absent">
            <span class="stat-num">${member.absent_days}</span>
            <span class="stat-label">Absent</span>
          </div>
        </div>
        <div class="salary-box">
          <div class="salary-row">
            <div>
              <span class="salary-label">Monthly Salary</span>
              ${
                isEditingSalary
                  ? `<form class="salary-edit-form" data-staff-id="${member.staff_id}">
                      <input type="number" class="salary-edit-input" value="${member.monthly_salary || ''}" min="0" step="1" placeholder="Enter amount" required />
                      <button type="submit" class="btn-soft">Save</button>
                      <button type="button" class="btn-link cancel-salary-btn">Cancel</button>
                    </form>`
                  : `<div class="salary-value-row">
                      <span class="salary-base">${formatCurrency(member.monthly_salary)}</span>
                      <button type="button" class="btn-link edit-salary-btn" data-staff-id="${member.staff_id}">
                        ${member.monthly_salary > 0 ? 'Edit' : 'Set Salary'}
                      </button>
                    </div>`
              }
            </div>
            <div class="salary-payable">
              <span class="salary-label">Payable Salary</span>
              <span class="salary-total">${formatCurrency(member.calculated_salary)}</span>
              <span class="salary-note">${member.present_days} / ${member.days_in_month} days in month</span>
            </div>
          </div>
        </div>
        <p class="history-title">Attendance History</p>
        ${historyHtml}
      </div>
    `;
    })
    .join('');

  if (editingSalaryId !== null) {
    const input = reportContainer.querySelector('.salary-edit-input');
    if (input) input.focus();
  }
}

// Event listeners
attendanceDateInput.addEventListener('change', async (e) => {
  if (!e.target.value) return;
  selectedDate = e.target.value;
  await loadDailyAttendance();
});

jumpTodayBtn.addEventListener('click', async () => {
  selectedDate = todayISO;
  attendanceDateInput.value = todayISO;
  await loadDailyAttendance();
});

reportMonthInput.addEventListener('change', async (e) => {
  if (!e.target.value) return;
  selectedMonth = e.target.value;
  await loadMonthlyReport();
});

attendanceList.addEventListener('click', async (e) => {
  const statusBtn = e.target.closest('.btn-status');
  if (statusBtn) {
    const staffId = Number(statusBtn.dataset.staffId);
    const status = statusBtn.dataset.status;
    const card = statusBtn.closest('.staff-card');
    const noteInput = card.querySelector('.note-input');
    const workNote = noteInput ? noteInput.value.trim() : '';
    const sessionType = status === 'present' ? (card.dataset.session || 'full') : 'full';

    // Update UI immediately for snappy feedback
    card.dataset.status = status;
    card.querySelectorAll('.btn-status').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === status);
    });
    card.querySelectorAll('.btn-session').forEach((btn) => {
      btn.classList.toggle('active', status === 'present' && btn.dataset.session === sessionType);
    });
    const badge = card.querySelector('.badge');
    if (badge) {
      badge.outerHTML = statusBadge(status, sessionType);
    }
    const hint = card.querySelector('.note-hint');
    if (hint) {
      hint.textContent = 'Saves automatically when you finish typing.';
    }

    await saveAttendanceRecord(staffId, status, workNote, sessionType);
    return;
  }

  const sessionBtn = e.target.closest('.btn-session');
  if (sessionBtn) {
    const staffId = Number(sessionBtn.dataset.staffId);
    const sessionType = sessionBtn.dataset.session;
    const card = sessionBtn.closest('.staff-card');
    const noteInput = card.querySelector('.note-input');
    const workNote = noteInput ? noteInput.value.trim() : '';

    card.dataset.status = 'present';
    card.dataset.session = sessionType;
    card.querySelectorAll('.btn-status').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === 'present');
    });
    card.querySelectorAll('.btn-session').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.session === sessionType);
    });
    const badge = card.querySelector('.badge');
    if (badge) {
      badge.outerHTML = statusBadge('present', sessionType);
    }
    const hint = card.querySelector('.note-hint');
    if (hint) {
      hint.textContent = 'Saves automatically when you finish typing.';
    }

    await saveAttendanceRecord(staffId, 'present', workNote, sessionType);
    return;
  }

  const editBtn = e.target.closest('.edit-name-btn');
  if (editBtn) {
    editingStaffId = Number(editBtn.dataset.staffId);
    await loadDailyAttendance();
    return;
  }

  if (e.target.closest('.cancel-edit-btn')) {
    editingStaffId = null;
    await loadDailyAttendance();
  }
});

attendanceList.addEventListener('submit', async (e) => {
  const form = e.target.closest('.name-edit-form');
  if (!form) return;
  e.preventDefault();

  const staffId = Number(form.dataset.staffId);
  const input = form.querySelector('.name-edit-input');
  const name = input.value.trim();
  if (!name) return;

  try {
    await fetchJson(`/api/staff/${staffId}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    });
    editingStaffId = null;
    showBanner('Staff name updated.');
    await Promise.all([loadTodayDashboard(), loadDailyAttendance(), loadMonthlyReport()]);
  } catch (err) {
    showBanner(err.message, true);
  }
});

attendanceList.addEventListener('change', async (e) => {
  const noteInput = e.target.closest('.note-input');
  if (!noteInput) return;

  const card = noteInput.closest('.staff-card');
  const status = card.dataset.status;
  if (!status) return;

  const staffId = Number(noteInput.dataset.staffId);
  const sessionType = card.dataset.session || 'full';
  await saveAttendanceRecord(staffId, status, noteInput.value.trim(), sessionType);
});

reportContainer.addEventListener('click', async (e) => {
  const editBtn = e.target.closest('.edit-salary-btn');
  if (editBtn) {
    editingSalaryId = Number(editBtn.dataset.staffId);
    await loadMonthlyReport();
    return;
  }

  if (e.target.closest('.cancel-salary-btn')) {
    editingSalaryId = null;
    await loadMonthlyReport();
  }
});

reportContainer.addEventListener('submit', async (e) => {
  const form = e.target.closest('.salary-edit-form');
  if (!form) return;
  e.preventDefault();

  const staffId = Number(form.dataset.staffId);
  const input = form.querySelector('.salary-edit-input');
  const salary = Number(input.value);
  if (!Number.isFinite(salary) || salary < 0) return;

  try {
    await fetchJson(`/api/staff/${staffId}`, {
      method: 'PUT',
      body: JSON.stringify({ monthly_salary: salary }),
    });
    editingSalaryId = null;
    showBanner('Monthly salary updated.');
    await loadMonthlyReport();
  } catch (err) {
    showBanner(err.message, true);
  }
});

// Automatically roll over today's date at midnight or when tab regains focus
async function syncCurrentDate() {
  const currentISO = getLocalDateISO();
  if (currentISO === todayISO) return;

  const wasViewingToday = selectedDate === todayISO;
  const wasViewingCurrentMonth = selectedMonth === todayISO.slice(0, 7);

  todayISO = currentISO;

  if (wasViewingToday) {
    selectedDate = todayISO;
    attendanceDateInput.value = todayISO;
  }

  if (wasViewingCurrentMonth) {
    selectedMonth = todayISO.slice(0, 7);
    reportMonthInput.value = selectedMonth;
  }

  try {
    await Promise.all([loadTodayDashboard(), loadDailyAttendance(), loadMonthlyReport()]);
  } catch (err) {
    showBanner(err.message, true);
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncCurrentDate();
});
window.addEventListener('focus', syncCurrentDate);
setInterval(syncCurrentDate, 30 * 1000);

// Initial load
async function init() {
  attendanceDateInput.value = selectedDate;
  reportMonthInput.value = selectedMonth;
  try {
    await Promise.all([loadTodayDashboard(), loadDailyAttendance(), loadMonthlyReport()]);
  } catch (err) {
    showBanner(err.message, true);
  }
}

init();
