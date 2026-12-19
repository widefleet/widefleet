import { AsyncLocalStorage } from "node:async_hooks";
import type { AppService } from "./app-service.ts";

export type AppInvocation = {
  callerProof?: string | undefined;
  services?: Record<string, Service<AppService>> | undefined;
};

const invocation = new AsyncLocalStorage<AppInvocation>();

export const currentAppCaller = () => invocation.getStore()?.callerProof;

export const currentAppService = (name: string) => {
  const binding = invocation.getStore()?.services?.[name];

  if (!binding) throw new Error("App binding is not initialized");

  return binding;
};

// Apps may return or persist ctx.props. Keep request-bound service stubs out
// of that data and capture the delegation before handing control to app code.
export const appContext = (props: AppInvocation) => {
  const { callerProof, services } = props;

  delete props.services;

  return <T>(operation: () => T) => invocation.run({ callerProof, services }, operation);
};
