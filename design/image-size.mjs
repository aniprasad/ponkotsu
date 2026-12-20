import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

/** Source canvas in image pixels, before the engine scales the pose. */
export function imageSize(file) {
  const ext = extname(file).toLowerCase();
  if (ext === '.svg') {
    const root = readFileSync(file, 'utf8').match(/<svg\b[^>]*>/);
    const attr = (a) => parseFloat((root?.[0].match(new RegExp(`\\s${a}="([^"]+)"`)) || [])[1]);
    const size = { width: attr('width'), height: attr('height') };
    if (size.width > 0 && size.height > 0) return size;
    throw new Error(`${file}: the <svg> needs width and height attributes`);
  }
  const bytes = readFileSync(file);
  if (ext === '.png') {
    if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR') {
      throw new Error(`${file}: missing PNG header`);
    }
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (ext === '.gif') return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  throw new Error(`${file}: this script reads SVG, PNG and GIF sizes only`);
}
