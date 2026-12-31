// docs/specs/agent-browser-parity.md, delivery 16 (P19): `vimma_screenshot` with `save_as` writes
// the image as a PNG to the agent download folder after a question each time, in place of
// returning it. The name is a base name ending in `.png` under vimma_save's rules, never a path;
// the question names the page's site, the name Vimma will use, the size in bytes and pixels and
// the folder; the agent gets one line with the name used and nothing of the image.
import { describe, expect, test } from "vitest";
import {
  SCREENSHOT_SAVE_MAX_BYTES,
  screenshotSaveAsProblem,
  screenshotSavedLine,
  screenshotSaveWhat,
} from "../src/agent/agent-save.ts";
import {
  agentAlertText,
  checkpointAction,
  isCheckpoint,
  questionLine,
  requestView,
} from "../src/agent/agent-prompt.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";

type Part = { text: string; warn?: boolean; isolate?: string };
const text = (line: { parts: Part[] }) => line.parts.map((p) => p.text).join("");

describe("save_as on vimma_screenshot names a PNG file, never a path", () => {
  test("a base name ending in .png", () => {
    for (const name of ["bug.png", "checkout step 2.png", "Søknad.png", "a.png"]) {
      expect(screenshotSaveAsProblem(name), name).toBeNull();
    }
  });

  test("a path, a hidden or dashed name, another type or a control character is refused", () => {
    expect(screenshotSaveAsProblem("../bug.png")).toBe(
      "save_as: name must be a file name, with no path separator",
    );
    expect(screenshotSaveAsProblem("/home/u/.bashrc.png")).toBe(
      "save_as: name must be a file name, with no path separator",
    );
    expect(screenshotSaveAsProblem("a\\b.png")).toBe(
      "save_as: name must be a file name, with no path separator",
    );
    expect(screenshotSaveAsProblem(".bug.png")).toBe("save_as: name must not start with a dot");
    expect(screenshotSaveAsProblem("-rf.png")).toBe("save_as: name must not start with a dash");
    expect(screenshotSaveAsProblem("bug\u202egnp.png")).toBe(
      "save_as: name must not hold a control character, an invisible character or whitespace " +
        "other than a space",
    );
    expect(screenshotSaveAsProblem(`${"a".repeat(97)}.png`)).toBe(
      "save_as: name must be at most 100 characters",
    );
    for (const name of ["bug.csv", "bug.PNG", "bug.png.exe", "bug.jpg", "bug", "", 7, null]) {
      expect(screenshotSaveAsProblem(name), String(name)).toBe(
        "save_as must be a file name ending in .png",
      );
    }
  });
});

describe("agent-screenshot's save_as on the control socket", () => {
  const request = (args: object) =>
    validateMessage({ type: "request", id: 1, command: "agent-screenshot", args });

  test("goes with a whole screenshot, labels, full or a label", () => {
    expect(request({ tab: "3", save_as: "bug.png" }).errors).toEqual([]);
    expect(request({ tab: "3", save_as: "bug.png", labels: true, full: true }).errors).toEqual([]);
    expect(request({ tab: "3", save_as: "bug.png", label: "sd" }).errors).toEqual([]);
    expect(
      parseAgentRequest("agent-screenshot", { tab: "3", label: "sd", save_as: "bug.png" })?.args,
    ).toEqual({ tab: "3", label: "sd", save_as: "bug.png" });
  });

  test("a name the rules refuse never reaches the browser", () => {
    expect(request({ tab: "3", save_as: "../../.ssh/authorized_keys.png" }).errors).toEqual([
      "save_as: name must be a file name, with no path separator",
    ]);
    expect(request({ tab: "3", save_as: "x.html" }).errors).toEqual([
      "save_as must be a file name ending in .png",
    ]);
    expect(parseAgentRequest("agent-screenshot", { tab: "3", save_as: "x/y.png" })).toBeNull();
  });

  const page = { url: "https://shop.example/", title: "Shop", width: 1280, height: 800 };
  const response = (r: object) =>
    validateMessage(
      { type: "response", id: 1, ok: true, result: r },
      { command: "agent-screenshot" },
    );

  test("a saved result is one line and carries no image", () => {
    const saved = "saved bug.png (1280 x 800 pixels, 182 kB) to ~/Downloads/vimma-agent";
    expect(response({ ...page, saved }).errors).toEqual([]);
    expect(response({ ...page, saved, crop: true }).errors).toEqual([]);
    expect(response({ ...page, saved, mimeType: "image/png", data: "AAAA" }).errors).toEqual([
      "result.saved comes without result.mimeType and result.data",
    ]);
    expect(response({ ...page, saved: "a\nb" }).errors).toEqual([
      "result.saved must be one line of at most 4400 characters",
    ]);
    expect(response({ ...page, saved: "" }).errors).toEqual([
      "result.saved must be one line of at most 4400 characters",
    ]);
  });
});

describe("the question and the agent's line of a saved screenshot", () => {
  test("the save is asked as a checkpoint, with the site, size and pixels, never the image", () => {
    // Built inside the test, so that a mutation run counts this test as reaching it.
    const what = screenshotSaveWhat({
      name: "bug (1).png",
      bytes: 182_400,
      width: 1280,
      height: 800,
      dir: "~/Downloads/vimma-agent",
      screenshotOf: "shop.example",
    });
    expect(what).toEqual({
      name: "bug (1).png",
      type: "image/png",
      ext: "png",
      size: 182_400,
      width: 1280,
      height: 800,
      dir: "~/Downloads/vimma-agent",
      screenshotOf: "shop.example",
      detail: '"bug (1).png" image/png 182 kB, 1280 x 800 pixels',
    });
    const q = { tool: "vimma_save", label: { client: "c" }, what };
    expect(isCheckpoint(q as never)).toBe(true);
    expect(text(questionLine(q as never, { grantMinutes: 0 }) as { parts: Part[] })).toBe(
      '▲ c wants to save a screenshot: shop.example → "bug (1).png" image/png (.png) 182 kB, ' +
        "1280 x 800 pixels, to ~/Downloads/vimma-agent",
    );
    const parts = (questionLine(q as never, { grantMinutes: 0 }) as { parts: Part[] }).parts;
    expect(parts).toContainEqual({ text: "wants to save a screenshot", warn: true });
    expect(parts).toContainEqual({ text: "bug (1).png", isolate: "auto" });
    // No text to show whole: `:mcp request` has nothing for it, and the hint does not offer it.
    expect(requestView(q as never)).toBeNull();
    expect((questionLine(q as never, { grantMinutes: 0 }) as { hint: string }).hint).toBe(
      "y save it · n stop",
    );
    expect(
      (questionLine(q as never, { grantMinutes: 0, slot: true }) as { hint: string }).hint,
    ).toBe("y save it · n stop");
    expect(agentAlertText(q as never)).toBe("c asks to save a screenshot");
    expect(checkpointAction(q)).toBe('save "bug (1).png" (image/png, 182 kB, 1280 x 800 pixels)');
  });

  test("a crop or drawn labels are named in the question", () => {
    const line = (part: string) => {
      const w = screenshotSaveWhat({
        name: "b.png",
        bytes: 2300,
        width: 146,
        height: 56,
        dir: "~/d",
        screenshotOf: "shop.example",
        part,
      });
      return text(
        questionLine({ tool: "vimma_save", label: { client: "c" }, what: w } as never, {
          grantMinutes: 0,
        }) as { parts: Part[] },
      );
    };
    expect(line("element sd")).toBe(
      '▲ c wants to save a screenshot: shop.example → "b.png" image/png (.png) 2.3 kB, ' +
        "146 x 56 pixels, element sd, to ~/d",
    );
    expect(line("with labels")).toContain("146 x 56 pixels, with labels, to ~/d");
  });

  test("the agent's line names the file Vimma used, its pixels, size and folder", () => {
    expect(
      screenshotSavedLine({
        name: "bug (1).png",
        bytes: 182_400,
        width: 1280,
        height: 800,
        dir: "~/Downloads/vimma-agent",
      }),
    ).toBe("saved bug (1).png (1280 x 800 pixels, 182 kB) to ~/Downloads/vimma-agent");
  });

  test("a PNG over the cap is not saved", () => {
    expect(SCREENSHOT_SAVE_MAX_BYTES).toBe(16 * 1024 * 1024);
  });
});

describe("the built-in agent's vimma_screenshot with save_as", () => {
  const page = { url: "https://shop.example/", title: "Shop", width: 1280, height: 800 };
  const saved = "saved bug.png (1280 x 800 pixels, 182 kB) to ~/Downloads/vimma-agent";
  const texts = (r: any) => r.content.map((c: any) => c.text);

  test("save_as goes to the command as given", () => {
    expect(toolCommand("vimma_screenshot", { tab: "9", save_as: "bug.png" })).toEqual({
      command: "agent-screenshot",
      args: { tab: "9", save_as: "bug.png" },
    });
  });

  test("the result is the header and Vimma's line, with no image", () => {
    const r = toolResult("vimma_screenshot", { tab: "9", save_as: "bug.png" }, { ...page, saved });
    expect(r.isError).toBeFalsy();
    expect(r.content.every((c: any) => c.type === "text")).toBe(true);
    expect(texts(r)[1]).toBe(
      "A screenshot of tab 9 of Vimma's agent workspace (1280 x 800 pixels), taken in the " +
        `background and saved as a PNG file, not returned to you: ${saved}.`,
    );
    const crop = toolResult(
      "vimma_screenshot",
      { tab: "9", label: "sd", save_as: "bug.png" },
      { ...page, saved, crop: true },
    );
    expect(texts(crop)[1]).toBe(
      "An image of element sd in tab 9 of Vimma's agent workspace (1280 x 800 pixels), its box " +
        "as your last vimma_elements list placed it with a margin around it, taken in the " +
        `background and saved as a PNG file, not returned to you: ${saved}.`,
    );
  });

  test("a file not asked for, or an image when a file was, is a protocol failure", () => {
    const broke = (why: string) => ({
      isError: true,
      content: [
        {
          type: "text",
          text: `Vimma could not do it: Vimma's answer broke the control protocol (${why}): tell the user, since Vimma and vimma-ctl may be of different releases.`,
        },
      ],
    });
    expect(toolResult("vimma_screenshot", { tab: "9" }, { ...page, saved })).toEqual(
      broke("Vimma's result is a saved file, which was not asked for"),
    );
    expect(
      toolResult(
        "vimma_screenshot",
        { tab: "9", save_as: "bug.png" },
        { ...page, mimeType: "image/png", data: "AAAA" },
      ),
    ).toEqual(broke("Vimma's result is no saved file, which was asked for"));
  });
});
