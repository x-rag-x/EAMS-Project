'use strict';

// The bugs that 3.13 left open, group C: figures about teachers and departments.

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
const get = async (who, path) => (await fetch(server.baseUrl + path, { headers: { Authorization: `Bearer ${seed[who].token}` } })).json();
const inDept = (list, code) => list.filter((t) => t.deptCode === code).length;

test('BUG-002, 078 and 008 every page counts the same teachers', async ({ page }) => {
  const teachers = await get('sudo', '/api/teachers');
  await open(page, 'sudo', '/admin/department');
  const card = page.locator('.dept-card, .dc, [data-dept-id]').filter({ hasText: 'Computer Science' }).first();
  await expect(card).toContainText(new RegExp(`Teachers\\s*${inDept(teachers, 'CSE')}(?!\\d)`));
  await expect(page.locator('#dept-stat-teachers')).toHaveText(String(teachers.length));
  await expect(page.locator('#teach-count')).toHaveText(String(teachers.length));

  // The Teachers page may be showing one department: the cards of the others keep their number
  await page.evaluate(() => window.nav('teachers'));
  await expect(page.locator('#t-stat-teachers')).toHaveText(String(teachers.length));
  await page.evaluate((id) => { const s = document.getElementById('tf-dept'); s.value = id; s.dispatchEvent(new Event('change', { bubbles: true })); }, teachers.find((t) => t.deptCode === 'IT').deptId);
  await expect(page.locator('#tgr')).not.toContainText('Meena Lakshmi');
  await page.evaluate(() => window.nav('depts'));
  await expect(card).toContainText(new RegExp(`Teachers\\s*${inDept(teachers, 'CSE')}(?!\\d)`));
});

test('BUG-002 the Faculty tab of a department names its teachers', async ({ page }) => {
  const teachers = await get('sudo', '/api/teachers');
  await open(page, 'sudo', '/admin/department');
  await expect(page.locator('#dept-stat-teachers')).toHaveText(String(teachers.length));
  await page.evaluate((id) => window.openDeptModal(id, 'faculty'), teachers.find((t) => t.deptCode === 'CSE').deptId);
  const list = page.locator('#dm-faculty-container');
  await expect(list).toContainText('Meena Lakshmi');
  await expect(list.locator('tbody tr')).toHaveCount(inDept(teachers, 'CSE'));
});

test('BUG-002 a department that is opened early says that its teachers are loading, then names them', async ({ page }) => {
  const teachers = await get('sudo', '/api/teachers');
  let release; const gate = new Promise((r) => { release = r; });
  await page.route('**/api/teachers', async (route) => { await gate; await route.continue(); });
  await open(page, 'sudo', '/admin/department');
  await expect(page.locator('#department-list, #dgr, #pg-depts').first()).toContainText('Computer Science');
  await page.evaluate((id) => window.openDeptModal(id, 'faculty'), teachers.find((t) => t.deptCode === 'CSE').deptId);
  const list = page.locator('#dm-faculty-container');
  await expect(list).toContainText('Loading');
  await expect(page.locator('#dm-badge-tchr')).toHaveText('—');
  release();
  await expect(list).toContainText('Meena Lakshmi');
  await expect(page.locator('#dm-badge-tchr')).toHaveText(String(inDept(teachers, 'CSE')));
});

test('BUG-017 a Sudo Admin sees the subjects and classes of every teacher', async ({ page }) => {
  await open(page, 'sudo', '/admin/teacher');
  const card = page.locator('#tgr > *').filter({ hasText: 'Meena Lakshmi' });
  await expect(card).toContainText(/Subjects\s*2/);
  await page.evaluate((id) => window.openTeacherModal(id, 'allocations'), seed.meena.user._id);
  await expect(page.locator('#td-allocations-container')).toContainText('Compiler Laboratory');
  await expect(page.locator('#td-allocations-container')).toContainText('II CSE E');
});

test('BUG-077 the teacher window shows what was just saved', async ({ page }) => {
  await open(page, 'sudo', '/admin/teacher');
  await expect(page.locator('#tgr')).toContainText('Ravi Shankar');
  for (const title of ['Associate Professor', 'Assistant Professor']) {
    await page.evaluate((id) => window.openTeacherModal(id, 'edit'), seed.ravi.user._id);
    await page.locator('#td-edit-dg').selectOption(title);
    await page.locator('#m-tch-detail').getByRole('button', { name: /^Save/ }).click();
    await expect(page.locator('#td-overview-content')).toBeVisible();
    await expect(page.locator('#td-overview-content')).toContainText(title);
  }
});

test('BUG-031 one number and one status for a teacher on every page', async ({ browser }) => {
  const see = async (who, address) => {
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
    await open(page, who, address);
    return page;
  };
  const [teacher, controller, staff, timetable] = await Promise.all([
    see('hod', '/teacher/workload'), see('hod', '/controller/staff/workload'), see('hod', '/controller/staff/directory'), see('sudo', '/timetable/workload'),
  ]);
  // Teacher portal: the row, the list to jump to and the card
  const row = teacher.locator('#teacher-workload-container tbody tr').filter({ hasText: 'Meena Lakshmi' }).first();
  await expect(row).toContainText(/8 hrs\/wk\s*5 hrs\s*3 hrs/, { timeout: 20000 }); // four pages load at once
  await expect(row).toContainText('Within range (8h)');
  await expect(teacher.locator('.tt-quick-jump-pill').filter({ hasText: 'Meena Lakshmi' })).toContainText('8h');
  const card = teacher.locator('#fac-slot-card-meena-lakshmi .panel-head');
  await expect(card).toContainText('8 hrs/wk');
  await expect(card).toContainText('5h Theory');
  await expect(card).not.toContainText('Over');
  // The page draws the list again when its last answer is in, which can swallow a click
  await expect(async () => {
    const inspect = row.getByRole('button', { name: /Inspect Load/ });
    if (await inspect.count()) await inspect.click({ timeout: 3000 });
    await expect(teacher.locator('#teacher-workload-container tbody tr').filter({ hasText: 'Theory of Computation' }).first()).toContainText('5 hrs/wk', { timeout: 3000 });
  }).toPass({ timeout: 25000 });

  for (const page of [controller, timetable]) {
    const line = page.locator('[data-wl-row-name="Meena Lakshmi"]');
    await expect(line).toContainText('5 theory + 3 lab = 8 periods a week');
    await expect(line).toContainText('Within range');
  }
  const person = staff.locator('#faculty-tbody tr').filter({ hasText: 'Meena Lakshmi' });
  await expect(person).toContainText('8 of 9 hours');
  await expect(person).not.toContainText(/Over the limit|Below/);
  await Promise.all([teacher, controller, staff, timetable].map((p) => p.context().close()));
});

test('BUG-017 the Excel list of teachers has the number of subjects', async ({ page }) => {
  await open(page, 'sudo', '/admin/teacher');
  await expect(page.locator('#tgr > *').filter({ hasText: 'Meena Lakshmi' })).toContainText(/Subjects\s*2/);
  const row = await page.evaluate(() => {
    let rows;
    window.MusterLibs.saveSheets = async (name, sheets) => { rows = sheets[0].rows; };
    window.exportTeachersXlsx();
    return rows.find((r) => r.includes('Meena Lakshmi'));
  });
  expect(row[row.length - 1]).toBe(2);
});
