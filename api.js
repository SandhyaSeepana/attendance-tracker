const {
  getStaff,
  updateStaff,
  getAttendanceByDate,
  upsertAttendance,
  getMonthlyReport,
  isSunday,
  isCleaningDuty,
  isCookingDuty,
  getLocalDateISO,
} = require('./db');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

/**
 * Shared framework-agnostic API router used by both server.js and Netlify Functions.
 * @param {{ method: string, pathname: string, query: Record<string, string>, body: any }} req
 * @returns {Promise<{ statusCode: number, data: any }>}
 */
async function handleApiRequest({ method, pathname, query = {}, body = {} }) {
  if (method === 'GET' && pathname === '/health') {
    return { statusCode: 200, data: { ok: true } };
  }

  if (method === 'GET' && pathname === '/api/staff') {
    return { statusCode: 200, data: { staff: await getStaff() } };
  }

  const staffMatch = pathname.match(/^\/api\/staff\/(\d+)$/);
  if (method === 'PUT' && staffMatch) {
    const id = Number(staffMatch[1]);
    const updates = {};

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 60) {
        return { statusCode: 400, data: { error: 'Name must be between 1 and 60 characters.' } };
      }
      updates.name = name;
    }

    if (body.monthly_salary !== undefined) {
      const salary = Number(body.monthly_salary);
      if (!Number.isFinite(salary) || salary < 0 || salary > 10000000) {
        return { statusCode: 400, data: { error: 'Monthly salary must be a valid non-negative number.' } };
      }
      updates.monthlySalary = Math.round(salary);
    }

    if (updates.name === undefined && updates.monthlySalary === undefined) {
      return { statusCode: 400, data: { error: 'Provide name or monthly_salary to update.' } };
    }

    const updated = await updateStaff(id, updates);
    if (!updated) {
      return { statusCode: 404, data: { error: 'Staff member not found.' } };
    }
    return { statusCode: 200, data: { staff: updated } };
  }

  if (method === 'GET' && pathname === '/api/attendance') {
    const date = query.date || '';
    if (!DATE_RE.test(date)) {
      return { statusCode: 400, data: { error: 'Valid date query parameter (YYYY-MM-DD) is required.' } };
    }
    const records = await getAttendanceByDate(date);
    return { statusCode: 200, data: { date, records } };
  }

  if (method === 'PUT' && pathname === '/api/attendance') {
    const staffId = Number(body.staff_id);
    const date = typeof body.date === 'string' ? body.date.trim() : '';
    const status = typeof body.status === 'string' ? body.status.trim() : '';
    const workNote = typeof body.work_note === 'string' ? body.work_note.trim().slice(0, 300) : '';
    const requestedSession = body.session_type === 'half' ? 'half' : 'full';

    if (!Number.isInteger(staffId) || staffId <= 0) {
      return { statusCode: 400, data: { error: 'Valid staff_id is required.' } };
    }
    if (!DATE_RE.test(date)) {
      return { statusCode: 400, data: { error: 'Valid date (YYYY-MM-DD) is required.' } };
    }
    if (date < getLocalDateISO()) {
      return { statusCode: 403, data: { error: 'Attendance is locked for completed days.' } };
    }
    if (status !== 'present' && status !== 'absent') {
      return { statusCode: 400, data: { error: "Status must be 'present' or 'absent'." } };
    }

    const staffList = await getStaff();
    const staffMember = staffList.find((s) => Number(s.id) === staffId);
    if (!staffMember) {
      return { statusCode: 404, data: { error: 'Staff member not found.' } };
    }
    if (isSunday(date) && isCleaningDuty(staffMember)) {
      return { statusCode: 400, data: { error: 'Sundays are automatically marked present for cleaning duty.' } };
    }

    const sessionType = isCookingDuty(staffMember) && status === 'present' ? requestedSession : 'full';
    const record = await upsertAttendance({ staffId, date, status, workNote, sessionType });
    return { statusCode: 200, data: { record } };
  }

  if (method === 'GET' && pathname === '/api/report') {
    const month = query.month || '';
    if (!MONTH_RE.test(month)) {
      return { statusCode: 400, data: { error: 'Valid month query parameter (YYYY-MM) is required.' } };
    }
    const report = await getMonthlyReport(month);
    return { statusCode: 200, data: { month, report } };
  }

  return { statusCode: 404, data: { error: 'API endpoint not found.' } };
}

module.exports = { handleApiRequest };
