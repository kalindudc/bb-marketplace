import { experimental_useRpcMutation, type ExperimentalRpcMutationOptions, type PluginRpcContract } from "@get-bb/plugin-sdk/app";

export function rpcInput<T>(input: T): T {
  if (Array.isArray(input)) return Array.from(input, value => rpcInput(value === undefined ? null : value)) as T;
  if (input && typeof input === "object" && [null, Object.prototype].includes(Object.getPrototypeOf(input))) {
    return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, rpcInput(value)])) as T;
  }
  return input;
}

export function useRpcMutation<Contract extends PluginRpcContract, Method extends keyof Contract & string>(
  options: ExperimentalRpcMutationOptions<Contract, Method>,
) {
  const mutation = experimental_useRpcMutation(options);
  return { ...mutation, mutate: (...args: Parameters<typeof mutation.mutate>) => mutation.mutate(...rpcInput(args)) };
}
