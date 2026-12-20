/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CORE_SCHEMA, load } from "js-yaml";
import { describe, expect, it } from "vitest";
import {
  BUG_FORM_INSTALL,
  FEATURE_FORM_URL,
  bugFormUrl,
} from "../../packages/vimma-core/src/ui/report.ts";

// GitHub rejects an issue form that breaks its schema only when someone opens "New issue", and
// then drops the form from the chooser without an error anywhere in CI. These checks cover the
// parts of the schema the forms use
// (https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-githubs-form-schema).
// Every form starts its issue with `needs-triage`, because triage (CONTRIBUTING.md, "Triage")
// relies on an outside issue carrying it until the maintainer has read it.
const DIR = fileURLToPath(new URL("../../.github/ISSUE_TEMPLATE/", import.meta.url));
const FORMS = readdirSync(DIR).filter((f) => f.endsWith(".yml") && f !== "config.yml");

const TYPES = new Set(["markdown", "textarea", "input", "dropdown", "checkboxes"]);
const TOP_KEYS = new Set([
  "name",
  "description",
  "title",
  "labels",
  "body",
  "assignees",
  "projects",
  "type",
]);

type Item = {
  type?: string;
  id?: string;
  attributes?: {
    label?: string;
    value?: string;
    description?: string;
    options?: unknown[];
  };
  validations?: { required?: boolean };
};
type Form = {
  name?: string;
  description?: string;
  title?: string;
  labels?: string[];
  body?: Item[];
};

function read(file: string): Form {
  return load(readFileSync(DIR + file, "utf8"), { schema: CORE_SCHEMA }) as Form;
}

describe("issue forms", () => {
  it("include the spec proposal form", () => {
    expect(FORMS).toContain("spec_proposal.yml");
  });

  it.each(FORMS)("%s follows GitHub's issue-form schema", (file) => {
    const form = read(file);
    for (const key of Object.keys(form)) expect(TOP_KEYS.has(key), `top-level ${key}`).toBe(true);
    expect(form.name, "name").toBeTruthy();
    expect(form.description, "description").toBeTruthy();
    expect(form.labels, "labels").toContain("needs-triage");
    expect(Array.isArray(form.body) && form.body.length > 0, "body").toBe(true);
    const ids = new Set<string>();
    let fields = 0;
    for (const item of form.body ?? []) {
      expect(TYPES.has(String(item.type)), `type ${item.type}`).toBe(true);
      expect(item.attributes, `attributes of ${item.id ?? item.type}`).toBeTypeOf("object");
      if (item.type === "markdown") {
        expect(item.attributes?.value, "markdown value").toBeTruthy();
        expect(item.validations, "markdown takes no validations").toBeUndefined();
        continue;
      }
      fields++;
      expect(item.id, `id of ${item.attributes?.label}`).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(ids.has(String(item.id)), `duplicate id ${item.id}`).toBe(false);
      ids.add(String(item.id));
      expect(item.attributes?.label, `label of ${item.id}`).toBeTruthy();
      for (const key of Object.keys(item.validations ?? {})) {
        expect(key, `validations of ${item.id}`).toBe("required");
      }
      if (item.type === "dropdown" || item.type === "checkboxes") {
        expect(item.attributes?.options?.length, `options of ${item.id}`).toBeGreaterThan(0);
      }
      for (const option of item.type === "dropdown" ? (item.attributes?.options ?? []) : []) {
        expect(option, `dropdown option of ${item.id}`).toBeTypeOf("string");
      }
      for (const option of item.type === "checkboxes" ? (item.attributes?.options ?? []) : []) {
        const { label, required, ...rest } = option as Record<string, unknown>;
        expect(label, `checkbox label in ${item.id}`).toBeTypeOf("string");
        expect([undefined, true, false], `checkbox required in ${item.id}`).toContain(required);
        expect(Object.keys(rest), `checkbox option keys in ${item.id}`).toEqual([]);
      }
    }
    expect(fields, "at least one field that is not markdown").toBeGreaterThan(0);
  });

  it("the spec proposal form asks for each required section of a spec", () => {
    const form = read("spec_proposal.yml");
    const required = (form.body ?? [])
      .filter((i) => i.validations?.required)
      .map((i) => i.id)
      .sort();
    expect(required).toEqual(["behaviour", "design", "problem", "security", "summary"].sort());
    expect(form.title).toBe("spec proposal: ");
    // `spec-proposal` rather than `spec:proposal`: spec-status.ts reads the first `spec:` label of
    // a spec's issue as its status, and a proposal often becomes that issue.
    expect(form.labels).toEqual(["needs-triage", "enhancement", "spec-proposal"]);
  });

  it("the spec proposal form also asks for the tests and the platforms", () => {
    const ids = (read("spec_proposal.yml").body ?? []).map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(["tests", "platforms"]));
  });

  // `:bug` and `:feature` (#2533) name a form, its fields and its options in the address.
  it("the addresses :bug and :feature open match the forms", () => {
    expect(FORMS).toContain(new URL(FEATURE_FORM_URL).searchParams.get("template"));
    const url = bugFormUrl({
      version: "Vimma 1",
      installType: "deb",
      distribution: "Debian",
    });
    const [template, ...fields] = [...new URL(url).searchParams];
    const body = read(String(template?.[1])).body ?? [];
    const ids = body.map((i) => i.id);
    expect(fields.map(([id]) => id)).toEqual(["version", "install", "system"]);
    for (const [id] of fields) expect(ids).toContain(id);
    const options = body.find((i) => i.id === "install")?.attributes?.options;
    for (const option of Object.values(BUG_FORM_INSTALL)) expect(options).toContain(option);
  });

  // A reporter on 0.1.35 or older reads the form too: a field `:bug` fills says from which release.
  it("a field :bug fills says from which release it does", () => {
    const body = read("bug_report.yml").body ?? [];
    for (const id of ["version", "system"]) {
      const description = body.find((i) => i.id === id)?.attributes?.description ?? "";
      expect(description, id).toContain("`:bug`");
      expect(description, id).toMatch(/after 0\.1\.35/);
    }
  });
});
