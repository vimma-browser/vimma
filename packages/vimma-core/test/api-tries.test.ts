// The agent APIs' tries and widenings (docs/specs/agent-apis.md behaviours 31, 37, 45 and 55,
// decision 48), the names renames hold (behaviour 75) and the count of `:mcp revoke`s (decision
// 36): a try is seen by its owner, or by every connection for a try of `:api add`, until it
// ends; an ended try stays for `:api keep`; a widening holds only while its file reads as when
// it was answered; and each ended try is announced after it ended, so that the host announces it
// before the next one ends.
import { describe, expect, test } from "vitest";
import { ApiTries } from "../src/api/api-tries.ts";
import type { NewTry, Try, Widened } from "../src/api/api-tries.ts";

type Service = { name: string; v: number };
type Entry = { key: string };
type Description = { d: string };
type T = Try<Service, Entry, Description>;

/** A kept file reads as `asked` while its version is the same. */
const same = (now: Service | null, asked: Service) => !!now && now.v === asked.v;
const make = () => new ApiTries<Service, Entry, Description>(same);
const svc = (name: string, v = 1): Service => ({ name, v });
const fresh = (
  name: string,
  owner: string | number | null,
  extra: Partial<NewTry<Service, Entry, Description>> = {},
): NewTry<Service, Entry, Description> => ({
  service: svc(name),
  entry: { key: name },
  owner,
  by: owner === null ? ":api add" : `agent ${owner}`,
  proposed: owner !== null,
  ...extra,
});
/** The names `end` announced, in order, and checks that its count says as many. */
const endAll = (t: ApiTries<Service, Entry, Description>, which: (x: T) => boolean) => {
  const names: string[] = [];
  const n = t.end(which, (name) => names.push(name));
  expect(n).toBe(names.length);
  return names;
};
const widened = (name: string, owner: string | number, v = 1): Omit<Widened<Service>, "ended"> => ({
  base: svc(name, v),
  service: { name, v: 100 + v },
  owner,
  by: `agent ${owner}`,
});

describe("revokes", () => {
  test("the revision starts at 0 and each revoke adds one", () => {
    const t = make();
    expect(t.revision).toBe(0);
    t.revoke();
    expect(t.revision).toBe(1);
    t.revoke();
    expect(t.revision).toBe(2);
  });

  test("a revoke since the revision was taken is said, none before it", () => {
    const t = make();
    const r = t.revision;
    expect(t.revokedSince(r)).toBe(false);
    t.revoke();
    expect(t.revokedSince(r)).toBe(true);
    expect(t.revokedSince(t.revision)).toBe(false);
  });

  test("clear leaves the revision as it was", () => {
    const t = make();
    t.revoke();
    t.clear();
    expect(t.revision).toBe(1);
  });
});

describe("tries", () => {
  test("a started try runs without a token and is held under its name, any name", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1, { description: { d: "seen" } }));
    expect(a).toEqual({
      ...fresh("a", 1, { description: { d: "seen" } }),
      ended: false,
      token: null,
      dates: null,
    });
    const p = t.start("__proto__", fresh("__proto__", null));
    expect(t.get("a")).toBe(a);
    expect(t.get("__proto__")).toBe(p);
    expect(t.has("a")).toBe(true);
    expect(t.has("__proto__")).toBe(true);
    expect(t.has("b")).toBe(false);
    expect(t.get("b")).toBeUndefined();
  });

  test("a new try of a name replaces the one before it, ended or not", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    endAll(t, () => true);
    const b = t.start("a", fresh("a", 2));
    expect(t.get("a")).toBe(b);
    expect(t.get("a")).not.toBe(a);
    expect(t.names()).toEqual(["a"]);
  });

  test("names and entries list running and ended tries in the order they started", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    const b = t.start("b", fresh("b", null));
    endAll(t, (x) => x === a);
    expect(t.names()).toEqual(["a", "b"]);
    expect(t.entries()).toEqual([
      ["a", a],
      ["b", b],
    ]);
  });

  test("only the running tries' names are taken", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    t.start("b", fresh("b", null));
    t.start("c", fresh("c", 2));
    expect(t.running()).toEqual(["a", "b", "c"]);
    endAll(t, (x) => x === a);
    expect(t.running()).toEqual(["b", "c"]);
  });

  test("a running try is seen by its owner, and a try of :api add by every connection", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    const u = t.start("u", fresh("u", null));
    expect(t.live("a", 1)).toBe(a);
    expect(t.live("a", 2)).toBeNull();
    expect(t.live("a", null)).toBeNull();
    expect(t.live("u", 1)).toBe(u);
    expect(t.live("u", null)).toBe(u);
    expect(t.live("none", 1)).toBeNull();
  });

  test("an ended try is seen by nobody, its owner included", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    const u = t.start("u", fresh("u", null));
    endAll(t, () => true);
    expect(t.live("a", 1)).toBeNull();
    expect(t.live("u", null)).toBeNull();
    expect(t.get("a")).toBe(a);
    expect(t.get("u")).toBe(u);
  });

  test("a running try other than the one kept holds its name; an ended one does not", () => {
    const t = make();
    expect(t.holds("a")).toBe(false);
    const a = t.start("a", fresh("a", 1));
    expect(t.holds("a")).toBe(true);
    expect(t.holds("a", a)).toBe(false);
    const other = { ...a };
    expect(t.holds("a", other)).toBe(true);
    endAll(t, () => true);
    expect(t.holds("a")).toBe(false);
  });

  test("a try is unchanged while it is the name's, runs, is the owner's and holds current", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    const current = a.service;
    expect(t.unchanged("a", a, 1, current)).toBe(true);
    // another owner
    expect(t.unchanged("a", a, 2, current)).toBe(false);
    // another service than the question counted from
    expect(t.unchanged("a", a, 1, svc("a"))).toBe(false);
    expect(t.unchanged("a", a, 1, null)).toBe(false);
    // another name
    expect(t.unchanged("b", a, 1, current)).toBe(false);
    // widened in place meanwhile
    t.reshape(a, svc("a", 2));
    expect(t.unchanged("a", a, 1, current)).toBe(false);
    expect(t.unchanged("a", a, 1, a.service)).toBe(true);
    // replaced by a new try of that name
    const b = t.start("a", fresh("a", 1));
    expect(t.unchanged("a", a, 1, a.service)).toBe(false);
    expect(t.unchanged("a", b, 1, b.service)).toBe(true);
    // ended
    endAll(t, () => true);
    expect(t.unchanged("a", b, 1, b.service)).toBe(false);
  });

  test("reshape replaces a try's service and leaves the rest", () => {
    const t = make();
    const a = t.start("a", fresh("a", null));
    const s = svc("a", 7);
    t.reshape(a, s);
    expect(t.get("a")?.service).toBe(s);
    expect(t.live("a", null)).toBe(a);
  });

  test("a token is held with its expiry until the try ends, and dropped by name", () => {
    const t = make();
    const u = t.start("u", fresh("u", null));
    t.holdToken(u, "tok", "2027-01-01");
    expect(u.token).toBe("tok");
    expect(u.dates).toEqual({ expires: "2027-01-01" });
    t.holdToken(u, "tok2", null);
    expect(u.token).toBe("tok2");
    expect(u.dates).toEqual({ expires: null });
    expect(t.dropToken("u")).toBe(true);
    expect(u.token).toBeNull();
    expect(u.dates).toBeNull();
    expect(t.dropToken("u")).toBe(false);
    expect(t.dropToken("none")).toBe(false);
  });

  test("dropping a token where none is held leaves the try's dates alone", () => {
    const t = make();
    const u = t.start("u", fresh("u", null));
    u.dates = { expires: "2027-01-01" };
    expect(t.dropToken("u")).toBe(false);
    expect(u.dates).toEqual({ expires: "2027-01-01" });
  });

  test("forget drops the try only while it is still the name's", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    endAll(t, () => true);
    const b = t.start("a", fresh("a", 2));
    expect(t.forget("a", a)).toBe(false);
    expect(t.get("a")).toBe(b);
    expect(t.forget("a", b)).toBe(true);
    expect(t.has("a")).toBe(false);
    expect(t.forget("a", b)).toBe(false);
  });

  test("clear forgets every try and widening, as at a restart", () => {
    const t = make();
    t.start("a", fresh("a", 1));
    t.widen("k", widened("k", 1));
    t.beginRename("r");
    t.clear();
    expect(t.names()).toEqual([]);
    expect(t.widening("k")).toBeUndefined();
    expect(t.renaming("r")).toBe(true);
  });
});

describe("ending tries", () => {
  test("each picked running try ends with its token, and is announced after it ended", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    const u = t.start("u", fresh("u", null));
    const b = t.start("b", fresh("b", 1));
    t.holdToken(u, "tok", "2027-01-01");
    a.token = "x";
    a.dates = { expires: null };
    const seen: string[] = [];
    const n = t.end(
      (x) => x.owner === 1,
      (name) => {
        const x = t.get(name) as T;
        seen.push(`${name}:${x.ended}:${x.token}:${String(x.dates)}`);
        // the next one has not ended yet when this one is announced
        if (name === "a") seen.push(`b running: ${!b.ended}`);
      },
    );
    expect(n).toBe(2);
    expect(seen).toEqual(["a:true:null:null", "b running: true", "b:true:null:null"]);
    expect(u.ended).toBe(false);
    expect(u.token).toBe("tok");
  });

  test("an ended try is not ended again, and the predicate sees only running ones", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    t.start("b", fresh("b", 2));
    expect(endAll(t, (x) => x === a)).toEqual(["a"]);
    const asked: string[] = [];
    expect(
      endAll(t, (x) => {
        asked.push(x.by);
        return true;
      }),
    ).toEqual(["b"]);
    expect(asked).toEqual(["agent 2"]);
    expect(endAll(t, () => true)).toEqual([]);
  });

  test("a try nothing picks keeps running", () => {
    const t = make();
    const a = t.start("a", fresh("a", 1));
    expect(endAll(t, () => false)).toEqual([]);
    expect(a.ended).toBe(false);
  });

  test("a listener that forgets a later try while one is announced is followed", () => {
    const t = make();
    t.start("a", fresh("a", 1));
    const b = t.start("b", fresh("b", 1));
    const ended: string[] = [];
    const n = t.end(
      () => true,
      (name) => {
        ended.push(name);
        t.forget("b", b);
      },
    );
    expect(ended).toEqual(["a"]);
    expect(n).toBe(1);
  });

  test("a try started while one is announced is ended in the same pass", () => {
    const t = make();
    t.start("a", fresh("a", 1));
    const ended = endAll(t, () => true);
    expect(ended).toEqual(["a"]);
    const late: string[] = [];
    t.start("b", fresh("b", 1));
    t.end(
      () => true,
      (name) => {
        late.push(name);
        if (name === "b") t.start("c", fresh("c", 1));
      },
    );
    expect(late).toEqual(["b", "c"]);
  });

  test("an ended try holds no token typed after it ended", () => {
    const t = make();
    const u = t.start("u", fresh("u", null));
    endAll(t, () => true);
    t.holdToken(u, "tok", "2027-01-01");
    expect(u.token).toBeNull();
    expect(u.dates).toBeNull();
  });
});

describe("widenings", () => {
  test("a widening runs for its owner while the file reads as its base", () => {
    const t = make();
    t.widen("k", widened("k", 1, 1));
    const w = t.widening("k") as Widened<Service>;
    expect(w).toEqual({ ...widened("k", 1, 1), ended: false });
    expect(t.liveWidening("k", 1, svc("k", 1))).toBe(w);
    expect(t.liveWidening("k", 2, svc("k", 1))).toBeNull();
    expect(t.liveWidening("k", null, svc("k", 1))).toBeNull();
    expect(t.liveWidening("k", 1, svc("k", 2))).toBeNull();
    expect(t.liveWidening("k", 1, null)).toBeNull();
    expect(t.liveWidening("other", 1, svc("other", 1))).toBeNull();
  });

  test("an ended widening is in force for nobody, and :api still sees it", () => {
    const t = make();
    t.widen("k", widened("k", 1));
    const w = t.widening("k") as Widened<Service>;
    expect(t.endWidenings(() => true)).toBe(1);
    expect(w.ended).toBe(true);
    expect(t.liveWidening("k", 1, svc("k", 1))).toBeNull();
    expect(t.widenedFile("k", svc("k", 1))).toBe(w);
  });

  test("the widened file is seen only while it reads as the widening's base", () => {
    const t = make();
    t.widen("k", widened("k", 1, 3));
    const w = t.widening("k");
    expect(t.widenedFile("k", svc("k", 3))).toBe(w);
    expect(t.widenedFile("k", svc("k", 4))).toBeNull();
    expect(t.widenedFile("k", null)).toBeNull();
    expect(t.widenedFile("none", svc("none", 3))).toBeNull();
  });

  test("another agent's running widening of the file as it reads holds it", () => {
    const t = make();
    expect(t.widenedByOther("k", 2, svc("k"))).toBe(false);
    t.widen("k", widened("k", 1));
    expect(t.widenedByOther("k", 2, svc("k"))).toBe(true);
    expect(t.widenedByOther("k", null, svc("k"))).toBe(true);
    // the agent's own
    expect(t.widenedByOther("k", 1, svc("k"))).toBe(false);
    // made from another version of the file
    expect(t.widenedByOther("k", 2, svc("k", 2))).toBe(false);
    // ended
    t.endWidenings(() => true);
    expect(t.widenedByOther("k", 2, svc("k"))).toBe(false);
  });

  test("a new widening replaces the one before it", () => {
    const t = make();
    t.widen("k", widened("k", 1));
    const first = t.widening("k");
    t.widen("k", widened("k", 2));
    expect(t.widening("k")).not.toBe(first);
    expect(t.widening("k")?.owner).toBe(2);
  });

  test("forgetting a widening: whichever is held, or only the one given while it is held", () => {
    const t = make();
    t.widen("k", widened("k", 1));
    const first = t.widening("k") as Widened<Service>;
    t.widen("k", widened("k", 2));
    t.forgetWideningIf("k", first);
    expect(t.widening("k")?.owner).toBe(2);
    t.forgetWideningIf("j", t.widening("k") as Widened<Service>);
    expect(t.widening("k")?.owner).toBe(2);
    t.forgetWideningIf("k", t.widening("k") as Widened<Service>);
    expect(t.widening("k")).toBeUndefined();
    t.widen("k", widened("k", 3));
    t.forgetWidening("j");
    expect(t.widening("k")).toBeDefined();
    t.forgetWidening("k");
    expect(t.widening("k")).toBeUndefined();
  });

  test("a widening whose file reads otherwise after the folder is read is forgotten for good", () => {
    const t = make();
    t.widen("edited", widened("edited", 1, 1));
    t.widen("kept", widened("kept", 1, 1));
    t.widen("gone", widened("gone", 2, 1));
    const asked: string[] = [];
    t.forgetChanged((name) => {
      asked.push(name);
      if (name === "edited") return svc(name, 2);
      if (name === "kept") return svc(name, 1);
      return null;
    });
    expect(asked).toEqual(["edited", "kept", "gone"]);
    expect(t.widening("edited")).toBeUndefined();
    expect(t.widening("gone")).toBeUndefined();
    expect(t.widening("kept")).toBeDefined();
    // putting the file back does not bring it back
    expect(t.widenedFile("edited", svc("edited", 1))).toBeNull();
  });

  test("ending widenings counts the running ones picked and passes over ended ones", () => {
    const t = make();
    t.widen("a", widened("a", 1));
    t.widen("b", widened("b", 2));
    t.widen("c", widened("c", 1));
    expect(t.endWidenings((w) => w.owner === 1)).toBe(2);
    expect(t.widening("b")?.ended).toBe(false);
    const asked: string[] = [];
    expect(
      t.endWidenings((w) => {
        asked.push(w.by);
        return true;
      }),
    ).toBe(1);
    expect(asked).toEqual(["agent 2"]);
    expect(t.endWidenings(() => true)).toBe(0);
    expect(t.endWidenings(() => false)).toBe(0);
  });
});

describe("renames", () => {
  test("a rename holds its new name until it ends, any name", () => {
    const t = make();
    expect(t.renaming("to")).toBe(false);
    expect(t.renames()).toEqual([]);
    t.beginRename("to");
    t.beginRename("__proto__");
    expect(t.renaming("to")).toBe(true);
    expect(t.renaming("__proto__")).toBe(true);
    expect(t.renaming("other")).toBe(false);
    expect(t.renames()).toEqual(["to", "__proto__"]);
    t.endRename("to");
    expect(t.renaming("to")).toBe(false);
    expect(t.renames()).toEqual(["__proto__"]);
  });
});
