// Word and Excel files are zip archives of small XML files. Node can pack and unpack those by itself, so no package is needed.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

// { 'word/document.xml': text or Buffer, ... } -> the bytes of the archive
export function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), packed = deflateRawSync(data), path = Buffer.from(name), head = Buffer.alloc(30), entry = Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50, 0);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    for (const [b, o] of [[head, 4], [entry, 6]]) { // both headers repeat these fields
      b.writeUInt16LE(20, o); b.writeUInt16LE(0x0800, o + 2); b.writeUInt16LE(8, o + 4); b.writeUInt16LE(0x21, o + 8); // names in UTF-8, deflated, 1 Jan 1980
      b.writeUInt32LE(crc32(data), o + 10); b.writeUInt32LE(packed.length, o + 14); b.writeUInt32LE(data.length, o + 18); b.writeUInt16LE(path.length, o + 22);
    }
    entry.writeUInt32LE(at, 42);
    parts.push(head, path, packed);
    index.push(entry, path);
    at += 30 + path.length + packed.length;
  }
  const list = Buffer.concat(index), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

// Returns name -> function that unpacks this one file, as text or, with null, as bytes. A small file that would unpack to more than `limit` bytes throws instead of filling the memory.
export function unzip(b, limit = 200e6) {
  const end = b.lastIndexOf('PK\x05\x06', undefined, 'latin1'), files = new Map();
  for (let i = 0, at = b.readUInt32LE(end + 16); i < b.readUInt16LE(end + 10); i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('Not a zip file');
    const packed = b.readUInt32LE(at + 20), length = b.readUInt16LE(at + 28), from = b.readUInt32LE(at + 42), method = b.readUInt16LE(at + 10);
    files.set(b.toString('utf8', at + 46, at + 46 + length), (as = 'utf8') => {
      const start = from + 30 + b.readUInt16LE(from + 26) + b.readUInt16LE(from + 28), data = b.subarray(start, start + packed);
      const out = method ? inflateRawSync(data, { maxOutputLength: limit }) : data;
      return as ? out.toString(as) : out;
    });
    at += 46 + length + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return files;
}
