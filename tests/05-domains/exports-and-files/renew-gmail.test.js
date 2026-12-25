'use strict';

// scripts/renew-gmail.js against a pretend Google and a pretend .env.
require('../../_infra/bootstrap');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { renew } = require('../../../scripts/renew-gmail');

const TEXT = 'PORT=3000\r\nGMAIL_CLIENT_ID=app\r\nGMAIL_CLIENT_SECRET=app-secret\r\nGMAIL_REFRESH_TOKEN=old-token\r\nGMAIL_SENDER_EMAIL=Sender@college.test\r\nJWT_SECRET=a$b\r\n';

describe('Renew the Gmail sign-in', () => {
  let google, dir, envFile, reply, mails, said, asked;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renew-gmail-'));
    envFile = path.join(dir, 'env.txt');
    google = http.createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        if (req.url === '/token') asked = new URLSearchParams(body); else mails.push(Buffer.from(JSON.parse(body).raw, 'base64url').toString());
        res.setHeader('Connection', 'close');
        res.end(JSON.stringify(req.url === '/token' ? reply : { id: 'm1' }));
      });
    });
    await new Promise(resolve => google.listen(0, '127.0.0.1', resolve));
  });
  after(() => { google.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => {
    fs.writeFileSync(envFile, TEXT);
    mails = []; said = []; asked = null;
    reply = { access_token: 'at', refresh_token: 'new-$&-token', scope: 'openid https://www.googleapis.com/auth/gmail.send', id_token: `h.${Buffer.from('{"email":"sender@college.test"}').toString('base64url')}.s` };
  });

  /** Runs it; `person` plays the browser and gets Google's page address and the way back. */
  const run = (person) => {
    const base = `http://127.0.0.1:${google.address().port}`;
    const open = async (start) => {
      const to = new URL((await fetch(start, { redirect: 'manual' })).headers.get('location'));
      await person(to, query => fetch(`${to.searchParams.get('redirect_uri')}/?${new URLSearchParams(query)}`));
    };
    return renew({ envFile, port: 0, open, say: s => said.push(s), waitMs: 5000, google: { signIn: `${base}/auth`, token: `${base}/token`, send: `${base}/send` } });
  };
  const yes = (to, back) => back({ code: 'c1', state: to.searchParams.get('state') });
  const unchanged = () => { assert.equal(fs.readFileSync(envFile, 'utf8'), TEXT); assert.equal(mails.length, 0); };

  it('changes only the token line, mails the sender itself, and shows no secret', async () => {
    await run(async (to, back) => {
      assert.match(to.searchParams.get('scope'), /gmail\.send$/);
      assert.equal((await back({ code: 'evil', state: 'wrong' })).status, 400); // another page cannot slip in its own answer
      await yes(to, back);
    });
    assert.equal(fs.readFileSync(envFile, 'utf8'), TEXT.replace('old-token', () => 'new-$&-token'));
    assert.equal(asked.get('code'), 'c1');
    assert.equal(mails.length, 1);
    assert.match(mails[0], /To: Sender@college\.test\r\n/);
    assert.doesNotMatch(said.join('\n'), /new-|old-token|app-secret|WARNING/);
  });

  it('warns when Google will end the sign-in after 7 days', async () => {
    reply.refresh_token_expires_in = 604799;
    await run(yes);
    assert.match(said.join('\n'), /after 7 days/);
  });

  it('changes nothing for another account, a missing permission, or a no', async () => {
    reply.id_token = `h.${Buffer.from('{"email":"other@college.test"}').toString('base64url')}.s`;
    await assert.rejects(run(yes), /not the account/);
    unchanged();
    reply.scope = 'openid';
    await assert.rejects(run(yes), /Permission to send/);
    unchanged();
    await assert.rejects(run((to, back) => back({ error: 'access_denied', state: to.searchParams.get('state') })), /did not give permission/);
    unchanged();
  });
});
