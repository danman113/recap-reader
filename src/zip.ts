// Tiny dependency-free ZIP reader (enough for EPUB). Uses the platform DecompressionStream.

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export class ZipArchive {
  readonly entries = new Map<string, ZipEntry>();
  private view: DataView;

  constructor(private buf: ArrayBuffer) {
    this.view = new DataView(buf);
    this.readCentralDirectory();
  }

  private readCentralDirectory() {
    const v = this.view;
    let eocd = -1;
    for (let i = v.byteLength - 22; i >= Math.max(0, v.byteLength - 65557); i--) {
      if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a zip file');
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt zip directory');
      const method = v.getUint16(p + 10, true);
      const compressedSize = v.getUint32(p + 20, true);
      const size = v.getUint32(p + 24, true);
      const nameLen = v.getUint16(p + 28, true);
      const extraLen = v.getUint16(p + 30, true);
      const commentLen = v.getUint16(p + 32, true);
      const offset = v.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(this.buf, p + 46, nameLen));
      this.entries.set(name, { name, method, compressedSize, size, offset });
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  has(name: string) { return this.entries.has(name); }

  async bytes(name: string): Promise<Uint8Array> {
    const e = this.entries.get(name) ?? this.findCaseInsensitive(name);
    if (!e) throw new Error(`Missing file in archive: ${name}`);
    const v = this.view;
    if (v.getUint32(e.offset, true) !== 0x04034b50) throw new Error('Corrupt local header');
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
    const raw = new Uint8Array(this.buf, start, e.compressedSize);
    if (e.method === 0) return raw.slice();
    if (e.method !== 8) throw new Error(`Unsupported zip compression ${e.method}`);
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async text(name: string): Promise<string> {
    return new TextDecoder().decode(await this.bytes(name));
  }

  private findCaseInsensitive(name: string) {
    const lower = name.toLowerCase();
    for (const [k, e] of this.entries) if (k.toLowerCase() === lower) return e;
    return undefined;
  }
}
