import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeWhole } from '../toolbox/disk.js';

/**
 * API keys never go into the event log (the log is meant to be shareable/inspectable).
 * They live in `secrets.json`, encrypted with AES-256-GCM. The key comes from
 * `T_CAP_SECRET_KEY` or is generated once into `.secret-key` (chmod 600) next to it.
 */
export class SecretStore {
  private key: Buffer;
  private values: Record<string, string> = {};
  /** There are keys here, but T_CAP_SECRET_KEY (or `.secret-key`) isn't the one they were locked with. */
  unreadable = false;

  /** `make`: with no key there yet, make one. Not when only looking. */
  constructor(
    private readonly dir: string | null,
    make = true,
  ) {
    if (process.env.T_CAP_SECRET_KEY) {
      this.key = crypto.createHash('sha256').update(process.env.T_CAP_SECRET_KEY).digest();
    } else if (dir) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const keyFile = path.join(dir, '.secret-key');
      if (make && !fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
      this.key = fs.existsSync(keyFile) ? Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex') : crypto.randomBytes(32);
    } else {
      this.key = crypto.randomBytes(32);
    }
    if (dir && fs.existsSync(this.file)) {
      try {
        const enc = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, string>;
        for (const [k, v] of Object.entries(enc)) this.values[k] = this.decrypt(v);
      } catch (err) {
        this.unreadable = true;
        console.warn('[secrets] could not read secrets.json (wrong T_CAP_SECRET_KEY?)', (err as Error).message);
      }
    }
  }

  private get file() {
    return path.join(this.dir!, 'secrets.json');
  }

  private encrypt(plain: string) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
  }

  private decrypt(blob: string) {
    const [iv, tag, data] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  }

  private persist() {
    if (!this.dir) return;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.values)) out[k] = this.encrypt(v);
    if (this.unreadable) {
      // With the right T_CAP_SECRET_KEY these open again. Writing over them would lose them for good.
      const aside = `${this.file}.unreadable-${Date.now()}`;
      fs.renameSync(this.file, aside);
      this.unreadable = false;
      console.warn(`[secrets] the keys that could not be read are kept in ${aside}`);
    }
    // Whole or not at all: a full disk in the middle of this must not cost anyone their keys.
    writeWhole(this.file, JSON.stringify(out, null, 2), { mode: 0o600 });
  }

  get(name: string): string | undefined {
    return this.values[name];
  }
  has(name: string) {
    return !!this.values[name];
  }
  set(name: string, value: string) {
    this.values[name] = value;
    this.persist();
  }
  delete(name: string) {
    delete this.values[name];
    this.persist();
  }
}
