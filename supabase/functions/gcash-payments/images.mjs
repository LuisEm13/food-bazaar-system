export const maxImageBytes = 5 * 1024 * 1024;
const invalidImage = 'Choose a valid JPG, PNG, or WebP image up to 5 MB.';

export async function readImage(request) {
  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (declaredLength > maxImageBytes || !request.body) throw new Error(invalidImage);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxImageBytes) {
      await reader.cancel();
      throw new Error(invalidImage);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
  const type = imageType(bytes);
  if (!type || request.headers.get('content-type') !== type.mime) throw new Error(invalidImage);
  return { bytes,...type };
}

function dimension(width,height) {
  return width > 0 && height > 0 && width <= 12000 && height <= 12000 && width*height <= 50_000_000;
}

export function imageType(bytes) {
  if (bytes.length < 20) return null;
  const data = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const tag = (offset) => String.fromCharCode(...bytes.subarray(offset,offset+4));
  if (data.getUint32(0) === 0x89504E47 && data.getUint32(4) === 0x0D0A1A0A) {
    if (bytes.length < 45 || data.getUint32(8) !== 13 || tag(12) !== 'IHDR'
      || !dimension(data.getUint32(16),data.getUint32(20))) return null;
    let pixels = false;
    for (let offset=33; offset+12<=bytes.length;) {
      const length = data.getUint32(offset);
      const next = offset+length+12;
      if (next > bytes.length) return null;
      if (tag(offset+4) === 'IDAT' && length) pixels = true;
      if (tag(offset+4) === 'IEND') return pixels && !length && next === bytes.length ? { mime:'image/png',ext:'png' } : null;
      offset = next;
    }
  } else if (data.getUint16(0) === 0xFFD8 && data.getUint16(bytes.length-2) === 0xFFD9) {
    let foundFrame = false;
    for (let offset=2; offset+4<=bytes.length;) {
      if (bytes[offset++] !== 255) return null;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (offset+2 > bytes.length) return null;
      const length = data.getUint16(offset);
      if (length<2 || offset+length>bytes.length) return null;
      if ([0xC0,0xC1,0xC2].includes(marker)) {
        if (length<8 || !dimension(data.getUint16(offset+5),data.getUint16(offset+3))) return null;
        foundFrame = true;
      }
      if (marker===0xDA) return foundFrame && offset+length<bytes.length-2 ? { mime:'image/jpeg',ext:'jpg' } : null;
      offset+=length;
    }
  } else if (tag(0)==='RIFF' && tag(8)==='WEBP' && data.getUint32(4,true)+8===bytes.length) {
    for (let offset=12; offset+8<=bytes.length;) {
      const length = data.getUint32(offset+4,true);
      const next = offset+8+length+(length%2);
      if (next>bytes.length) return null;
      // Only accept still WebP files with a VP8 image payload.
      if (tag(offset)==='VP8 ' && length>=10 && bytes[offset+11]===0x9D && bytes[offset+12]===0x01 && bytes[offset+13]===0x2A
        && dimension(data.getUint16(offset+14,true)&0x3FFF,data.getUint16(offset+16,true)&0x3FFF)) return { mime:'image/webp',ext:'webp' };
      if (tag(offset)==='VP8L' && length>=5 && bytes[offset+8]===0x2F) {
        const dimensions=data.getUint32(offset+9,true);
        if (dimension(1+(dimensions&0x3FFF),1+((dimensions>>>14)&0x3FFF))) return { mime:'image/webp',ext:'webp' };
      }
      offset=next;
    }
  }
  return null;
}
