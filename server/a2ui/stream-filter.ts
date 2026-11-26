// Live assistant text arrives as content.delta frames before the finished
// item is folded (server/a2ui/fence.ts lifts ```a2ui blocks out of that).
// Without this filter the phones, which draw streaming text, would show the
// card's raw JSON for as long as it streams. Deltas split anywhere, so a line
// that could still become an opening fence is held back until it can't.

const OPEN = /^[ \t]*```a2ui[ \t]*\r?$/;
const CLOSE = /^[ \t]*```[ \t]*\r?$/;
/** A line start that may yet turn into the opening fence. */
const MAYBE_OPEN = /^[ \t]*(?:`(?:`(?:`(?:a(?:2(?:u(?:i[ \t]*)?)?)?)?)?)?)?$/;

export class A2uiStreamFilter {
  private inside = false;
  /** The current line, not yet emitted (outside) or not yet judged (inside). */
  private line = "";
  /** Part of the current line was already emitted, so it is ordinary text. */
  private lineCommitted = false;

  /** Feed one delta; returns the text safe to show now. */
  push(delta: string): string {
    let out = "";
    let rest = delta;
    while (rest) {
      const newline = rest.indexOf("\n");
      const chunk = newline === -1 ? rest : rest.slice(0, newline);
      rest = newline === -1 ? "" : rest.slice(newline + 1);
      const ended = newline !== -1;
      if (this.inside) {
        // Keep only enough of the line to recognise the closing fence.
        this.line = (this.line + chunk).slice(0, 64);
        if (ended) {
          if (CLOSE.test(this.line)) this.inside = false;
          this.line = "";
        }
        continue;
      }
      if (this.lineCommitted) {
        out += chunk + (ended ? "\n" : "");
        if (ended) this.lineCommitted = false;
        continue;
      }
      const line = this.line + chunk;
      if (ended) {
        this.line = "";
        if (OPEN.test(line)) {
          this.inside = true;
          continue;
        }
        out += `${line}\n`;
        continue;
      }
      if (MAYBE_OPEN.test(line)) {
        this.line = line;
      } else {
        out += line;
        this.line = "";
        this.lineCommitted = true;
      }
    }
    return out;
  }

  /** The item finished: release a held line that never became a fence. */
  flush(): string {
    const held = this.inside ? "" : this.line;
    this.inside = false;
    this.line = "";
    this.lineCommitted = false;
    return held;
  }
}
