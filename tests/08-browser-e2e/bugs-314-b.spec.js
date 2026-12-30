'use strict';

// The bugs that 3.13 left open, group B: leave, class cover and approvals. Each one is checked where the user sees it.

const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

let server; let seed;
test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('bugs314'); seed = server.seed; });
test.afterAll(async () => { if (server) await server.stop(); });

async function open(page, who, address) {
  await page.clock.install({ time: new Date(seed.now) });
  await signIn(page, seed[who]);
  await page.addLocatorHandler(page.locator('#m-live-slot.open'), () => page.evaluate(() => window.closeModal('m-live-slot')));
  await page.goto(server.baseUrl + address);
}
async function call(who, method, path, body) {
  const res = await fetch(server.baseUrl + path, { method, headers: { Authorization: `Bearer ${seed[who].token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}
/** Meena asks a colleague to take one period of a day. */
const askFor = (who, date, periodNumber) => call('meena', 'POST', '/api/leave/teacher/apply', {
  category: 'Permission', leaveType: 'Permission', slot: 'periods', periods: [periodNumber], fromDate: date, toDate: date, reason: 'Hospital visit',
  substitutions: [{ date, periodNumber, substituteTeacherTrackId: seed[who].user.trackId, substituteTeacherName: seed[who].user.fullName }],
});

async function leaveForm(page, date, half) {
  await open(page, 'meena', '/teacher/leaves');
  await page.locator('button', { hasText: 'Apply for Leave' }).first().click();
  await page.locator('#tl-slot').selectOption(half);
  await page.locator('#tl-from').fill(date);
  await page.locator('#tl-to').fill(date);
}

for (const [half, own, other] of [['FN', 'Period 1', 'Period 6'], ['AN', 'Period 6', 'Period 1']]) {
  test(`BUG-114 a ${half} leave asks for cover in its own half only, and is sent`, async ({ page }) => {
    await leaveForm(page, seed.dates.monday, half);
    const list = page.locator('#tl-affected-slots-container');
    await expect(page.locator('#tl-slots-count-badge')).toHaveText('1 class slot(s)');
    await expect(list).toContainText(own);
    await expect(list).not.toContainText(other);

    await list.getByRole('button', { name: 'Find Substitute' }).click();
    await page.locator('#fsf-search').fill('Sita');
    await page.locator('#fsf-faculty-list .sub-go').click();
    await expect(list).toContainText('Sub: Sita Raman');
    await page.locator('#tl-reason').fill('Family function');
    const sent = page.waitForResponse((r) => r.url().endsWith('/api/leave/teacher/apply'));
    await page.locator('#m-teacher-apply-leave [onclick*="submitTeacherLeaveApplication(false)"], #m-teacher-apply-leave [onclick="submitTeacherLeaveApplication()"]').click();
    expect((await sent).status()).toBe(201);
    await expect(page.locator('#m-teacher-apply-leave')).toBeHidden();

    // The HOD is told about this half only: Sita was asked, and the other half needs nobody
    const { items } = await call('hod', 'GET', '/api/controller/inbox');
    const leave = items.find((i) => i.context?.reason === 'Family function' && i.context.substitutions.some((s) => own === `Period ${s.periodNumber}` && s.status === 'pending'));
    expect(leave.context.substitutions.map((s) => `Period ${s.periodNumber}`)).toEqual([own]);
    expect(leave.context.uncoveredCount).toBe(0);
  });
}

test('BUG-115 for a double class only teachers who are free in both periods are offered', async ({ page }) => {
  await leaveForm(page, seed.dates.tuesday, 'Full Day');
  await page.locator('#tl-affected-slots-container').getByRole('button', { name: 'Find Substitute' }).click();
  await expect(page.locator('#fsf-header-sub')).toContainText('periods 2 and 3');
  await expect(page.locator('#fsf-results-summary')).toContainText('free in periods 2 and 3');
  const list = page.locator('#fsf-faculty-list');
  await expect(list).toContainText('Sita Raman');
  await expect(list).not.toContainText('Ravi Shankar');
  await page.locator('#cdd-trig-fsf-period').click();
  await page.locator('.tt-custom-dropdown.is-open .tt-dropdown-item[data-val="2"]').click();
  await expect(page.locator('#fsf-results-summary')).toContainText('free in period 2 on');
  await expect(list).toContainText('Ravi Shankar');
});

test('BUG-116 a clash is named, and declining asks for a reason', async ({ page }) => {
  await askFor('ravi', seed.dates.monday, 1);
  await open(page, 'ravi', '/teacher/leaves');
  await page.locator('#tab-tl-duties').click();
  const row = page.locator('#tl-pending-subs-wrap .tl-pending-sub-card').filter({ hasText: 'Meena Lakshmi' });
  await row.getByRole('button', { name: 'Accept' }).click();
  await expect(page.locator('body')).toContainText('Schedule clash: you already have II CSE D');
  await expect(row).not.toContainText('Retry');
  await expect(row.getByRole('button', { name: 'Accept' })).toBeEnabled();

  await row.getByRole('button', { name: 'Decline' }).click();
  const ask = page.locator('#eams-popup-window-bg');
  await ask.locator('#eams-popup-confirm-btn').click();
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('alert')).toHaveText('Please enter a reason before declining.');
  await ask.locator('#eams-popup-input').fill('I have a class then');
  await ask.locator('#eams-popup-confirm-btn').click();
  await expect(row).toHaveCount(0);
});

test('BUG-055 the week view shows the periods that are really taken over', async ({ page, browser }) => {
  const date = seed.dates.wednesday;
  const { leaveRequest } = await call('meena', 'POST', '/api/leave/teacher/apply', {
    category: 'Leave', leaveType: 'Casual Leave', slot: 'periods', periods: [7], fromDate: date, toDate: date, reason: 'Hospital visit', isEmergency: true,
    substitutions: [{ date, periodNumber: 7, substituteTeacherTrackId: seed.sita.user.trackId, substituteTeacherName: 'Sita Raman' }],
  });
  expect(leaveRequest.substitutions.map((s) => s.periodNumber)).toEqual([7]);
  await call('sita', 'POST', `/api/substitution/${leaveRequest.substitutions[0]._id}/accept`, { leaveId: leaveRequest._id });
  await call('hod', 'PUT', `/api/leave/teacher/${leaveRequest._id}/hod-approve`, {});

  const week = async (p, who) => {
    await open(p, who, '/teacher/schedule/week');
    await expect(p.locator('#sched-health-text')).toHaveText('All slots regular & active');
    await p.locator('#sched-btn-next').click();
    await p.locator('#sched-btn-next').click();
  };
  await week(page, 'sita');
  await expect(page.locator('#sched-health-text')).toHaveText('1 cover duty');
  const lab = page.locator('#pg-sched').getByText('Compiler Laboratory').locator('visible=true');
  await expect(lab).toHaveCount(1);
  await expect(page.locator('#pg-sched')).toContainText('14:00–14:45');

  const other = await browser.newPage();
  await week(other, 'meena');
  await expect(other.locator('#sched-health-text')).toHaveText('1 covered by a substitute');
  await expect(other.locator('#pg-sched')).toContainText('14:45–16:30');
  await other.close();
});

test('BUG-052 the HOD sees the periods nobody has said yes to', async ({ page }) => {
  const date = seed.dates.monday;
  const { leaveRequest } = await call('meena', 'POST', '/api/leave/teacher/apply', {
    category: 'Leave', leaveType: 'Casual Leave', slot: 'Full Day', fromDate: date, toDate: date, reason: 'Hospital visit',
    substitutions: [['ravi', 1], ['sita', 6]].map(([who, periodNumber]) => ({ date, periodNumber, substituteTeacherTrackId: seed[who].user.trackId, substituteTeacherName: seed[who].user.fullName })),
  });
  await call('ravi', 'POST', `/api/substitution/${leaveRequest.substitutions[0]._id}/reject`, { leaveId: leaveRequest._id, reason: 'I have a class then' });
  await open(page, 'hod', '/controller/inbox');
  await page.getByText(`Casual Leave · 1 day(s) · ${date} to ${date}`).locator('visible=true').first().click();
  await expect(page.locator('body')).toContainText('Hospital visit');
  await expect(page.locator('body')).toContainText('2 periods without confirmed cover (1 declined, 1 not answered)');
});

test('BUG-060, 109 and 120 the inbox and the dashboard count what waits for this person', async ({ page }) => {
  const queue = await call('teacher', 'GET', '/api/od/pending?type=all');
  const passed = queue.pending[0];
  await open(page, 'teacher', '/teacher');
  const kpi = page.locator('#kpi-pending-approvals');
  await expect(kpi).toHaveText(/^\d+$/);
  const before = Number(await kpi.textContent());

  // Anu is the mentor and the class advisor: two steps, then it is with the HOD
  await call('teacher', 'POST', `/api/od/${passed._id}/approve`, { remarks: 'Fine' });
  await call('teacher', 'POST', `/api/od/${passed._id}/approve`, { remarks: 'Fine' });
  const after = await call('teacher', 'GET', '/api/od/pending?type=all');
  expect(after.pending.some((r) => r._id === passed._id)).toBe(false);

  await page.goto(`${server.baseUrl}/teacher/approvals/od`);
  const list = page.locator('#appr-list');
  const team = list.locator('.appr-card').filter({ hasText: 'Robotics Meet' });
  await expect(team).toContainText('Team ready');
  await expect(page.locator(`#appr-card-${passed._id}`)).toHaveCount(0);
  await expect(list.locator('.appr-card')).toHaveCount(after.pending.length + 1);
  await page.locator('#appr-status-pills [data-status="approved"]').click();
  await expect(page.locator(`#appr-card-${passed._id}`)).toContainText('Approved by you, now with the HOD');
  await expect(page.locator(`#appr-card-${passed._id}`).getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  await page.goto(`${server.baseUrl}/teacher`);
  await expect(kpi).toHaveText(String(before - 1));

  await page.goto(`${server.baseUrl}/teacher/approvals/od`);
  await team.getByRole('button', { name: 'Authorize & Submit' }).click();
  await expect(list.locator('.appr-card').filter({ hasText: 'Team ready' })).toHaveCount(0);
  // Its members now have a request of their own, and that one waits for the class advisor
  await expect(list.locator('.appr-card').filter({ hasText: 'Robotics Meet' }).filter({ hasText: 'Pending' })).toHaveCount(1);
});

test('BUG-120 the dashboard shows a dash until the server has answered', async ({ page }) => {
  await page.route('**/api/od/pending**', (route) => route.abort());
  await open(page, 'teacher', '/teacher');
  await expect(page.locator('#kpi-pending-approvals')).toHaveText('–');
  await expect(page.locator('#kpi-appr-pill')).toHaveText('Not counted yet');
});

test('BUG-121 every tab of My Leaves has its own address', async ({ page }) => {
  await open(page, 'ravi', '/teacher/leaves/substitutes');
  await expect(page.locator('#tab-tl-duties')).toHaveClass(/\bact\b/);
  await expect(page.locator('#cont-tl-duties')).toBeVisible();
  await expect(page.locator('#cont-tl-apps')).toBeHidden();
  await page.locator('#tab-tl-apps').click();
  await expect(page).toHaveURL(/\/teacher\/leaves\/applications$/);
  await page.locator('#tab-tl-duties').click();
  await expect(page).toHaveURL(/\/teacher\/leaves\/duties$/);
  await page.reload();
  await expect(page.locator('#cont-tl-duties')).toBeVisible();
});
