import type { Principal } from "./identity.ts";
import type { Runtime } from "./runtime-services.ts";

export const homeCatalog = async (
  runtime: Pick<Runtime, "apps" | "admission">,
  principal: Principal,
) => {
  const candidates = (await runtime.apps.homeCandidates(principal)).unwrap();

  const admission = await runtime.admission(
    principal,
    candidates.map(({ access }) => access),
  );

  return candidates.flatMap(({ access, entry }) => (admission?.admits(access) ? [entry] : []));
};
