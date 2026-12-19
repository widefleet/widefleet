import { appSecretContext } from "@platform/contracts";
import type { RecipientKey } from "@platform/contracts/keyring";

/**
 * Seals an app secret's value to the runtime's key in the browser, so the
 * control plane never receives it. A browser that cannot seal fails with a
 * message for the person: the value is then not sent at all.
 */
export const sealAppSecret = async (
  key: RecipientKey,
  appId: string,
  name: string,
  value: string,
) => {
  try {
    const { sealFor } = await import("@platform/contracts/keyring");

    return await sealFor(key, appSecretContext(appId, name), new TextEncoder().encode(value));
  } catch (cause) {
    throw new Error(
      "This browser cannot seal the value for the app runtime. Use a current browser or the Widefleet CLI.",
      { cause },
    );
  }
};
