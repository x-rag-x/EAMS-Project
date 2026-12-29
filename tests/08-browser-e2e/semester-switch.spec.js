'use strict';

// Semester change, phase 6: booking a switch on Manage > Years, the desk of the HOD, and the pages after the switch.

const path = require('path');
const { test, expect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

const shot = async (page, name) => { if (!process.env.SHOTS) return; await page.waitForTimeout(3500); await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), fullPage: true }); };
const day = (ymd, extra = {}) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC', ...extra });
const short = ymd => day(ymd, { month: 'short', year: 'numeric' });
const plus = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function open(page, server, who, address, width = 1366) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewportSize({ width, height: 800 });
  await signIn(page, who);
  await page.goto(`${server.baseUrl}${address}`);
  return errors;
}

test.describe('before the switch', () => {
  let server; let seed;
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('semesterSwitch'); seed = server.seed; });
  test.afterAll(async () => { if (server) await server.stop(); });

  test('the four steps book a switch, and the page shows what is missing', async ({ page }) => {
    test.setTimeout(90000);
    const errors = await open(page, server, seed.sudo, '/manage/years');
    const row = page.locator('#term-dates-tbody tr[data-semester="4"]');
    await expect(row).toContainText('Planned', { timeout: 30000 });
    await expect(page.locator('#switch-attention')).toContainText('no switch is booked');
    await expect(page.locator('.yr-batch-state')).toHaveText('Not booked');
    await row.getByRole('button', { name: /Book the switch/ }).click();

    const form = page.locator('#switch-modal-bg');
    const next = form.locator('#sf-next');
    await expect(form.locator('#sf-batches')).toContainText('Year II, semester 3 to year II, semester 4');
    await expect(form.getByRole('checkbox')).toBeChecked();
    await shot(page, 'phase6-step1');
    await next.click();
    await expect(form.locator('#sf-start')).toHaveValue(seed.start);
    await form.locator('#sf-start').fill(plus(seed.start, -1));
    await next.click();
    await expect(form.locator('#sf-error')).toContainText('is a Sunday');
    await form.locator('#sf-start').fill(seed.start);
    await shot(page, 'phase6-step2');
    await next.click();
    await expect(form.locator('#sf-window')).toHaveValue(`${plus(seed.start, -1)}T20:00`);
    await expect(form.locator('#sf-others')).toContainText('No other maintenance window');
    await shot(page, 'phase6-step3');
    await next.click();
    await expect(form.locator('#sf-review')).toContainText('1 class and 3 students move');
    await expect(form.locator('#sf-review')).toContainText('1 class is not ready yet');
    await expect(form.locator('#sf-review')).toContainText('1 home hall, reps of 1 class');
    await shot(page, 'phase6-step4');
    await next.click();

    await expect(form).not.toHaveClass(/open/);
    await expect(row).toContainText('Booked, ', { timeout: 15000 });
    const card = page.locator('.sw-card');
    await expect(card).toContainText('2025-2029 to semester 4');
    await expect(card).toContainText('1 of 1 class not ready');
    await expect(card).toContainText(seed.className);
    await expect(page.locator('.yr-batch-state')).toHaveText('0 of 1 classes ready');
    await expect(page.locator('#switch-attention')).toContainText('1 of 1 class not ready');
    await shot(page, 'phase6-booked');
    expect(errors).toEqual([]);
  });

  test('the HOD sees the days left and chooses the hall and the reps', async ({ page }) => {
    const errors = await open(page, server, seed.hod, '/hod');
    const card = page.locator('#ov-next');
    await expect(card).toContainText('2025-2029 to semester IV', { timeout: 30000 });
    await expect(card).toContainText('days left');
    await expect(card).toContainText('0 of 1 class ready');
    await card.getByRole('button', { name: /Hall and reps/ }).click();
    const popup = page.locator('#class-plan-bg');
    await popup.getByLabel('Home hall').selectOption({ label: `${seed.newRoom} (60 seats)` });
    await popup.getByLabel('First class rep').selectOption({ index: 2 });
    await shot(page, 'phase6-plan');
    await popup.getByRole('button', { name: 'Save' }).click();
    await expect(card).toContainText(`Hall ${seed.newRoom}, 1 class rep`, { timeout: 15000 });
    await shot(page, 'phase6-hod');
    expect(errors).toEqual([]);
  });

  test('an advisor chooses the reps on My classes, not the hall', async ({ page }) => {
    const errors = await open(page, server, seed.advisor, '/teacher/classes');
    const note = page.locator('#mc-semesters');
    await expect(note).toContainText(`${seed.className} moves to Sem IV on ${day(seed.start)}. 1 class rep chosen.`, { timeout: 30000 });
    await note.getByRole('button').click();
    const popup = page.locator('#class-plan-bg');
    await expect(popup.getByLabel('Second class rep')).toBeVisible();
    await expect(popup.getByLabel('Home hall')).toHaveCount(0);
    await popup.getByLabel('Second class rep').selectOption({ index: 1 });
    await popup.getByRole('button', { name: 'Save' }).click();
    await expect(note).toContainText('2 class reps chosen', { timeout: 15000 });
    expect(errors).toEqual([]);
  });

  test('the date is changed with its window, and the switch can be cancelled', async ({ page }) => {
    const errors = await open(page, server, seed.sudo, '/manage/years');
    const card = page.locator('.sw-card');
    await card.getByRole('button', { name: 'Change the date' }).click({ timeout: 30000 });
    const popup = page.locator('#dates-modal-bg');
    await popup.getByLabel('Effective from').fill(seed.later);
    await expect(popup.getByLabel('Muster closes at')).toHaveValue(`${plus(seed.later, -1)}T20:00`);
    await expect(popup.locator('#dc-preview')).toContainText('No register changes its semester');
    await shot(page, 'phase6-change');
    await popup.getByRole('button', { name: 'Save dates' }).click();
    await expect(card).toContainText(short(seed.later), { timeout: 15000 });

    await card.getByRole('button', { name: 'Cancel the switch' }).click();
    const ask = page.locator('#eams-popup-window-bg');
    await ask.locator('input:visible, textarea:visible').fill('The syllabus is late');
    await ask.locator('#eams-popup-confirm-btn').click();
    await expect(page.locator('#term-dates-tbody tr[data-semester="4"]')).toContainText('Planned', { timeout: 15000 });
    await expect(page.locator('#switch-card')).toBeHidden();
    await page.locator('#term-dates-tbody tr[data-semester="4"] [data-history]').click();
    await expect(page.locator('.yr-history')).toContainText('The syllabus is late');
    expect(errors).toEqual([]);
  });

  test('a person who may only look has no button that changes something', async ({ page }) => {
    await open(page, server, seed.viewer, '/manage/years');
    await expect(page.locator('#term-dates-tbody tr[data-semester="4"]')).toContainText('Planned', { timeout: 30000 });
    await expect(page.locator('#open-switch-form')).toBeHidden();
    await expect(page.locator('#pg-years').locator('[data-book], [data-change], [data-do], [data-plan]')).toHaveCount(0);
  });

  test('a running and a stopped switch show their steps', async ({ page }) => {
    let status = 'running';
    // The answer of the server is made up here: a real switch closes the portal within seconds
    await page.route(/\/api\/rollovers(\?.*)?$/, route => route.fulfill({ json: { ok: true, data: [{
      trackId: 'ROL-26-000009', batch: '2025-2029', semester: 4, effectiveDate: seed.start, status, open: true, direction: 'forward', toTermId: 'x', error: status === 'stopped' ? 'The backup store is full' : '',
      steps: [{ key: 'lock', status: 'done' }, { key: 'check', status: 'done' }, status === 'running' ? { key: 'backup', status: 'running' } : { key: 'backup', status: 'failed', error: 'The backup store is full' }]
    }] } }));
    await page.route(/\/api\/rollovers\/ROL-26-000009(\?.*)?$/, route => route.fulfill({ json: { ok: true, data: { undoRefused: '' } } }));
    await open(page, server, seed.sudo, '/manage/years');
    const steps = page.locator('.sw-steps li');
    await expect(steps).toHaveCount(11, { timeout: 30000 });
    await expect(page.locator('.sw-steps [aria-current="step"]')).toContainText('Make a backup');
    await shot(page, 'phase6-running');
    status = 'stopped';
    await expect(page.locator('.sw-state')).toHaveText('Stopped', { timeout: 15000 }); // it asks again by itself
    await expect(page.locator('.sw-card').getByRole('button')).toHaveText(['Continue', 'Take the switch back']);
  });
});

test.describe('after the switch', () => {
  let server; let seed;
  test.beforeAll(async () => { test.setTimeout(120000); server = await startSeededServer('semesterStarted'); seed = server.seed; });
  test.afterAll(async () => { if (server) await server.stop(); });

  test('the teacher sees until when the old semester can be corrected', async ({ page }) => {
    const errors = await open(page, server, seed.teacher, '/teacher/classes');
    await expect(page.locator('#mc-semesters')).toHaveText(`Sem III, open for correction until ${day(seed.until)}: ${seed.className}`, { timeout: 30000 });
    await expect(page.locator('#pg-my-classes')).toContainText('Student CSE0', { timeout: 20000 }); // the students of the new semester's classes
    await shot(page, 'phase6-teacher');
    expect(errors).toEqual([]);
  });

  test('the student sees one attendance for each semester', async ({ page }) => {
    const errors = await open(page, server, seed.student, '/student/attendance');
    const list = page.locator('#sx-attendance-root .sems');
    await expect(list.locator('.mc')).toHaveCount(2, { timeout: 30000 });
    await expect(list).toContainText(/Sem(ester)? IV/);
    await expect(list).toContainText('0%');
    await expect(list).toContainText('100%');
    await shot(page, 'phase6-student');
    expect(errors).toEqual([]);
  });

  test('a sudo admin moves the first day of the running semester after seeing what changes', async ({ page }) => {
    test.setTimeout(90000);
    const errors = await open(page, server, seed.sudo, '/manage/years');
    const row = page.locator('#term-dates-tbody tr[data-semester="4"]');
    await expect(row).toContainText('Running', { timeout: 30000 });
    await expect(page.locator('[data-do="undo"]')).toHaveCount(0); // attendance was saved already
    await row.getByRole('button', { name: /Change the dates/ }).click();
    const popup = page.locator('#dates-modal-bg');
    await popup.getByLabel('Effective from').fill(seed.third);
    await expect(popup.locator('#dc-preview')).toContainText(`2 registers of ${day(seed.start)} and ${day(seed.second)} change from semester 4 to semester 3.`);
    await expect(popup.locator('#dc-preview')).toContainText('CSE IV S0 (2)');
    await shot(page, 'phase6-running-date');
    await popup.getByLabel('Reason').fill('The circular named the wrong day');
    await popup.getByRole('button', { name: 'Save dates' }).click();
    const ask = page.locator('#eams-popup-window-bg');
    await ask.locator('#eams-popup-input').fill(seed.password);
    await ask.locator('#eams-popup-confirm-btn').click();
    await expect(row).toContainText(short(seed.third), { timeout: 20000 });
    await row.locator('[data-history]').click();
    await expect(page.locator('.yr-history')).toContainText('The circular named the wrong day');
    expect(errors).toEqual([]);
  });
});
