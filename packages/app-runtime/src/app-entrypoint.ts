import { WorkerEntrypoint } from "cloudflare:workers";
import { appContext, type AppInvocation } from "./app-context.ts";
import { withBindings } from "./platform-bindings.ts";
import { z } from "zod";
import type { AppValue } from "./app-rpc.ts";

type Environment = Record<string, AppValue>;

type Entrypoint = {
  new (
    ctx: ExecutionContext<AppInvocation>,
    env: Environment,
  ): WorkerEntrypoint<Environment, AppInvocation>;
  readonly prototype: WorkerEntrypoint<Environment, AppInvocation>;
};

type Handler = ExportedHandler<Environment, AppValue, unknown, AppInvocation>;

type Method = (...args: AppValue[]) => AppValue | Promise<AppValue>;

const callable = z.custom<Method>((value) => z.function().safeParse(value).success);

const entrypoint = z.custom<Entrypoint>((value) => z.function().safeParse(value).success);

// The generated bootstrap calls this for the default handler and every published
// RPC entrypoint. AsyncLocalStorage keeps the delegation local to each invocation,
// including concurrent requests and calls made after an await.
export const callerEntrypoint = (application: Entrypoint | Handler) => {
  const constructor = entrypoint.safeParse(application);

  if (!constructor.success) {
    const scoped = { ...application };

    for (const [name, descriptor] of Object.entries(
      Object.getOwnPropertyDescriptors(application),
    )) {
      const parsed = callable.safeParse(descriptor.value);

      if (!parsed.success) continue;
      const method = parsed.data;

      // Preserve native RPC's rejection of object methods with invalid arity.
      if (name !== "fetch" && method.length > 3) continue;
      Object.defineProperty(scoped, name, {
        ...descriptor,
        value(arg: AppValue, env: Environment, ctx: ExecutionContext<AppInvocation>) {
          const run = appContext(ctx.props);

          return run(() => method.call(application, arg, withBindings(env), ctx));
        },
      });
    }

    return scoped;
  }

  // Functions other than WorkerEntrypoint classes are legal module exports.
  // Preserve their native classification instead of trying to subclass them.
  if (!(constructor.data.prototype instanceof WorkerEntrypoint)) return application;

  const contexts = new WeakMap<object, ReturnType<typeof appContext>>();

  class ScopedEntrypoint extends constructor.data {}

  const seen = new Set(["constructor"]);

  // Override only prototype methods, preserving native RPC's exclusion of
  // instance fields and getters and the original receiver's private fields.
  for (
    let prototype: object | null = constructor.data.prototype;
    prototype && prototype !== WorkerEntrypoint.prototype;
    // SAFETY: ECMAScript prototypes are objects or null; no app value is coerced.
    prototype = Object.getPrototypeOf(prototype) as object | null
  )
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);

      const parsed = callable.safeParse(descriptor?.value);

      if (!parsed.success) continue;
      const method = parsed.data;
      Object.defineProperty(ScopedEntrypoint.prototype, name, {
        ...descriptor,
        value(this: WorkerEntrypoint<Environment, AppInvocation>, ...args: AppValue[]) {
          const run = contexts.get(this);

          // Methods called during construction already run in the constructor's context.
          return run ? run(() => method.apply(this, args)) : method.apply(this, args);
        },
      });
    }

  // Field initializers can call connected apps before the constructor returns.
  // Wrap construction itself so they inherit the same depth and caller as methods.
  return new Proxy(ScopedEntrypoint, {
    construct(target, [ctx, env]: ConstructorParameters<Entrypoint>, newTarget: Entrypoint) {
      const run = appContext(ctx.props);
      const instance = run(() => Reflect.construct(target, [ctx, withBindings(env)], newTarget));

      contexts.set(instance, run);

      return instance;
    },
  });
};

// The bootstrap publishes each entrypoint the deployment names. A name the main module has no
// value for, such as a re-export of a class that was renamed, fails the start with that name
// instead of a TypeError from inside the runtime. Other values keep their current handling.
export const namedEntrypoint = (
  exports: Record<string, Entrypoint | Handler | null | undefined>,
  name: string,
) => {
  const application = exports[name];

  if (application === undefined || application === null)
    throw new Error(
      `The Worker entry has no value for the named export "${name}". Check its export or re-export against the name in the defining module.`,
    );

  return callerEntrypoint(application);
};
