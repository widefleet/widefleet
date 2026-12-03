// Checks that widefleet-bindings.d.ts describes what the runtime injects under each binding name:
// every declared method exists, accepts what the declaration lets apps pass and resolves to
// what it promises. tsconfig.types.json compiles this file with the declaration.
import type { AppDirectory } from "../src/app-directory.ts";
import type { AppKeys } from "../src/app-keys.ts";
import type { AppSecrets } from "../src/app-secrets.ts";
import type { managedOAuth } from "../src/oauth.ts";
import type { WorkloadIdentity } from "../src/workload-identity.ts";
import type { InputResponse } from "@platform/contracts";
import type { CallerAppProps, CallerProps } from "../src/app-caller.ts";
import type { answeredInput } from "../src/service-input.ts";

// Calls through a binding are RPC: they always resolve asynchronously.
type Remote<T> = T extends (...input: infer Input) => infer Output
  ? (...input: Input) => Promise<Awaited<Output>>
  : never;

// The declared methods as function properties, which compare their parameters strictly.
type Declared<T> = {
  [Name in keyof T]: T[Name] extends (...input: infer Input) => infer Output
    ? (...input: Input) => Output
    : never;
};

// The runtime's methods under the declared names; a method the runtime lacks fails the check.
type Implements<Runtime, Contract> = {
  [Name in keyof Contract]: Name extends keyof Runtime ? Remote<Runtime[Name]> : "missing";
};

type Broker = ReturnType<typeof managedOAuth>;

type OAuth = NonNullable<WidefleetEnv["WIDEFLEET_OAUTH"]>;

// Compiles only when Source is assignable to Target.
const assignable =
  <Target>() =>
  <_Source extends Target>() =>
    true;

export const checked = [
  assignable<Declared<WidefleetEnv["WIDEFLEET_DIRECTORY"]>>()<
    Implements<AppDirectory, WidefleetEnv["WIDEFLEET_DIRECTORY"]>
  >(),
  assignable<Declared<WidefleetEnv["WIDEFLEET_KEYS"]>>()<
    Implements<AppKeys, WidefleetEnv["WIDEFLEET_KEYS"]>
  >(),
  assignable<Declared<WidefleetEnv["WIDEFLEET_SECRETS"]>>()<
    Implements<AppSecrets, WidefleetEnv["WIDEFLEET_SECRETS"]>
  >(),
  assignable<Declared<WidefleetEnv["WIDEFLEET_IDENTITY"]>>()<
    Implements<WorkloadIdentity, WidefleetEnv["WIDEFLEET_IDENTITY"]>
  >(),
  // The app-facing OAuth binding forwards each request to the broker unchanged.
  assignable<Parameters<Broker["request"]>[1]>()<Parameters<OAuth["request"]>[0]>(),
  assignable<ReturnType<OAuth["request"]>>()<Promise<Awaited<ReturnType<Broker["request"]>>>>(),
  assignable<Awaited<ReturnType<Broker["request"]>>>()<Awaited<ReturnType<OAuth["request"]>>>(),
  assignable<WidefleetEnv["WIDEFLEET_DEPLOYMENT_ID"]>()<string>(),
  assignable<WidefleetEnv["WIDEFLEET_ORIGIN"]>()<string>(),
  // The caller apps receive is exactly what the runtime puts into their props.
  assignable<WidefleetCaller>()<CallerProps>(),
  assignable<CallerProps>()<WidefleetCaller>(),
  // And so is the app whose binding made a call.
  assignable<WidefleetCallerApp>()<CallerAppProps>(),
  assignable<CallerAppProps>()<WidefleetCallerApp>(),
  // So are the answers a method receives in its props after asking the person.
  assignable<WidefleetInputResponse>()<InputResponse>(),
  assignable<InputResponse>()<WidefleetInputResponse>(),
  // And the request state a method gets back, until it names a narrower type.
  assignable<NonNullable<WidefleetProps["input"]>>()<ReturnType<typeof answeredInput>>(),
];
