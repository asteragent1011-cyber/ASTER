// Deterministic tidy-up of dictated text: spoken fillers, stutters and the
// corrections people make out loud ("Thursday, no wait, Friday", "scratch
// that"). Deletion and one-for-one replacement only — it never invents words,
// so a rule that misfires can only drop a little, never add. Runs in the main
// process on every native speech line (voice mode, call mode, push-to-talk)
// when Settings → Dictation → Clean up is on. Written for ASTER; it shares no
// code with any other dictation app.

const FILLERS = new Set(["um", "umm", "uh", "uhh", "uhm", "erm", "er", "ah", "hmm", "mm", "mhm"]);

/** Words people legitimately say twice in a row ("had had", "that that"). */
const DOUBLES_OK = new Set([
  "had", "that", "is", "very", "really", "so", "no", "bye", "ha", "go", "yeah", "well", "now", "too",
  "many", "more", "again", "far", "long", "ok", "okay", "please", "knock", "tut", "hip", "there",
]);

/** "<a>, <cue>, <b>": the speaker replaced <a> with <b>. "I mean" counts
 * only between commas; anywhere else it is ordinary speech ("I mean it"). */
const CORRECTIONS = [
  /(?:[,.;]\s*|\s+)(?:no,? wait|wait,? no|no,? sorry|sorry,? no|or rather)[,.;]?\s+/i,
  /[,;]\s*i mean[,;]\s+/i,
];
/** "<sentence> scratch that": drop the sentence. */
const SCRATCH = /(?:^|(?<=[.!?,;]\s*)|\s+)(?:scratch that|delete that|strike that)\b[.!?,;]?\s*/gi;

const words = (text) => text.split(/\s+/).filter(Boolean);
const bare = (word) => word.toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");

function dropScratched(text) {
  let out = text;
  for (let guard = 0; guard < 20; guard += 1) {
    SCRATCH.lastIndex = 0;
    const match = SCRATCH.exec(out);
    if (!match) break;
    const before = out.slice(0, match.index);
    const after = out.slice(match.index + match[0].length);
    // Back to the previous sentence end; the whole preceding text when the
    // recognizer wrote no full stop.
    const end = Math.max(before.lastIndexOf(". "), before.lastIndexOf("! "), before.lastIndexOf("? "));
    out = (end === -1 ? "" : before.slice(0, end + 1) + " ") + after;
  }
  return out;
}

function nextCorrection(text) {
  let first = null;
  for (const pattern of CORRECTIONS) {
    const match = pattern.exec(text);
    if (match && (!first || match.index < first.index)) first = match;
  }
  return first;
}

function applyCorrections(text) {
  let out = text;
  for (let guard = 0; guard < 20; guard += 1) {
    const match = nextCorrection(out);
    if (!match) break;
    const left = words(out.slice(0, match.index));
    const right = out.slice(match.index + match[0].length);
    const head = bare(words(right)[0] ?? "");
    if (!left.length || !head) {
      out = [...left, right].join(" ");
      continue;
    }
    // Restart from the word the correction repeats ("at 3, no wait, at 4"),
    // else the correction replaces one word ("Thursday, no wait, Friday").
    let cut = left.length - 1;
    for (let i = left.length - 1; i >= Math.max(0, left.length - 6); i -= 1) {
      if (i < left.length - 1 && /[.!?]$/.test(left[i])) break;
      if (bare(left[i]) === head) {
        cut = i;
        break;
      }
    }
    out = [...left.slice(0, cut), right].join(" ");
  }
  return out;
}

function dropFillersAndStutters(text) {
  const out = [];
  for (const word of words(text)) {
    const key = bare(word);
    if (FILLERS.has(key)) {
      // Keep a sentence end the filler carried ("…done, um." → "…done.").
      const tail = word.match(/[.!?]+$/)?.[0];
      if (tail && out.length) out[out.length - 1] = out[out.length - 1].replace(/[,;]?$/, "") + tail;
      continue;
    }
    const previous = out.at(-1);
    if (previous && key && bare(previous) === key && !DOUBLES_OK.has(key) && !/[,.;!?]$/.test(previous)) {
      out[out.length - 1] = word;
      continue;
    }
    out.push(word);
  }
  return out.join(" ");
}

function tidy(text) {
  let out = text
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([,;:])(?:\s*[,;:])+/g, "$1")
    .replace(/([.!?])\s*[,;:]+/g, "$1")
    .replace(/^[\s,.;:]+/, "")
    .replace(/[,;:]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  out = out.replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_m, lead, letter) => lead + letter.toUpperCase());
  return out;
}

/** Clean one dictated line. Empty in, empty out. */
export function cleanDictation(text) {
  if (typeof text !== "string" || !text.trim()) return typeof text === "string" ? text.trim() : "";
  return tidy(dropFillersAndStutters(applyCorrections(dropScratched(text.replace(/\s+/g, " ").trim()))));
}
