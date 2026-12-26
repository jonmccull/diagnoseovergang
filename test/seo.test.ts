import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe as suite, expect, it } from "vitest";
import { describe } from "../src/lib/seo";

const sentence = (n: number, end = ".") => "a".repeat(n - 1) + end;

suite("describe() meta descriptions", () => {
  it("returns short text unchanged, with whitespace collapsed", () => {
    expect(describe("Kort   tekst.\n Ferdig.")).toBe("Kort tekst. Ferdig.");
  });

  it("cuts a long text at a sentence end", () => {
    const text = [sentence(60), sentence(60), sentence(60)].join(" ");
    const out = describe(text);
    expect(out).toBe([sentence(60), sentence(60)].join(" "));
    expect(out.length).toBeLessThanOrEqual(155);
  });

  it("never splits inside a code decimal such as F40.0 or 6D11.5", () => {
    const text =
      "Fobiske lidelser (F40.0) og mønsteret 6D11.5 omtales samlet her, slik at leseren ser sammenhengen mellom de to kodeverkene tydelig. " +
      "Neste setning er så lang at den ikke får plass i beskrivelsen uansett hvordan den kuttes av funksjonen.";
    const out = describe(text);
    expect(out).toContain("F40.0)");
    expect(out).toContain("6D11.5");
    expect(out.endsWith("tydelig.")).toBe(true);
  });

  it("falls back to a word cut ending in … when the whole sentences are too short", () => {
    const text = "Kort. " + "ord ".repeat(80).trim() + ".";
    const out = describe(text);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(155);
    expect(out).not.toMatch(/\s…$/);
  });

  it("gives every current entry a description of at most 160 characters", () => {
    const dir = join(__dirname, "..", "src", "content", "pd");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(30);
    for (const f of files) {
      const entry = JSON.parse(readFileSync(join(dir, f), "utf8"));
      const out = describe(entry.whatChanged_nb);
      expect(out.length, f).toBeGreaterThan(0);
      expect(out.length, f).toBeLessThanOrEqual(160);
    }
  });
});
