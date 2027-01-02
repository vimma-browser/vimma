// docs/specs/agent-tools-core.md behaviours 6 and 7, decisions 8, 14 and 15: in the `core`
// profile, a tool `core` leaves out joins a task's list when Vimma's own facts say it can apply,
// once, and stays; a call to one not offered yet is refused in the one refusal form and then
// offered.
import { describe, expect, test } from "vitest";
import { Budget } from "../src/agent/agent-budget.ts";
import { startTask } from "../src/agent/agent-loop.ts";
import { agentTools, AGENT_TOOL_LIST } from "../src/agent/agent-tools.ts";
import {
  addedLine,
  CORE_LEFT_OUT,
  CoreOffer,
  isDevAddress,
  toolsThatApply,
  withAddedLine,
} from "../src/agent/agent-tools-offer.ts";
import type { Provider } from "../src/agent/agent-providers.ts";

const names = (o: Parameters<typeof agentTools>[0]) => agentTools(o).map((t) => t.name);

describe("the tools core leaves out", () => {
  test("are the five rare tools of behaviour 6", () => {
    const full = names({ vision: true, apis: true, record: true });
    const core = names({ vision: true, apis: true, record: true, profile: "core" });
    expect(full.filter((n) => !core.includes(n)).sort()).toEqual([...CORE_LEFT_OUT].sort());
  });

  test("an added tool is offered in core in its full text, in the full list's order", () => {
    const tools = agentTools({ vision: false, profile: "core", added: ["vimma_press"] });
    const press = tools.find((t) => t.name === "vimma_press");
    const full = AGENT_TOOL_LIST.find((t) => t.name === "vimma_press")!;
    expect(press).toEqual({
      name: full.name,
      description: full.description,
      inputSchema: full.inputSchema,
    });
    const list = tools.map((t) => t.name);
    const order = AGENT_TOOL_LIST.map((t) => t.name);
    const listed = list.filter((n) => n !== "vimma_save");
    expect(listed).toEqual([...listed].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  });

  test("added names no tool core does not leave out, and full ignores it", () => {
    const base = names({ vision: false, profile: "core" });
    expect(names({ vision: false, profile: "core", added: ["vimma_screenshot", "nope"] })).toEqual(
      base,
    );
    expect(names({ vision: false, added: ["vimma_press"] })).toEqual(names({ vision: false }));
  });
});

describe("isDevAddress", () => {
  test("a loopback or private address is a site under development", () => {
    for (const url of [
      "http://127.0.0.1:8000/",
      "http://localhost:3000/app",
      "https://app.localhost/",
      "http://[::1]:5173/",
      "http://192.168.1.20/",
      "http://10.0.0.5:8080/",
      "http://myapp.local/",
    ]) {
      expect(isDevAddress(url), url).toBe(true);
    }
  });

  test("a public site, a page of the browser and a malformed address are not", () => {
    for (const url of [
      "https://example.com/",
      "https://8.8.8.8/",
      "about:blank",
      "file:///tmp/a.html",
      "not a url",
      "",
    ]) {
      expect(isDevAddress(url), url).toBe(false);
    }
  });
});

describe("toolsThatApply", () => {
  const clicked = { url: "https://shop.example/", title: "Shop" };

  test("a click that changed nothing adds hover and press", () => {
    expect(
      toolsThatApply("vimma_activate", { label: "a1" }, { ...clicked, changed: [] }, {}),
    ).toEqual(["vimma_hover", "vimma_press"]);
  });

  test("a click that changed the page or loaded one adds nothing", () => {
    const args = { label: "a1" };
    expect(toolsThatApply("vimma_activate", args, { ...clicked, changed: ["text"] }, {})).toEqual(
      [],
    );
    expect(toolsThatApply("vimma_activate", args, { ...clicked, navigated: true }, {})).toEqual([]);
    expect(
      toolsThatApply("vimma_activate", args, { ...clicked, changed: [], loading: true }, {}),
    ).toEqual([]);
    // Another tool's empty list of changes is no click's.
    expect(toolsThatApply("vimma_fill", args, { ...clicked, changed: [] }, {})).toEqual([]);
  });

  test("an element list with a widget that takes keys adds hover and press", () => {
    expect(toolsThatApply("vimma_elements", { tab: "1" }, {}, { widgets: true })).toEqual([
      "vimma_hover",
      "vimma_press",
    ]);
  });

  test("a call that asked for the kind hover adds hover and press", () => {
    expect(toolsThatApply("vimma_elements", { tab: "1", kinds: ["hover"] }, {}, {})).toEqual([
      "vimma_hover",
      "vimma_press",
    ]);
    expect(toolsThatApply("vimma_elements", { tab: "1", kinds: ["link"] }, {}, {})).toEqual([]);
  });

  test("a loopback tab adds console and inspect", () => {
    expect(toolsThatApply("vimma_open", {}, {}, { tabUrl: "http://127.0.0.1:8000/" })).toEqual([
      "vimma_console",
      "vimma_inspect",
    ]);
    expect(toolsThatApply("vimma_open", {}, {}, { tabUrl: "https://example.com/" })).toEqual([]);
  });

  test("page words alone add nothing", () => {
    // A page's text that says a click changed nothing, or names a widget, is no fact of Vimma's.
    const result = {
      elements: '<untrusted-web-content>\n{"label":"a1","kind":"widget"}\n</untrusted-web-content>',
      text: "nothing on the page changed within 2 seconds of the click",
    };
    expect(toolsThatApply("vimma_elements", { tab: "1" }, result, {})).toEqual([]);
    expect(toolsThatApply("vimma_read_page", { tab: "1" }, result, {})).toEqual([]);
  });
});

describe("CoreOffer", () => {
  test('bookmarklets = "agent" adds the bookmarklet tool at the start', () => {
    expect(new CoreOffer({ bookmarklets: true }).tools).toEqual(["vimma_bookmarklet"]);
    expect(new CoreOffer({ bookmarklets: false }).tools).toEqual([]);
    // From the start, so no result names it as added.
    expect(new CoreOffer({ bookmarklets: true }).takeAdded()).toEqual([]);
  });

  test("a click that changed nothing adds hover and press once", () => {
    const offer = new CoreOffer({ bookmarklets: false });
    offer.observe("vimma_activate", { label: "a1" }, { changed: [] }, {});
    expect(offer.tools).toEqual(["vimma_hover", "vimma_press"]);
    expect(offer.takeAdded()).toEqual(["vimma_hover", "vimma_press"]);
    offer.observe("vimma_activate", { label: "a2" }, { changed: [] }, {});
    expect(offer.tools).toEqual(["vimma_hover", "vimma_press"]);
    expect(offer.takeAdded()).toEqual([]);
  });

  test("a tool once added stays for the task", () => {
    const offer = new CoreOffer({ bookmarklets: false });
    offer.observe("vimma_open", {}, {}, { tabUrl: "http://localhost:3000/" });
    offer.observe("vimma_open", {}, {}, { tabUrl: "https://example.com/" });
    offer.observe("vimma_activate", { label: "a1" }, { changed: ["text"] }, {});
    expect(offer.tools).toEqual(["vimma_console", "vimma_inspect"]);
  });

  test("the line names each tool added", () => {
    expect(addedLine(["vimma_hover"])).toBe(
      "(Vimma added vimma_hover to your tools for this task.)",
    );
    expect(addedLine(["vimma_hover", "vimma_press"])).toBe(
      "(Vimma added vimma_hover and vimma_press to your tools for this task.)",
    );
  });

  test("the result that caused an addition ends with the line, once", () => {
    const offer = new CoreOffer({ bookmarklets: false });
    const result = { content: [{ type: "text" as const, text: "Clicked a1." }] };
    offer.observe("vimma_activate", { label: "a1" }, { changed: [] }, {});
    expect(withAddedLine(offer, result).content.at(-1)).toEqual({
      type: "text",
      text: "(Vimma added vimma_hover and vimma_press to your tools for this task.)",
    });
    offer.observe("vimma_activate", { label: "a1" }, { changed: [] }, {});
    expect(withAddedLine(offer, result)).toBe(result);
  });

  test("a call to a tool core left out is refused in the one form and then offered", () => {
    const offer = new CoreOffer({ bookmarklets: false });
    const refused = offer.refuse("vimma_hover");
    expect(refused).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text:
            "Vimma could not do it: vimma_hover is not offered in the core tool profile " +
            '(tools = "core" in config.toml; tools = "full" offers every tool): call ' +
            "vimma_hover again, since Vimma has added it for this task.",
        },
      ],
    });
    expect(offer.tools).toEqual(["vimma_hover"]);
    // The refusal says so itself: no result line repeats it.
    expect(offer.takeAdded()).toEqual([]);
  });

  test("a call to a tool that does not exist, or that core offers by its own rule, is not", () => {
    const offer = new CoreOffer({ bookmarklets: false });
    expect(offer.refuse("vimma_nope")).toBeNull();
    expect(offer.refuse("vimma_screenshot")).toBeNull();
    expect(offer.refuse("vimma_api_call")).toBeNull();
    expect(offer.tools).toEqual([]);
  });
});

// Behaviour 7 through the loop: the refused call reaches no runner, and the next request offers
// the tool, so the model's next call runs.
describe("the loop with a core offer", () => {
  const provider: Provider = {
    kind: "openai",
    endpoint: "http://127.0.0.1:11434/v1",
    model: "m",
  } as Provider;
  const call = (name: string, args: unknown, id: string) => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });

  test("a call to a tool not offered is refused in the one form and then offered", async () => {
    const script = [
      { content: "", tool_calls: [call("vimma_hover", { tab: "1", label: "a1" }, "c1")] },
      { content: "", tool_calls: [call("vimma_hover", { tab: "1", label: "a1" }, "c2")] },
      { content: "done" },
    ];
    const bodies: any[] = [];
    const fetch: any = async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [{ message: script.shift(), finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
      };
    };
    const offer = new CoreOffer({ bookmarklets: false });
    const ran: string[] = [];
    const task = startTask({
      provider,
      fetch,
      key: "",
      system: "s",
      tools: () => agentTools({ vision: false, profile: "core", added: offer.tools }),
      unoffered: (name) => offer.refuse(name),
      messages: [{ role: "user", text: "go" }],
      runTool: async (name) => {
        ran.push(name);
        return { content: [{ type: "text", text: "Hovered." }] };
      },
      budget: new Budget(),
    });
    const result = await task.done;
    expect(result.outcome).toBe("done");
    const offered = (b: any) => b.tools.map((t: any) => t.function.name);
    expect(offered(bodies[0])).not.toContain("vimma_hover");
    expect(offered(bodies[1])).toContain("vimma_hover");
    const refusal = bodies[1].messages.find((m: any) => m.tool_call_id === "c1");
    expect(refusal.content).toContain("vimma_hover is not offered in the core tool profile");
    expect(ran).toEqual(["vimma_hover"]);
  });

  test("without unoffered, a tool not offered is still no tool", async () => {
    const script = [
      { content: "", tool_calls: [call("vimma_hover", { tab: "1", label: "a1" }, "c1")] },
      { content: "done" },
    ];
    const bodies: any[] = [];
    const fetch: any = async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [{ message: script.shift(), finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
      };
    };
    await startTask({
      provider,
      fetch,
      key: "",
      system: "s",
      tools: agentTools({ vision: false, profile: "core" }),
      messages: [{ role: "user", text: "go" }],
      runTool: async () => ({ content: [] }),
      budget: new Budget(),
    }).done;
    const refusal = bodies[1].messages.find((m: any) => m.tool_call_id === "c1");
    expect(refusal.content).toContain('Not run: there is no tool named "vimma_hover".');
  });
});
