import { stripVTControlCharacters } from 'node:util';
import type { EncodeLogs } from '../../../../api.js';

// Console output is untrusted. Never forward command lines containing credentials.
export function publicText(value: string): string {
    const text = stripVTControlCharacters(value);
    if (
        /(?:authorization|credentials?|password|passwd|secret|token|cookie|api[-_]?key|private[-_]?key|bearer|--?pass\b|--?headers?\b)/i.test(
            text,
        )
    )
        return '[非公開の設定を含む行]';
    return text
        .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s"']+/gi, '[URL]')
        .replace(/(?:[a-z]:[\\/]|\\\\|(?:^|[\s"'=(])\/(?=\S))[^\r\n"'<>]*/gi, ' [パス]')
        .trim()
        .slice(0, 8192);
}

type Line = EncodeLogs['lines'][number] & { version: number; bytes: number; progress: boolean };
export class EncodeConsole {
    private lines: Line[] = [];
    private bytes = 0;
    // A client may still have a cursor from before a server restart or a retry.
    private version = Date.now() * 1000;
    private resetAt = this.version;
    private clearedAt = this.version;

    public get firstLineId(): number | undefined {
        return this.lines[0]?.id;
    }
    private truncated = false;

    public get cursor(): number {
        return this.version;
    }

    public requestHistory(): void {
        this.version++;
    }

    // The TCP stream keeps running while the initial snapshot is in flight.
    public backfill(snapshot: string[], requestedAt: number): void {
        if (!snapshot.length) return;
        const pending = this.lines.filter(line => line.version > requestedAt);
        this.clear();
        for (const text of snapshot) this.write(text);
        let overlap = Math.min(pending.length, this.lines.length);
        while (overlap > 0) {
            const offset = this.lines.length - overlap;
            if (pending.slice(0, overlap).every((line, i) => line.text === this.lines[offset + i].text)) break;
            overlap--;
        }
        for (const line of pending.slice(overlap)) this.write(line.text, false, line.progress);
    }

    public clear(): void {
        this.lines = [];
        this.bytes = 0;
        this.truncated = false;
        this.resetAt = ++this.version;
        this.clearedAt = this.version;
    }

    public write(raw: string, replace = false, progress = false): void {
        const text = publicText(raw);
        if (!text) return;
        const level = /error|failed|fatal|失敗|エラー/i.test(text)
            ? 'error'
            : /warn|警告/i.test(text)
              ? 'warning'
              : 'info';
        progress = level === 'info' && (progress || /^(?:frame\s*=|\[?\s*\d+(?:\.\d+)?\s*%)/i.test(text));
        const last = this.lines[this.lines.length - 1];
        const overwrite = last && last.level === 'info' && (replace || (progress && last.progress));
        if (overwrite) {
            if (last.text === text) return;
            this.bytes -= last.bytes;
            this.lines.pop();
        }
        const bytes = Buffer.byteLength(text);
        this.bytes += bytes;
        const version = ++this.version;
        this.lines.push({ id: overwrite ? last.id : version, text, level, bytes, version, progress });
        while (this.lines.length > 1000 || this.bytes > 1024 * 1024) {
            this.bytes -= this.lines.shift()!.bytes;
            this.truncated = true;
            this.resetAt = version;
        }
    }

    public read(since?: number, push = false): EncodeLogs {
        // Socket updates include the retained range, so evicting old lines needs no full snapshot.
        const reset = since === undefined || since < (push ? this.clearedAt : this.resetAt) || since > this.version;
        return {
            version: this.version,
            reset,
            truncated: this.truncated,
            lines: this.lines
                .filter(line => reset || line.version > since!)
                .map(({ id, text, level }) => ({ id, text, level })),
        };
    }
}
