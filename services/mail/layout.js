'use strict';

/**
 * The one look for every email. Two brands: `muster` (attendance, accounts, leave, notices) and `weft`
 * (timetable). Tables and inline styles only, because mail apps drop style sheets.
 *
 * compose({ brand, title, preview, greeting, lead, code, rows, items, note, button, footer })
 *   -> { subject, text, html }
 */
const BRANDS = {
  muster: { name: 'Muster', tag: 'Attendance and academic office', ink: '#1b5e20', dark: '#14431a', soft: '#e8f5e9', line: '#c8e0c9', page: '#f1f6f1', text: '#1a2e1a', muted: '#4f6a50', on: '#ffffff' },
  weft: { name: 'Weft', tag: 'Muster timetable', ink: '#2a2752', dark: '#1d1b3a', soft: '#fff0eb', line: '#e3dff0', page: '#f6f4fb', text: '#1d1b3a', muted: '#5d5a7a', on: '#ffffff', accent: '#ff6b4a' }
};
const TONES = { good: ['#e8f5e9', '#1b5e20'], warn: ['#fff7e6', '#8a4b00'], bad: ['#fdecec', '#a61b1b'] };

const esc = v => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const oneLine = v => String(v === undefined || v === null ? '' : v).replace(/[\r\n\0]+/g, ' ').trim();
const safeUrl = u => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');

function button(b, c) {
  const url = safeUrl(b && b.url);
  if (!url) return '';
  return `<tr><td style="padding:8px 32px 24px"><a href="${esc(url)}" style="display:inline-block;background:${c.accent || c.ink};color:${c.accent ? c.dark : c.on};text-decoration:none;font-weight:700;font-size:15px;padding:13px 26px;border-radius:10px">${esc(b.label)}</a></td></tr>`;
}

function rowsTable(rows, c) {
  const list = (rows || []).filter(r => r && r[1] !== undefined && r[1] !== null && r[1] !== '');
  if (!list.length) return '';
  const cells = list.map(([k, v], i) => `<tr><td style="padding:11px 16px;font-size:13px;color:${c.muted};width:38%;vertical-align:top;${i ? `border-top:1px solid ${c.line};` : ''}">${esc(k)}</td><td style="padding:11px 16px;font-size:14px;font-weight:600;color:${c.text};${i ? `border-top:1px solid ${c.line};` : ''}">${esc(v)}</td></tr>`).join('');
  return `<tr><td style="padding:0 32px 22px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${c.line};border-radius:12px;border-collapse:separate">${cells}</table></td></tr>`;
}

function itemsList(items, c) {
  if (!items || !items.length) return '';
  return `<tr><td style="padding:0 32px 14px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items.map(it =>
    `<tr><td style="padding:12px 0;border-top:1px solid ${c.line}"><div style="font-size:15px;font-weight:600;color:${c.text}">${esc(it.title)}</div>${it.body ? `<div style="font-size:13px;line-height:1.55;color:${c.muted};padding-top:3px">${esc(it.body)}</div>` : ''}</td></tr>`).join('')}</table></td></tr>`;
}

function compose({ brand = 'muster', subject, title, preview, greeting, lead, code, rows, items, note, button: btn, footer, institution } = {}) {
  const c = BRANDS[brand] || BRANDS.muster;
  const inst = oneLine(institution);
  const paragraphs = (Array.isArray(lead) ? lead : [lead]).filter(Boolean);
  const [noteBg, noteInk] = TONES[(note && note.tone) || 'warn'] || TONES.warn;
  const footText = footer || `You received this because you have ${brand === 'weft' ? 'a timetable role in' : 'an account in'} Muster${inst ? ` at ${inst}` : ''}. Please do not reply to this email.`;
  const mark = brand === 'weft'
    ? `<td style="width:38px;height:38px;border-radius:10px;background:${c.accent};color:${c.dark};font-weight:800;font-size:18px;text-align:center">W</td>`
    : `<td style="width:38px;height:38px;border-radius:10px;background:#ffffff;color:${c.ink};font-weight:800;font-size:18px;text-align:center">M</td>`;

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:${c.page};font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${c.text}">
<div style="display:none;max-height:0;overflow:hidden">${esc(preview || paragraphs[0] || title)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${c.page}"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border:1px solid ${c.line};border-radius:18px;overflow:hidden">
<tr><td style="background:${c.ink};padding:18px 32px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>${mark}<td style="padding-left:12px"><div style="color:${c.on};font-size:17px;font-weight:700">${c.name}</div><div style="color:${c.on};opacity:.82;font-size:12px">${esc(inst || c.tag)}</div></td></tr></table></td></tr>
<tr><td style="padding:28px 32px 10px"><h1 style="margin:0;font-size:22px;line-height:1.3;font-weight:700;color:${c.text}">${esc(title)}</h1></td></tr>
<tr><td style="padding:0 32px 18px;font-size:15px;line-height:1.65;color:${c.text}">${greeting ? `<p style="margin:0 0 10px">Hello ${esc(greeting)},</p>` : ''}${paragraphs.map(p => `<p style="margin:0 0 10px">${esc(p)}</p>`).join('')}</td></tr>
${code ? `<tr><td style="padding:0 32px 22px"><div style="background:${c.soft};border:1px solid ${c.line};border-radius:14px;padding:20px;text-align:center;font-family:Consolas,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:9px;color:${c.dark}">${esc(code)}</div></td></tr>` : ''}
${rowsTable(rows, c)}${itemsList(items, c)}${button(btn, c)}
${note && note.text ? `<tr><td style="padding:0 32px 26px"><div style="background:${noteBg};color:${noteInk};border-radius:12px;padding:13px 16px;font-size:13px;line-height:1.55">${esc(note.text)}</div></td></tr>` : ''}
<tr><td style="padding:16px 32px 22px;border-top:1px solid ${c.line};font-size:12px;line-height:1.6;color:${c.muted}">${esc(footText)}</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    title, '', greeting ? `Hello ${greeting},` : '', ...paragraphs, code ? `\n${code}\n` : '',
    ...(rows || []).filter(r => r && r[1]).map(([k, v]) => `${k}: ${v}`),
    ...(items || []).map(it => `- ${it.title}${it.body ? `: ${it.body}` : ''}`),
    safeUrl(btn && btn.url) ? `\n${btn.label}: ${btn.url}` : '', note && note.text ? `\n${note.text}` : '', `\n${footText}`
  ].filter((l, i) => l !== '' || i === 1).join('\n');

  // One tag per line: mail servers may cut a line longer than 998 characters.
  return { subject: oneLine(subject || title), text, html: html.replace(/></g, '>\n<') };
}

module.exports = { compose, BRANDS, esc };
