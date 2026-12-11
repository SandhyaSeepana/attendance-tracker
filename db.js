const path = require('node:path');
const { createClient } = require('@libsql/client');

const LOCAL_DB_URL = `file:${path.join(__dirname, 'attendance.db')}`;

const db = createClient({
  url: process.env.TURSO_DATABASE_URL || LOCAL_DB_URL,
  authToken: process.env.TURSO_AUTH_TOKEN || undefined,
});

/** Initialize schema, migrate columns if needed, and seed default staff. */
async function initDb() {
  await db.execute('PRAGMA foreign_keys = ON;');

  await db.execute(`
    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      monthly_salary REAL NOT NULL DEFAULT 0
    );
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('present', 'absent')),
      work_note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(staff_id, date),
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE
    );
  `);

  const colsRes = await db.execute('PRAGMA table_info(staff)');
  const hasSalary = colsRes.rows.some((row) => row.name === 'monthly_salary');
  if (!hasSalary) {
    await db.execute('ALTER TABLE staff ADD COLUMN monthly_salary REAL NOT NULL DEFAULT 0;');
  }

  const countRes = await db.execute('SELECT COUNT(*) AS count FROM staff');
  const staffCount = Number(countRes.rows[0].count);
  if (staffCount === 0) {
    await db.execute({
      sql: 'INSERT INTO staff (name, role, monthly_salary) VALUES (?, ?, ?)',
      args: ['Cooking Aunty', 'Responsible for cooking', 5000],
    });
    await db.execute({
      sql: 'INSERT INTO staff (name, role, monthly_salary) VALUES (?, ?, ?)',
      args: ['Cleaning Aunty', 'Responsible for cleaning the office', 2500],
    });
  }
}

/** Return all staff members ordered by id. */
async function getStaff() {
  const res = await db.execute('SELECT id, name, role, monthly_salary FROM staff ORDER BY id ASC');
  return res.rows;
}

/** Update a staff member's display name and/or monthly salary. */
async function updateStaff(id, { name, monthlySalary }) {
  const existingRes = await db.execute({
    sql: 'SELECT id, name, role, monthly_salary FROM staff WHERE id = ?',
    args: [id],
  });
  const existing = existingRes.rows[0];
  if (!existing) return null;

  const nextName = name !== undefined ? name : existing.name;
  const nextSalary = monthlySalary !== undefined ? monthlySalary : existing.monthly_salary;

  await db.execute({
    sql: 'UPDATE staff SET name = ?, monthly_salary = ? WHERE id = ?',
    args: [nextName, nextSalary, id],
  });

  const updatedRes = await db.execute({
    sql: 'SELECT id, name, role, monthly_salary FROM staff WHERE id = ?',
    args: [id],
  });
  return updatedRes.rows[0];
}

/** Return all staff members paired with their attendance record for a given YYYY-MM-DD date. */
async function getAttendanceByDate(date) {
  const res = await db.execute({
    sql: `
      SELECT
        s.id AS staff_id,
        s.name,
        s.role,
        a.status,
        COALESCE(a.work_note, '') AS work_note,
        a.updated_at
      FROM staff s
      LEFT JOIN attendance a
        ON a.staff_id = s.id AND a.date = ?
      ORDER BY s.id ASC
    `,
    args: [date],
  });
  return res.rows;
}

/** Insert or update attendance for (staff_id, date) without creating duplicates. */
async function upsertAttendance({ staffId, date, status, workNote }) {
  await db.execute({
    sql: `
      INSERT INTO attendance (staff_id, date, status, work_note, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(staff_id, date) DO UPDATE SET
        status = excluded.status,
        work_note = excluded.work_note,
        updated_at = datetime('now')
    `,
    args: [staffId, date, status, workNote],
  });

  const res = await db.execute({
    sql: `
      SELECT
        s.id AS staff_id,
        s.name,
        s.role,
        a.date,
        a.status,
        a.work_note,
        a.updated_at
      FROM staff s
      JOIN attendance a ON a.staff_id = s.id
      WHERE s.id = ? AND a.date = ?
    `,
    args: [staffId, date],
  });
  return res.rows[0];
}

/** Return monthly summary stats and day-by-day history per staff member for YYYY-MM. */
async function getMonthlyReport(month) {
  const [year, mon] = month.split('-').map(Number);
  const daysInMonth = new Date(year, mon, 0).getDate();

  const staffList = await getStaff();
  const prefix = `${month}-%`;

  const reports = [];
  for (const member of staffList) {
    const res = await db.execute({
      sql: `
        SELECT date, status, work_note
        FROM attendance
        WHERE staff_id = ? AND date LIKE ?
        ORDER BY date DESC
      `,
      args: [member.id, prefix],
    });

    const history = res.rows;
    const totalDays = history.length;
    const presentDays = history.filter((r) => r.status === 'present').length;
    const absentDays = history.filter((r) => r.status === 'absent').length;
    const percentage = totalDays > 0 ? Math.round((presentDays / totalDays) * 100) : 0;
    const monthlySalary = Number(member.monthly_salary) || 0;
    const calculatedSalary = Math.round((presentDays / daysInMonth) * monthlySalary);

    reports.push({
      staff_id: member.id,
      name: member.name,
      role: member.role,
      monthly_salary: monthlySalary,
      calculated_salary: calculatedSalary,
      days_in_month: daysInMonth,
      total_days: totalDays,
      present_days: presentDays,
      absent_days: absentDays,
      percentage,
      history,
    });
  }

  return reports;
}

module.exports = {
  initDb,
  getStaff,
  updateStaff,
  getAttendanceByDate,
  upsertAttendance,
  getMonthlyReport,
};
