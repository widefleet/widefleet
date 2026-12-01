import type { ClientInit, HandleClientError } from "@sveltejs/kit/hooks";
import { captureError } from "./lib/capture-error.ts";

export const init: ClientInit = () => {
  window.addEventListener("error", (event) => captureError(event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => captureError(event.reason));
};

// The error page shows the reference, so the person can pass it on. Errors the server handled
// skip this hook and keep the server's reference.
export const handleError: HandleClientError = ({ kind, error }) => {
  if (kind !== "unknown" && error.status < 500) return;
  const reference = captureError(error);

  return reference ? { reference } : undefined;
};
