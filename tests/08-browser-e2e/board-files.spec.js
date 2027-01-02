'use strict';

// A class file on its way from the teacher page to the board of the room: stored on the board before the class, on the whole
// screen when the class starts or when the teacher casts it, and gone when attendance is taken.

const { test, expect: baseExpect } = require('@playwright/test');
const { startSeededServer, signIn } = require('./seededServer');

const expect = baseExpect.configure({ timeout: 10000 });
test.setTimeout(90000); // two pages and a server, also on a busy computer
// The full browser: the small headless one has no PDF viewer, as every real board does
test.use({ channel: 'chromium', actionTimeout: 10000 });

const PICTURE = {
  name: 'trees.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
};
const PDF = {
  name: 'graphs.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]>>endobj\n4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'),
};

let server, seed, errors, contexts;

const control = async (path) => (await fetch(server.seed.controlUrl + path)).json();

test.beforeAll(async () => { server = await startSeededServer('boardFiles'); });
test.afterAll(async () => { if (server) await server.stop(); });
test.beforeEach(async () => { contexts = []; errors = []; seed = await control('/start'); });
test.afterEach(async () => {
  await Promise.all(contexts.map((context) => context.close())); // a board left open would connect again during the next test
  expect(errors).toEqual([]);
});

async function newPage(browser, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'Asia/Kolkata' });
  contexts.push(context);
  await context.route((url) => url.origin !== server.baseUrl, (route) => route.abort()); // fonts from the internet
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install({ time: new Date(seed.now) });
  return page;
}

/** Signs the board of LH-204 in, on an open board page, with a code that the teacher got for it. */
async function signInBoard(page) {
  const res = await fetch(`${server.baseUrl}/api/board-materials/boards/${seed.boardId}/temp-code`, {
    method: 'POST', headers: { Authorization: `Bearer ${seed.token}`, 'Content-Type': 'application/json' }, body: '{}',
  });
  const setupBtn = page.locator('#awaitingApprovalOverlay [data-act="setup"]');
  if (await setupBtn.isVisible().catch(() => false)) {
    await setupBtn.click();
  } else {
    await expect(page.locator('#setupModal')).toBeVisible();
  }
  await page.locator('#setupDeviceId').fill(seed.deviceId);
  await page.locator('#setupPin0').click();
  await page.keyboard.type((await res.json()).data.code);
  await page.locator('#setupConnectBtn').click();
  await expect(page.locator('#netStatusText')).toHaveText('Online', { timeout: 30000 }); // four requests, one after the other
  await expect(page.locator('#setupModal')).toBeHidden();
}

async function openBoard(browser, viewport) {
  const page = await newPage(browser, viewport);
  page.loads = [];
  page.on('request', (r) => { if (r.url().includes('/api/board-materials/stream/')) page.loads.push(r.url()); });
  await page.goto(`${server.baseUrl}/board.html`);
  await signInBoard(page);
  return page;
}

/** A slow network: the server answers at once, and the page gets the answers when they are let through. */
async function holdAnswers(page, url) {
  const held = [];
  await page.route(url, async (route) => {
    const response = await route.fetch();
    held.push(() => route.fulfill({ response }));
  });
  return held;
}

/** My Schedule of the teacher, with the plan of the class at 10:45 open. */
async function openPlan(browser, viewport) {
  const page = await newPage(browser, viewport);
  await signIn(page, seed);
  await page.goto(`${server.baseUrl}/teacher/schedule`);
  await page.locator('#m-live-slot .modal-close').click(); // the reminder that a class starts
  await page.locator('#stab-day').click();
  await expect(page.locator('#tm-plan-title')).toHaveText('Data Structures');
  await expect(page.locator('#tm-dropzone')).toBeVisible(); // the upload form is open while the class has no files
  return page;
}

const upload = (teacher, file) => teacher.locator('#tm-file-input').setInputFiles(file);
const row = (teacher, title) => teacher.locator('#tm-slot-playlist .tm-mat-row', { hasText: title });
const storedOn = (board) => board.evaluate(async () => (await (await caches.open('muster-board-files')).keys()).length);
/** Boards wait up to 15 s before they fetch, so they do not all ask in the same second. */
const expectOneStored = (board) => expect.poll(async () => {
  await board.clock.fastForward(16 * 1000);
  return storedOn(board);
}).toBe(1);

/** The clock moves on the server and on the pages that are open. */
async function moveTo(time, minutes, ...pages) {
  await control(`/time?to=${time}`);
  for (const page of pages) await page.clock.fastForward(minutes * 60 * 1000);
}

async function expectFullScreen(board) {
  const { width, height } = board.viewportSize();
  await expect.poll(() => board.locator('#castView').boundingBox()).toEqual({ x: 0, y: 0, width, height });
  await expect(board.locator('.board-head')).toBeHidden();
  await expect(board.locator('#rail')).toBeHidden();
}

test('a file with auto display is stored before the class, fills the screen when it starts, and goes when attendance is taken', async ({ browser, viewport }) => {
  const board = await openBoard(browser, viewport);
  const teacher = await openPlan(browser, viewport);
  await teacher.getByLabel('Auto display').check();
  await upload(teacher, PICTURE);
  await expect(row(teacher, 'trees')).toContainText('Opens at 10:45 AM');

  await expectOneStored(board);
  expect(board.loads).toHaveLength(1);
  await expect(board.locator('#boardCastStage')).toBeHidden();

  await moveTo('10:45', 5, board, teacher);
  await expect(board.locator('#castView img')).toBeVisible();
  await expect.poll(() => board.locator('#castView img').evaluate((img) => img.naturalWidth)).toBe(1);
  await expectFullScreen(board);
  expect(board.loads, 'it opens from the copy on the board').toHaveLength(1);

  await teacher.locator('#tm-plan-att').getByRole('button', { name: 'Take Attendance' }).click();
  await expect(board.locator('#boardCastStage')).toBeHidden();
  await expect(board.locator('#stTitle')).toHaveText('Data Structures');
  await moveTo('10:46', 1, board, teacher);
  await expect(board.locator('#boardCastStage'), 'it does not come back by itself').toBeHidden();
});

test('a file added during the class is cast on the whole screen, and its pages turn without loading it again', async ({ browser, viewport }) => {
  await control('/time?to=10:50');
  seed.now = new Date(Date.parse(seed.now) + 10 * 60 * 1000);
  const board = await openBoard(browser, viewport);
  const teacher = await openPlan(browser, viewport);
  await expect(teacher.getByLabel('Auto display'), 'the class runs already, so there is Cast').toBeHidden();
  await upload(teacher, PDF);
  await row(teacher, 'graphs').getByRole('button', { name: 'Cast' }).click();

  const page = board.locator('#castView iframe');
  await expect(page).toHaveAttribute('src', /^\/board-files\/\w+#page=1&/);
  await expectFullScreen(board);
  await teacher.locator('#bd-live').getByRole('button', { name: 'Next' }).click();
  await expect(board.locator('#castView iframe').last()).toHaveAttribute('src', /#page=2&/);
  expect(board.loads).toHaveLength(1);

  await row(teacher, 'graphs').getByRole('button', { name: 'Stop casting' }).click();
  await expect(board.locator('#boardCastStage')).toBeHidden();
  await expect(board.locator('#stTitle')).toHaveText('Data Structures');
});

test('the panel of the board is out of the way when attendance is taken', async ({ browser, viewport }) => {
  const teacher = await openPlan(browser, viewport);
  await moveTo('10:46', 6, teacher);
  await upload(teacher, PICTURE);
  await row(teacher, 'trees').getByRole('button', { name: 'Cast' }).click();
  await expect(teacher.locator('#bd-panel')).toBeVisible(); // it opens for the controls of the cast

  await teacher.locator('#sn-att').click();
  await expect(teacher.locator('#bd-panel')).toBeHidden(); // it would cover the class list
});

test('a board without a network opens the file of the class from its own copy', async ({ browser, viewport }) => {
  const board = await openBoard(browser, viewport);
  const teacher = await openPlan(browser, viewport);
  await teacher.getByLabel('Auto display').check();
  await upload(teacher, PICTURE);
  await expect(row(teacher, 'trees')).toBeVisible();
  await expectOneStored(board);

  await board.context().setOffline(true);
  await board.evaluate(() => window.dispatchEvent(new Event('offline')));
  await board.clock.fastForward(5 * 60 * 1000);
  await expect(board.locator('#castView img')).toBeVisible();
  await expectFullScreen(board);
});

test('a board that an administrator disables keeps no files, and comes back by itself when it is active again', async ({ browser, viewport }) => {
  const board = await openBoard(browser, viewport);
  const teacher = await openPlan(browser, viewport);
  await upload(teacher, PICTURE);
  await expect(row(teacher, 'trees')).toBeVisible();
  await expectOneStored(board);

  await control('/board?status=Disabled');
  await expect(board.locator('#setupErr')).toContainText('Disabled');
  await expect.poll(() => storedOn(board)).toBe(0);

  await control('/board?status=Active');
  await board.clock.fastForward(5 * 1000);
  await expect(board.locator('#setupModal')).toBeHidden();
  await expect(board.locator('#netStatusText')).toHaveText('Online');
  await expectOneStored(board);
});

test('a board on a slow network connects once when it is active again', async ({ browser, viewport }) => {
  const board = await openBoard(browser, viewport);
  await control('/board?status=Disabled');
  await expect(board.locator('#setupErr')).toContainText('Disabled');

  const tickets = [];
  board.on('request', (r) => { if (r.url().endsWith('/boards/ws-ticket')) tickets.push(r.url()); });
  const answers = await holdAnswers(board, '**/boards/self-status');
  await control('/board?status=Active');
  await board.clock.runFor(13 * 1000); // it asks every 4 s, also while the first answer is on its way
  await expect.poll(() => answers.length).toBeGreaterThan(1);
  await Promise.all(answers.map((letThrough) => letThrough()));

  await expect(board.locator('#netStatusText')).toHaveText('Online');
  await board.waitForTimeout(1500); // a second connection would replace the first one now
  await expect(board.locator('#netStatusText')).toHaveText('Online');
  expect(tickets).toHaveLength(1);
});

test('two pages of the same board do not throw each other out', async ({ browser, viewport }) => {
  const board = await openBoard(browser, viewport);
  const tickets = [];
  board.on('request', (r) => { if (r.url().endsWith('/boards/ws-ticket')) tickets.push(r.url()); });
  const second = await board.context().newPage();
  await second.goto(`${server.baseUrl}/board.html`);
  await expect(second.locator('#netStatusText')).toHaveText('Online', { timeout: 30000 });
  await expect(board.locator('#netStatusText')).toHaveText('In another window');

  const asked = board.waitForResponse('**/boards/self-status');
  await board.clock.fastForward(20 * 1000);
  await asked;
  await board.waitForTimeout(1500); // it would connect now
  expect(tickets).toEqual([]);
  await expect(second.locator('#netStatusText')).toHaveText('Online');

  await second.close();
  await expect.poll(async () => { await board.clock.fastForward(20 * 1000); return board.locator('#netStatusText').textContent(); }).toBe('Online');
  expect(tickets).toHaveLength(1);
});

test('an answer that comes late does not change which board was signed in', async ({ browser, viewport }) => {
  const board = await newPage(browser, viewport);
  // BUG-038: only a previously registered board resumes awaiting-approval polling automatically
  await board.addInitScript(() => { if (!localStorage.getItem('eams_board_deviceId')) localStorage.setItem('eams_board_deviceId', 'TR-BOD-WAIT'); });
  const answers = await holdAnswers(board, '**/boards/self-status');
  await board.goto(`${server.baseUrl}/board.html`);
  await expect(board.locator('#awaitingApprovalOverlay')).toBeVisible(); // a resuming board asks every 4 s whether it is approved
  await board.clock.runFor(5 * 1000);
  await expect.poll(() => answers.length).toBeGreaterThan(0);

  await signInBoard(board);
  await Promise.all(answers.map((letThrough) => letThrough()));
  await board.waitForTimeout(500);
  expect(await board.evaluate(() => localStorage.getItem('eams_board_deviceId'))).toBe(seed.deviceId);
});

test('a board in the background answers when the server asks whether it is still there', async ({ browser, viewport }) => {
  const board = await newPage(browser, viewport);
  let socket;
  const sent = [];
  await board.routeWebSocket(/\/ws\/board\?/, (ws) => {
    socket = ws;
    const toServer = ws.connectToServer();
    ws.onMessage((message) => { sent.push(JSON.parse(message).type); toServer.send(message); });
  });
  await board.goto(`${server.baseUrl}/board.html`);
  await signInBoard(board);
  await expect.poll(() => sent).toEqual(['heartbeat']); // the first one, when it connects

  await board.clock.pauseAt(await board.evaluate(() => Date.now() + 1000)); // its timers do not run, but a message reaches it
  socket.send(JSON.stringify({ type: 'heartbeat_request' }));
  await expect.poll(() => sent).toEqual(['heartbeat', 'heartbeat']);
});

test('a Word file is refused before it is sent, and the teacher reads what to do', async ({ browser, viewport }) => {
  const teacher = await openPlan(browser, viewport);
  const sent = [];
  teacher.on('request', (r) => { if (r.url().endsWith('/api/board-materials/upload')) sent.push(r.url()); });
  await expect(teacher.locator('#tm-file-input')).toHaveAttribute('accept', /\.docx/); // the file window shows Word files
  await upload(teacher, { name: 'Notes.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('PK') });
  await expect(teacher.getByText('Boards cannot show Word files. Save it as PDF and upload that.')).toBeVisible();
  expect(sent).toEqual([]);
});

test('the sign-in window leaves the cursor in the field where somebody types', async ({ browser, viewport }) => {
  const board = await newPage(browser, viewport);
  await board.goto(`${server.baseUrl}/board.html`);
  await expect(board.locator('#setupModal')).toBeVisible();
  await board.evaluate(() => { window.openSetupModal(); document.getElementById('setupDeviceId').focus(); });
  await board.clock.runFor(200);
  await expect(board.locator('#setupDeviceId')).toBeFocused();

  await board.evaluate((id) => {
    window.closeSetupModal();
    document.activeElement.blur();
    localStorage.setItem('eams_board_deviceId', id);
    window.openSetupModal();
  }, seed.deviceId);
  await board.clock.runFor(200);
  await expect(board.locator('#setupPin0')).toBeFocused();
});

test('a board that stays on overnight stores the files of the new day', async ({ browser, viewport }) => {
  const board = await openBoard(browser, viewport);
  const teacher = await openPlan(browser, viewport);
  await teacher.getByRole('button', { name: 'Next day' }).click();
  await expect(teacher.locator('#tm-plan-title')).toHaveText('Discrete Mathematics');
  await teacher.getByLabel('Auto display').check();
  await upload(teacher, PICTURE);
  await expect(row(teacher, 'trees')).toContainText('Opens at Wed, 9:00 AM');
  await board.clock.fastForward(20 * 1000);
  expect(await storedOn(board), 'nothing for another day').toBe(0);

  await moveTo('00:01&date=2026-12-23', 13 * 60 + 21, board);
  await board.clock.fastForward(20 * 1000); // boards ask one after the other
  await expect(board.locator('#dayList')).toContainText('Discrete Mathematics');
  await expectOneStored(board);
});
