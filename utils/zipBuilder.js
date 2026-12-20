'use strict';

const zlib = require('zlib');

// Precomputed CRC-32 lookup table (IEEE 802.3 polynomial)
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function toDosTimeDate(date) {
  const d = date instanceof Date ? date : new Date();
  const dosTime =
    ((d.getHours() & 0x1F) << 11) |
    ((d.getMinutes() & 0x3F) << 5) |
    ((Math.floor(d.getSeconds() / 2)) & 0x1F);
  const year = Math.max(1980, d.getFullYear()) - 1980;
  const dosDate =
    ((year & 0x7F) << 9) |
    (((d.getMonth() + 1) & 0x0F) << 5) |
    (d.getDate() & 0x1F);
  return { dosTime, dosDate };
}

/**
 * Builds a standard PKZIP archive buffer from an array of { name, data, date? } entries.
 * Zero external dependencies — uses Node's built-in zlib.deflateRawSync.
 * @param {Array<{ name: string, data: Buffer|string, date?: Date }>} entries
 * @returns {Buffer}
 */
function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const rawEntry of (entries || [])) {
    const cleanName = String(rawEntry.name || 'file.bin')
      .replace(/[\0\r\n]/g, '')
      .replace(/\\/g, '/')
      .replace(/^[A-Za-z]:/, '')
      .split('/')
      .filter(seg => seg && seg !== '.' && seg !== '..')
      .join('/') || 'file.bin';
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const dataBuf = Buffer.isBuffer(rawEntry.data)
      ? rawEntry.data
      : Buffer.from(String(rawEntry.data ?? ''), 'utf8');

    const crc = crc32(dataBuf);
    const deflated = zlib.deflateRawSync(dataBuf, { level: 6 });
    const useDeflate = deflated.length < dataBuf.length;
    const compBuf = useDeflate ? deflated : dataBuf;
    const method = useDeflate ? 8 : 0;
    const { dosTime, dosDate } = toDosTimeDate(rawEntry.date);

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034B50, 0);   // signature
    lfh.writeUInt16LE(20, 4);           // version needed (2.0)
    lfh.writeUInt16LE(0x0800, 6);       // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);       // compression method
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);           // extra field length

    localParts.push(lfh, nameBuf, compBuf);

    // Central Directory File Header (46 bytes + filename)
    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014B50, 0);  // signature
    cdfh.writeUInt16LE(20, 4);          // version made by
    cdfh.writeUInt16LE(20, 6);          // version needed
    cdfh.writeUInt16LE(0x0800, 8);      // UTF-8 flag
    cdfh.writeUInt16LE(method, 10);
    cdfh.writeUInt16LE(dosTime, 12);
    cdfh.writeUInt16LE(dosDate, 14);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(compBuf.length, 20);
    cdfh.writeUInt32LE(dataBuf.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);          // extra length
    cdfh.writeUInt16LE(0, 32);          // comment length
    cdfh.writeUInt16LE(0, 34);          // disk start
    cdfh.writeUInt16LE(0, 36);          // internal attrs
    cdfh.writeUInt32LE(0, 38);          // external attrs
    cdfh.writeUInt32LE(offset, 42);     // relative offset of LFH

    centralParts.push(cdfh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0);              // EOCD signature
  eocd.writeUInt16LE(0, 4);                       // disk number
  eocd.writeUInt16LE(0, 6);                       // central dir start disk
  eocd.writeUInt16LE((entries || []).length, 8);  // entries on this disk
  eocd.writeUInt16LE((entries || []).length, 10); // total entries
  eocd.writeUInt32LE(centralDir.length, 12);      // central dir size
  eocd.writeUInt32LE(offset, 16);                 // central dir offset
  eocd.writeUInt16LE(0, 20);                      // comment length

  return Buffer.concat([...localParts, centralDir, eocd]);
}

module.exports = { buildZipBuffer, crc32 };
