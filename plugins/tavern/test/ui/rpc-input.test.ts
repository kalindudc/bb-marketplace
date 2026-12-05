import { expect, it, vi } from "vitest";
import { z } from "zod";
import { rpcInput, useRpcMutation } from "../../src/ui/rpc-input.ts";

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn(async (input: unknown) => z.json().parse(input)) }));
vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_useRpcMutation: () => ({ mutate }) }));

it("normalizes nested optional keys without mutating the source or shifting array items", async () => {
  const input = { absent: undefined, obj: { kept: false, absent: undefined }, rows: [undefined, { key: undefined, other: null }] };
  expect(z.json().safeParse(input).success).toBe(false);
  const expected = { obj: { kept: false }, rows: [null, { other: null }] };
  expect(rpcInput(input)).toStrictEqual(expected);
  expect(Object.keys(input.obj)).toEqual(["kept", "absent"]);
  const result = await useRpcMutation({ contract: { test: { input: z.unknown(), output: z.unknown() } }, method: "test" }).mutate(input);
  expect(result).toStrictEqual(expected);
});

it("leaves non-JSON values for strict wire validation rather than silently coercing them", async () => {
  const input = { value: new Date(0), count: NaN };
  expect(z.json().safeParse(rpcInput(input)).success).toBe(false);
  expect(rpcInput(input)).toStrictEqual(input);
});
