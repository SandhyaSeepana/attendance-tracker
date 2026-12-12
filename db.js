const { createClient } = require('@libsql/client/web');

if (!process.env.TURSO_DATABASE_URL) {
  throw new Error('TURSO_DATABASE_URL environment variable is required.');
}

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';

function getLocalDateISO() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isSunday(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
}

function isCleaningDuty(member) {
  return (
    Number(member.id) === 2 ||
    /clean/i.test(member.role || '') ||
    /clean/i.test(member.name || '')
  );
}

function isCookingDuty(member) {
  return (
    Number(member.id) === 1 ||
    /cook/i.test(member.role || '') ||
    /cook/i.test(member.name || '')
  );
}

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
      session_type TEXT NOT NULL DEFAULT 'full',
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

  const attColsRes = await db.execute('PRAGMA table_info(attendance)');
  const hasSessionType = attColsRes.rows.some((row) => row.name === 'session_type');
  if (!hasSessionType) {
    await db.execute("ALTER TABLE attendance ADD COLUMN session_type TEXT NOT NULL DEFAULT 'full';");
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
        COALESCE(a.session_type, 'full') AS session_type,
        COALESCE(a.work_note, '') AS work_note,
        a.updated_at
      FROM staff s
      LEFT JOIN attendance a
        ON a.staff_id = s.id AND a.date = ?
      ORDER BY s.id ASC
    `,
    args: [date],
  });

  const sunday = isSunday(date);
  return res.rows.map((row) => {
    const member = { id: row.staff_id, name: row.name, role: row.role };
    const cooking = isCookingDuty(member);
    const autoSunday = sunday && isCleaningDuty(member);
    if (autoSunday) {
      return {
        ...row,
        status: 'present',
        session_type: 'full',
        work_note: row.work_note || 'Sunday (Paid)',
        auto_sunday: true,
        is_cooking_duty: cooking,
      };
    }
    return {
      ...row,
      auto_sunday: false,
      is_cooking_duty: cooking,
    };
  });
}

/** Insert or update attendance for (staff_id, date) without creating duplicates. */
async function upsertAttendance({ staffId, date, status, workNote, sessionType = 'full' }) {
  const normalizedSession = status === 'present' && sessionType === 'half' ? 'half' : 'full';
  await db.execute({
    sql: `
      INSERT INTO attendance (staff_id, date, status, session_type, work_note, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(staff_id, date) DO UPDATE SET
        status = excluded.status,
        session_type = excluded.session_type,
        work_note = excluded.work_note,
        updated_at = datetime('now')
    `,
    args: [staffId, date, status, normalizedSession, workNote],
  });

  const res = await db.execute({
    sql: `
      SELECT
        s.id AS staff_id,
        s.name,
        s.role,
        a.date,
        a.status,
        a.session_type,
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
  const todayISO = getLocalDateISO();

  const staffList = await getStaff();
  const prefix = `${month}-%`;

  const reports = [];
  for (const member of staffList) {
    const res = await db.execute({
      sql: `
        SELECT date, status, COALESCE(session_type, 'full') AS session_type, work_note
        FROM attendance
        WHERE staff_id = ? AND date LIKE ?
        ORDER BY date DESC
      `,
      args: [member.id, prefix],
    });

    const cleaningMember = isCleaningDuty(member);
    const cookingMember = isCookingDuty(member);
    const byDate = new Map(res.rows.map((r) => [r.date, r]));

    if (cleaningMember) {
      for (let day = 1; day <= daysInMonth; day++) {
        const dateStr = `${month}-${String(day).padStart(2, '0')}`;
        if (dateStr <= todayISO && isSunday(dateStr)) {
          const existing = byDate.get(dateStr);
          byDate.set(dateStr, {
            date: dateStr,
            status: 'present',
            session_type: 'full',
            work_note: (existing && existing.work_note) || 'Sunday (Paid)',
          });
        }
      }
    }

    const history = Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
    const totalDays = history.length;
    const presentDays = history.filter((r) => r.status === 'present').length;
    const halfDays = cookingMember
      ? history.filter((r) => r.status === 'present' && r.session_type === 'half').length
      : 0;
    const fullDays = presentDays - halfDays;
    const absentDays = history.filter((r) => r.status === 'absent').length;
    const percentage = totalDays > 0 ? Math.round((presentDays / totalDays) * 100) : 0;
    const monthlySalary = Number(member.monthly_salary) || 0;
    const calculatedSalary = Math.round((presentDays / daysInMonth) * monthlySalary);

    reports.push({
      staff_id: member.id,
      name: member.name,
      role: member.role,
      is_cooking_duty: cookingMember,
      monthly_salary: monthlySalary,
      calculated_salary: calculatedSalary,
      days_in_month: daysInMonth,
      total_days: totalDays,
      present_days: presentDays,
      full_days: fullDays,
      half_days: halfDays,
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
  isSunday,
  isCleaningDuty,
  isCookingDuty,
  getLocalDateISO,
};
