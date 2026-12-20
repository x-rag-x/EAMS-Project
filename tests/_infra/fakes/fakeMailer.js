'use strict';

/**
 * tests/_infra/fakes/fakeMailer.js
 * Deterministic in-memory SMTP/Nodemailer transport fake.
 */

function createFakeMailer({ failNext = false } = {}) {
  const sent = [];
  let shouldFail = failNext;

  return {
    sent,
    setFail(flag) { shouldFail = Boolean(flag); },
    clear() { sent.length = 0; },
    async sendMail(mailOptions) {
      if (shouldFail) {
        throw new Error('FAKE_SMTP_UNAVAILABLE: simulated mail transport outage');
      }
      const record = {
        messageId: `<fake-${Date.now()}-${sent.length + 1}@muster.test>`,
        to: mailOptions.to,
        subject: mailOptions.subject,
        text: mailOptions.text || '',
        html: mailOptions.html || '',
        at: new Date().toISOString(),
      };
      sent.push(record);
      return { messageId: record.messageId, accepted: [mailOptions.to], rejected: [] };
    },
    async verify() {
      if (shouldFail) throw new Error('FAKE_SMTP_UNAVAILABLE');
      return true;
    },
  };
}

module.exports = { createFakeMailer };
