import { organizationHttpAvailability, organizationHttpAvailabilityKey } from "@platform/contracts";
import type { ParentEnvironment } from "./types.ts";
import { reportRuntimeException } from "./runtime-errors.ts";

export const readOrganizationAvailability = async (
  environment: ParentEnvironment,
  organizationId: string,
) => {
  if (environment["WIDEFLEET_HTTP_AVAILABILITY"] !== "kv") return { blocked: false };

  try {
    const value = await environment.AUTH_CONFIG.get(
      organizationHttpAvailabilityKey(organizationId),
    );

    return value === null
      ? { blocked: false }
      : organizationHttpAvailability.parse(JSON.parse(value));
  } catch (cause) {
    reportRuntimeException(cause, environment, { operation: "read_availability", organizationId });
    console.error("Organization availability could not be read");

    return null;
  }
};

/** The organization is suspended, as opposed to its availability being unreadable. */
export class OrganizationSuspended extends Error {}

export const requireOrganizationAvailability = async (
  environment: ParentEnvironment,
  organizationId: string,
) => {
  const availability = await readOrganizationAvailability(environment, organizationId);

  if (availability === null) throw new Error("Organization availability could not be read");

  if (availability.blocked) throw new OrganizationSuspended("Organization execution is suspended");
};
