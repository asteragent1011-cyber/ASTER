import { describe, expect, it } from "vitest";
import { cleanDictation } from "./dictation-cleanup.mjs";

describe("cleanDictation", () => {
  it.each([
    // what Parakeet actually wrote for a test clip
    ["Um so the meeting is on Thursday, no wait, Friday at 3, scratch that, let's meet on Monday", "Let's meet on Monday"],
    ["The meeting is on Thursday, no wait, Friday at 3.", "The meeting is on Friday at 3."],
    ["Let's meet at 3, no wait, at 4 tomorrow", "Let's meet at 4 tomorrow"],
    // Parakeet's live output for a spoken "Thursday, no wait, Friday"
    ["We should ship the release on Thursday. No, wait, Friday, um, and then tell the team", "We should ship the release on Friday, and then tell the team"],
    ["Send it to Bob, I mean, Alice.", "Send it to Alice."],
    ["Buy the red one, no wait, the blue one.", "Buy the blue one."],
    ["We use Redis. Scratch that. We use Postgres.", "We use Postgres."],
    ["Ship it today. Then um, uh, tell the team.", "Ship it today. Then tell the team."],
    ["I I think the the build is green", "I think the build is green"],
    ["so, um, what's next?", "So, what's next?"],
  ])("%s", (input, expected) => {
    expect(cleanDictation(input)).toBe(expected);
  });

  it("keeps speech that only looks like a correction or a stutter", () => {
    expect(cleanDictation("I mean it, this is important.")).toBe("I mean it, this is important.");
    expect(cleanDictation("He had had enough, that that is true.")).toBe("He had had enough, that that is true.");
    expect(cleanDictation("Bye bye for now")).toBe("Bye bye for now");
    expect(cleanDictation("Please review the umbrella policy.")).toBe("Please review the umbrella policy.");
    expect(cleanDictation("")).toBe("");
  });
});
