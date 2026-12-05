import { expect, it } from "vitest";
import { assertPlainWords } from "./fixture-markup.ts";

const versioned = "d559858c-196f-45cb-b226-034fc4f5d62b v1";
const raw = 'last=now inbox=0 {"objects":[{"state":"held"}]}';

it("catches identifiers, telemetry, nested data and directives in separate visible fields", () => {
  expect(() => assertPlainWords(<>
    <h2>Review qst_fixture</h2><label>Show <em>{versioned}</em></label>
    <p>{raw}</p><div aria-live="polite">{"::answer{draft}"}</div>
    <button aria-label="Open thr_sample">Open source</button>
  </>)).toThrow(/h2 text: internal identifier[\s\S]*label text: internal identifier[\s\S]*p text: JSON data[\s\S]*p text: key=value telemetry[\s\S]*div text: directive[\s\S]*button aria-label: internal identifier/);
});

it("ignores hidden and structural values and lets a test exempt only the exact evidence field", () => {
  const exact = <>
    <a href="/threads/thr_sample" data-quest="qst_fixture">Open PR #24</a>
    <input aria-label="Paste a setting" defaultValue={raw} /><textarea defaultValue={raw} />
    <details><summary>Read source</summary><p>{raw}</p></details><p hidden>{versioned}</p>
    <pre data-exact-command>{`fixture --change=${versioned}`}</pre><output role="status">Archived at 12:30.</output>
  </>;
  expect(() => assertPlainWords(exact)).toThrow(/internal identifier/);
  assertPlainWords(exact, ({ name, props }) => name === "text" && props["data-exact-command"] === true);
  expect(() => assertPlainWords(<details open><summary>Read source</summary><p>{raw}</p></details>)).toThrow(/telemetry/);
});
