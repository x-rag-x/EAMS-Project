'use strict';

// The bugs that 3.13 left open, group E: calendar, times and student pages.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('bugs314'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

async function open(page, who, address) {
  await page.clock.install({ time: new Date(seed.now) });
  await signIn(page, seed[who]);
  await page.goto(server.baseUrl + address);
}
const call = async (who, method, path, body) => (await fetch(server.baseUrl + path, { method, headers: { Authorization: `Bearer ${seed[who].token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();

test('BUG-113 a new registration window starts now, on the clock of the college', async ({ page }) => {
  await open(page, 'sudo', '/admin/trust/windows');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => window.openCreateWindowModal());
  await expect(page.locator('#win-from')).toHaveValue('2027-01-04T12:40');
  await expect(page.locator('#win-to')).toHaveValue('2027-01-11T12:40');
});

test('BUG-074 an exam keeps its hours and its department in College Days, also after an edit', async () => {
  const cse = (await call('sudo', 'GET', '/api/departments')).find((d) => d.code === 'CSE');
  const made = await call('sudo', 'POST', '/api/exams', {
    title: 'Model Exam', examType: 'Semester', semester: 'III', year: 'II', academicYear: '2026-2027', batch: '2025-2029', deptId: cse._id, Dates: ['2027-01-20'], timing: { start: '09:00', end: '16:00' },
  });
  expect(made.error, JSON.stringify(made)).toBeUndefined();
  const day = async () => (await call('sudo', 'GET', '/api/calendar?month=1&year=2027')).find((d) => d.dateKey === '2027-01-20').details.map((d) => [d.year, d.deptCode, d.dayType, d.timing.start, d.timing.end]);
  expect(await day()).toEqual([['II', 'CSE', 'exam', '09:00', '16:00']]);
  await call('sudo', 'PUT', `/api/exams/${(made.exam || made.data || made).ExamTrackId}`, { title: 'Model Exam 2' });
  expect(await day()).toEqual([['II', 'CSE', 'exam', '09:00', '16:00']]);
});

test('BUG-089 the month of a teacher names a holiday of the HOD and an exam, and so does the week of My Schedule', async ({ page }) => {
  await call('sudo', 'POST', '/api/exams', { title: 'Lab Exam', examType: 'Semester', semester: 'III', year: 'II', academicYear: '2026-2027', batch: '2025-2029', isCommonExam: true, Dates: ['2027-01-21'], timing: { start: '09:00', end: '16:00' } });
  const answer = await call('hod', 'POST', '/api/controller/calendar/holiday', { date: '2027-01-28', type: 'holiday', comments: 'Department day' });
  expect(answer.ok, JSON.stringify(answer)).toBe(true);
  await open(page, 'meena', '/teacher');
  const day = (n) => page.locator('#calgrid .cday:not(.emp)').nth(n - 1);
  await expect(day(28)).toHaveAttribute('title', 'Department day');
  await expect(day(28)).toHaveClass(/has-holiday/);
  await expect.poll(() => day(28).evaluate((el) => getComputedStyle(el, '::after').content), 'the mark is drawn').toBe('""');
  await expect(day(21)).toHaveAttribute('title', /^Exam: Lab Exam/);
  await expect(day(27)).not.toHaveAttribute('title', /./);
  const week = await call('meena', 'GET', '/api/mxm/published/faculty/week?date=2027-01-28');
  expect(week.data.days.find((d) => d.date === '2027-01-28').holidayReason).toBe('Department day');
});

test('BUG-118 the week of a student starts with Monday', async ({ page }) => {
  await open(page, 'student', '/student/timetable');
  const list = page.locator('[data-ro-weekly-fallback="1"]');
  await expect(list).toContainText('Showing your live weekly timetable');
  const days = (await list.innerText()).split('\n').filter((l) => /^[A-Z]\w+day$/.test(l));
  expect(days).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
});

test('BUG-067 a student of "II Year" is in year II', async ({ page }) => {
  await open(page, 'yearTwo', '/student/profile');
  const cards = page.locator('#view-profile');
  await expect(cards).toContainText(/Year II\s*Current Year/);
  await expect(cards).not.toContainText(/Year I\s*Current Year/);
  await expect(cards).toContainText(/Year III\s*Upcoming/);
});

test('BUG-091 the inbox of the HOD shows dashes until the server has answered', async ({ page }) => {
  let release; const gate = new Promise((r) => { release = r; });
  await page.route('**/api/controller/inbox?**', async (route) => { await gate; await route.continue(); });
  await open(page, 'hod', '/hod/inbox');
  for (const id of ['#inbox-mode-pending-count', '#ix-kpi-pending', '#ix-kpi-urgent', '#ix-pending-stream-count', '#inbox-count-all']) await expect(page.locator(id)).toHaveText('—');
  release();
  await expect(page.locator('#ix-kpi-pending')).toHaveText(/^\d+$/);
  await expect(page.locator('#ix-pending-stream-count')).toHaveText(/\d+ items?/);
});

test('BUG-097 the old address of the rep page opens the rep page', async ({ page }) => {
  await open(page, 'student', '/student/rep-att');
  await expect(page.locator('#view-rep-att')).toBeVisible();
  await expect(page).toHaveURL(/\/student\/reports$/);
});
