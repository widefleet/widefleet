import type { InputRequest, InputResponse } from "@platform/contracts";
import { mount, unmount } from "svelte";
import QuestionDialog from "./QuestionDialog.svelte";

// The built stylesheet, which the runtime build defines. See build-ui.ts.
declare const WIDEFLEET_QUESTIONS_STYLES: string;

// Custom property registrations only take effect in the document, not in a shadow root.
const split = (sheet: string) => {
  const registration = /@property[^{]+\{[^}]*\}/g;

  return {
    properties: (sheet.match(registration) ?? []).join("\n"),
    scoped: sheet.replace(registration, "").replaceAll(":root", ":host"),
  };
};

let theme: HTMLElement | undefined;

// The dialog renders in its own shadow root, so the app's styles and the dialog's don't mix.
const container = () => {
  if (theme) return theme;
  const { properties, scoped } = split(WIDEFLEET_QUESTIONS_STYLES);
  const registrations = document.createElement("style");
  registrations.textContent = properties;
  document.head.append(registrations);

  const host = document.createElement("widefleet-questions");
  const root = host.attachShadow({ mode: "open" });
  const styles = document.createElement("style");
  styles.textContent = scoped;
  const element = document.createElement("div");
  root.append(styles, element);
  document.documentElement.append(host);

  const dark = matchMedia("(prefers-color-scheme: dark)");
  const follow = () => element.classList.toggle("dark", dark.matches);
  follow();
  dark.addEventListener("change", follow);
  theme = element;

  return element;
};

/** Shows a question until it is answered or closed. Returns the function that closes it. */
export const open = (
  inputRequests: Record<string, InputRequest>,
  onanswer: (responses: Record<string, InputResponse>) => void,
) => {
  const dialog = mount(QuestionDialog, { target: container(), props: { inputRequests, onanswer } });

  return () => void unmount(dialog);
};
