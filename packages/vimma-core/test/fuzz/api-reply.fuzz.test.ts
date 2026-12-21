// Fuzzing the reply scrub (docs/specs/agent-apis.md, behaviour 8): any secret, spelt in any mix of
// the forms a reply or an address may echo it in, is replaced by the mark, and long input is
// scrubbed within a time limit.
import { describe, test } from "vitest";
import * as fc from "fast-check";
import { TOKEN_MARK, scrubToken } from "../../src/api/api-reply.ts";
import { FUZZ_TIMEOUT, fuzz, within } from "./harness.ts";

/** What the scrub gives for a text that still spells a secret after marking it. */
const WITHHELD = "(withheld: the reply contains the service's token)";

/** `n` as hex digits, at least `width` of them, in the case asked for. */
const hex = (n: number, width: number, upper: boolean) => {
  const h = n.toString(16).padStart(width, "0");
  return upper ? h.toUpperCase() : h;
};

/** A character's bytes percent-encoded, all once or all twice, each byte's hex in either case. */
const percent = (bytes: readonly number[]) =>
  fc
    .tuple(
      fc.boolean(),
      fc.array(fc.boolean(), { minLength: bytes.length, maxLength: bytes.length }),
    )
    .map(([twice, upper]) =>
      bytes.map((b, i) => `%${twice ? "25" : ""}${hex(b, 2, upper[i]!)}`).join(""),
    );

/** `\u` escapes of a string's UTF-16 units. */
const escaped = (c: string) =>
  fc
    .tuple(fc.boolean(), fc.boolean())
    .map(([bigU, upper]) =>
      [...Array(c.length).keys()]
        .map((i) => `\\${bigU ? "U" : "u"}${hex(c.charCodeAt(i), 4, upper)}`)
        .join(""),
    );

/** The spellings of an ASCII character. */
const asciiSpelling = (c: string) => {
  const code = c.charCodeAt(0);
  const forms = [fc.constant(c), percent([code]), escaped(c)];
  if (c === "/" || c === '"' || c === "\\") forms.push(fc.constant(`\\${c}`));
  return fc.oneof(...forms);
};

/** The spellings of a character past ASCII: UTF-8, Latin-1 up to U+00FF, and `\u` escapes. */
const wideSpelling = (c: string) => {
  const code = c.codePointAt(0)!;
  const forms = [fc.constant(c), percent([...new TextEncoder().encode(c)]), escaped(c)];
  if (code <= 0xff) forms.push(percent([code]));
  return fc.oneof(...forms);
};

/**
 * A character that NFKC leaves as it is, so that its literal spelling folds to itself, and not a
 * mark, which the fold would join to the hex digit an encoded neighbour ends with.
 */
const char = fc
  .oneof(
    fc.integer({ min: 0x20, max: 0x7e }),
    fc.integer({ min: 0x80, max: 0xff }),
    fc.integer({ min: 0x100, max: 0xd7ff }),
    fc.integer({ min: 0xe000, max: 0xfffd }),
    fc.integer({ min: 0x10000, max: 0x10ffff }),
  )
  .map((n) => String.fromCodePoint(n))
  .filter((c) => c.normalize("NFKC") === c && !/\p{M}/u.test(c));

/** A secret that NFKC leaves as it is, of 1 to 40 characters. */
const secret = fc
  .array(char, { minLength: 1, maxLength: 40 })
  .map((cs) => cs.join(""))
  .filter((s) => s.normalize("NFKC") === s && !s.includes(TOKEN_MARK));

/** A secret and a spelling of it, its characters past ASCII as themselves only or in any form. */
const spelt = (wide: boolean) =>
  fc
    .tuple(secret, fc.boolean())
    .chain(([text, cased]) =>
      fc
        .tuple(
          ...[...text].map((c) =>
            c < "\u0080" ? asciiSpelling(c) : wide ? wideSpelling(c) : fc.constant(c),
          ),
        )
        .map((parts) => ({ text, cased, spelling: parts.join("") })),
    );

/**
 * Whether the scrub of a secret's spelling between line ends, which no secret holds, marks it and
 * keeps none of it whole, or withholds the text, as it does for a secret the mark itself spells.
 */
const scrubbed = (out: string, spelling: string) =>
  out === WITHHELD ||
  (out.includes(TOKEN_MARK) && !out.replaceAll(TOKEN_MARK, "").includes(spelling));
const marks = ({ text, cased, spelling }: { text: string; cased: boolean; spelling: string }) => {
  const out = scrubToken(`\n${spelling}\n`, cased ? [{ text, cased: true }] : text);
  return scrubbed(out, spelling);
};

describe("the reply scrub, fuzzed", () => {
  test(
    "every spelling of an ASCII character, in any mix, is replaced",
    async () => {
      await fuzz("ascii-forms", fc.property(spelt(false), marks));
    },
    FUZZ_TIMEOUT,
  );

  test(
    "every spelling of any character, in any mix, is replaced",
    async () => {
      await fuzz("all-forms", fc.property(spelt(true), marks));
    },
    FUZZ_TIMEOUT,
  );

  test(
    "a long reply is scrubbed of a long secret within the time limit",
    async () => {
      await fuzz(
        "long-reply",
        fc.property(spelt(true), fc.string({ unit: "binary", maxLength: 200 }), (s, noise) => {
          const text = `${noise.repeat(Math.ceil(200_000 / (noise.length + 1)))}\n${s.spelling}`;
          const out = within(2_000, () =>
            scrubToken(text, s.cased ? [{ text: s.text, cased: true }] : s.text),
          );
          return scrubbed(out, s.spelling);
        }),
        { weight: 0.1 },
      );
    },
    FUZZ_TIMEOUT,
  );
});
