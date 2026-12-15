// The recorded APIs' stale marks and run counts (docs/specs/recorded-apis.md behaviours 29 and
// 30; docs/security/23-recorded-apis.md RA11 and RA13): which operations of a service no longer
// match the site, under the description they were marked for, and how many replies of another
// status class each operation had in a row.
import { describe, expect, test } from "vitest";
import { StaleMarks } from "../src/api/stale-marks.ts";

const D1 = "a".repeat(64);
const D2 = "b".repeat(64);

describe("marks", () => {
  test("nothing is stale at first", () => {
    const s = new StaleMarks();
    expect([...s.of("shop", D1)]).toEqual([]);
  });

  test("a mark is the service's, under the description it was made for", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    expect([...s.of("shop", D1)]).toEqual(["listItems"]);
    expect([...s.of("shop", D2)]).toEqual([]);
    expect([...s.of("other", D1)]).toEqual([]);
  });

  test("marks under the same description add up, each id once", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.mark("shop", D1, "getItem");
    s.mark("shop", D1, "listItems");
    expect([...s.of("shop", D1)].sort()).toEqual(["getItem", "listItems"]);
  });

  test("a mark under another description replaces the older description's marks", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.mark("shop", D2, "getItem");
    expect([...s.of("shop", D1)]).toEqual([]);
    expect([...s.of("shop", D2)]).toEqual(["getItem"]);
  });

  test("services are marked apart", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.mark("bank", D1, "getItem");
    expect([...s.of("shop", D1)]).toEqual(["listItems"]);
    expect([...s.of("bank", D1)]).toEqual(["getItem"]);
  });
});

describe("runs", () => {
  test("an operation's run starts at 0", () => {
    expect(new StaleMarks().run("shop", D1, "listItems")).toBe(0);
  });

  test("a run is kept by service, description and operation", () => {
    const s = new StaleMarks();
    s.setRun("shop", D1, "listItems", 2);
    expect(s.run("shop", D1, "listItems")).toBe(2);
    expect(s.run("shop", D2, "listItems")).toBe(0);
    expect(s.run("shop", D1, "getItem")).toBe(0);
    expect(s.run("bank", D1, "listItems")).toBe(0);
  });

  test("a run set to 0 starts again", () => {
    const s = new StaleMarks();
    s.setRun("shop", D1, "listItems", 2);
    s.setRun("shop", D1, "listItems", 0);
    expect(s.run("shop", D1, "listItems")).toBe(0);
    s.setRun("shop", D1, "listItems", 1);
    expect(s.run("shop", D1, "listItems")).toBe(1);
  });

  test("a mark ends the run of its operation and of no other", () => {
    const s = new StaleMarks();
    s.setRun("shop", D1, "listItems", 2);
    s.setRun("shop", D1, "getItem", 1);
    s.setRun("bank", D1, "listItems", 1);
    s.mark("shop", D1, "listItems");
    expect(s.run("shop", D1, "listItems")).toBe(0);
    expect(s.run("shop", D1, "getItem")).toBe(1);
    expect(s.run("bank", D1, "listItems")).toBe(1);
  });
});

describe("text", () => {
  test("no marks is an empty object", () => {
    expect(new StaleMarks().text()).toBe("{}");
  });

  test("services and ids are sorted, each with its description", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.mark("shop", D1, "getItem");
    s.mark("bank", D2, "pay");
    expect(s.text()).toBe(
      JSON.stringify({
        bank: { description: D2, ids: ["pay"] },
        shop: { description: D1, ids: ["getItem", "listItems"] },
      }),
    );
  });

  test("runs are in memory only", () => {
    const s = new StaleMarks();
    s.setRun("shop", D1, "listItems", 2);
    expect(s.text()).toBe("{}");
  });

  test("a service read with no ids is not written", () => {
    const s = new StaleMarks();
    s.read(
      JSON.stringify({
        shop: { description: D1, ids: [] },
        bank: { description: D2, ids: ["pay"] },
      }),
    );
    expect(s.text()).toBe(JSON.stringify({ bank: { description: D2, ids: ["pay"] } }));
  });
});

describe("read", () => {
  test("what text wrote reads back", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.mark("bank", D2, "pay");
    const t = new StaleMarks();
    t.read(s.text());
    expect([...t.of("shop", D1)]).toEqual(["listItems"]);
    expect([...t.of("bank", D2)]).toEqual(["pay"]);
    expect(t.text()).toBe(s.text());
  });

  test("an entry that is not a service's name, or has no description or ids, is skipped", () => {
    const s = new StaleMarks();
    s.read(
      JSON.stringify({
        "Not a name": { description: D1, ids: ["a"] },
        nodesc: { ids: ["a"] },
        numdesc: { description: 1, ids: ["a"] },
        noids: { description: D1 },
        strids: { description: D1, ids: "a" },
        nil: null,
        good: { description: D1, ids: ["a"] },
      }),
    );
    expect(s.text()).toBe(JSON.stringify({ good: { description: D1, ids: ["a"] } }));
    expect([...s.of("Not a name", D1)]).toEqual([]);
    expect([...s.of("noids", D1)]).toEqual([]);
    expect([...s.of("strids", D1)]).toEqual([]);
  });

  test("ids that are not strings are dropped", () => {
    const s = new StaleMarks();
    s.read(JSON.stringify({ shop: { description: D1, ids: ["a", 1, null, { id: "b" }, "c"] } }));
    expect([...s.of("shop", D1)]).toEqual(["a", "c"]);
  });

  test("unreadable text is no marks, and keeps what is in memory", () => {
    for (const text of ["", "{", "null", "1", '"shop"', "[]", "true"]) {
      const s = new StaleMarks();
      s.mark("shop", D1, "listItems");
      expect(() => s.read(text)).not.toThrow();
      expect(s.text()).toBe(JSON.stringify({ shop: { description: D1, ids: ["listItems"] } }));
    }
  });

  test("an array's entries are not services", () => {
    const s = new StaleMarks();
    s.read(JSON.stringify([{ description: D1, ids: ["a"] }]));
    expect(s.text()).toBe("{}");
  });

  test("a service read replaces its marks in memory and leaves the others", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.mark("bank", D1, "pay");
    s.read(JSON.stringify({ shop: { description: D2, ids: ["getItem"] } }));
    expect([...s.of("shop", D1)]).toEqual([]);
    expect([...s.of("shop", D2)]).toEqual(["getItem"]);
    expect([...s.of("bank", D1)]).toEqual(["pay"]);
  });
});

describe("renew (a new recording, RA13)", () => {
  test("what the new recording did not see keeps its mark under the new description", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "seen");
    s.mark("shop", D1, "unseen");
    s.renew("shop", D1, D2, ["unseen", "other"]);
    expect([...s.of("shop", D2)]).toEqual(["unseen"]);
    expect([...s.of("shop", D1)]).toEqual([]);
  });

  test("it returns the ids still stale, in the order they were marked", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "b");
    s.mark("shop", D1, "seen");
    s.mark("shop", D1, "a");
    expect(s.renew("shop", D1, D2, ["a", "b"])).toEqual(["b", "a"]);
    expect(s.renew("shop", D2, D1, [])).toEqual([]);
    expect(s.renew("bank", D1, D2, ["a"])).toEqual([]);
  });

  test("with every marked operation seen again, the service has no marks", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "seen");
    s.renew("shop", D1, D2, []);
    expect([...s.of("shop", D2)]).toEqual([]);
    expect(s.text()).toBe("{}");
  });

  test("marks made under a description older than the one replaced go", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "unseen");
    s.renew("shop", D2, "c".repeat(64), ["unseen"]);
    expect([...s.of("shop", "c".repeat(64))]).toEqual([]);
    expect([...s.of("shop", D1)]).toEqual([]);
    expect(s.text()).toBe("{}");
  });

  test("another service's marks stay", () => {
    const s = new StaleMarks();
    s.mark("bank", D1, "pay");
    s.mark("shop", D1, "seen");
    s.renew("shop", D1, D2, []);
    expect([...s.of("bank", D1)]).toEqual(["pay"]);
  });

  test("an unseen operation's run goes on under the new description; every other run ends", () => {
    const s = new StaleMarks();
    s.setRun("shop", D1, "unseen", 2);
    s.setRun("shop", D1, "seen", 1);
    s.setRun("shop", "c".repeat(64), "unseen", 1);
    s.renew("shop", D1, D2, ["unseen"]);
    expect(s.run("shop", D2, "unseen")).toBe(2);
    expect(s.run("shop", D1, "unseen")).toBe(0);
    expect(s.run("shop", D1, "seen")).toBe(0);
    expect(s.run("shop", D2, "seen")).toBe(0);
    expect(s.run("shop", "c".repeat(64), "unseen")).toBe(0);
  });

  test("the runs of another service stay, one whose name starts the same too", () => {
    const s = new StaleMarks();
    s.setRun("shopping", D1, "unseen", 2);
    s.setRun("bank", D1, "pay", 1);
    s.renew("shop", D1, D2, ["unseen"]);
    expect(s.run("shopping", D1, "unseen")).toBe(2);
    expect(s.run("shopping", D2, "unseen")).toBe(0);
    expect(s.run("bank", D1, "pay")).toBe(1);
  });
});

describe("clear", () => {
  test("forgets every mark and run", () => {
    const s = new StaleMarks();
    s.mark("shop", D1, "listItems");
    s.setRun("shop", D1, "getItem", 2);
    s.clear();
    expect([...s.of("shop", D1)]).toEqual([]);
    expect(s.run("shop", D1, "getItem")).toBe(0);
    expect(s.text()).toBe("{}");
  });
});
