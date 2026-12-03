// Shared by the generated templates: the template generator copies this file into
// each template's src. Edit it in packages/template-generator/src/runtime.
import type { ApprovalChoices } from "./approval.ts";
import { approvalIntro, approvalLevels, levelTexts } from "./approval-levels.ts";
import { escapeHtml } from "./layout.ts";

// Saves a new level at once. When saving fails, the page shows the stored level
// again, which the failed request may or may not have changed. Removing an app
// hides it at once and shows it again when the removal fails.
export const approvalForm = ({ level, apps }: ApprovalChoices) => `
<section><fieldset id="approval"><legend><h2>Approvals</h2></legend>
<p class="muted">${escapeHtml(approvalIntro)}</p>
<div class="options">${approvalLevels.map((option) => `<label><input type="radio" name="level" value="${option}"${option === level ? " checked" : ""}><span><span>${escapeHtml(levelTexts[option].title)}</span><span class="muted small">${escapeHtml(levelTexts[option].detail)}</span></span></label>`).join("")}</div></fieldset></section>
<section id="approved-apps"${apps.length ? "" : " hidden"}><h2>Apps that don't ask</h2>
<p class="muted">You let these apps make changes with your account without asking. Remove one to be asked again.</p>
<div class="options">${apps.map((app) => `<div class="row"><strong>${escapeHtml(URL.canParse(app.origin) ? new URL(app.origin).host : app.origin)}</strong><button class="ghost" data-app="${escapeHtml(app.id)}">Remove</button></div>`).join("")}</div></section>
<p class="toast" role="status" hidden></p>
<script>
const form = document.getElementById("approval");
const toast = document.querySelector(".toast");
const failed = (message) => {
  toast.textContent = message;
  toast.hidden = false;
  setTimeout(() => (toast.hidden = true), 4000);
};
let saved = form.querySelector("input:checked").value;
let latest = saved;
let saving = Promise.resolve();
const levels = ${JSON.stringify(approvalLevels)};
const restore = async (attempted) => {
  try {
    const response = await fetch("/approval-level");
    const { level } = response.ok ? await response.json() : {};
    if (levels.includes(level)) saved = level;
  } catch {}
  // A newer choice stays: the next save sends it.
  if (latest !== attempted) return;
  latest = saved;
  form.querySelector(\`input[value="\${saved}"]\`).checked = true;
  if (saved === attempted) return;
  failed("The approval level could not be saved. Try again.");
};
// Saves run one after another and each sends the latest choice, so the stored
// level always ends as the one the page shows.
form.addEventListener("change", (event) => {
  latest = event.target.value;
  saving = saving.then(async () => {
    const level = latest;
    if (level === saved) return;
    try {
      const response = await fetch("/approval-level", { method: "POST", body: new URLSearchParams({ level }) });
      if (response.ok) {
        saved = level;
        return;
      }
    } catch {}
    await restore(level);
  });
});
const section = document.getElementById("approved-apps");
const list = section.querySelector(".options");
list.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-app]");
  if (!button) return;
  const row = button.parentElement;
  const next = row.nextSibling;
  row.remove();
  section.hidden = !list.children.length;
  const app = button.dataset.app;
  try {
    const response = await fetch("/approved-apps", { method: "POST", body: new URLSearchParams({ remove: app }) });
    if (response.ok) return;
  } catch {}
  // The removal may have been saved before its answer got lost: only an app
  // that is still approved comes back.
  try {
    const response = await fetch("/approved-apps");
    const { apps } = response.ok ? await response.json() : {};
    if (Array.isArray(apps) && !apps.some((approved) => approved.id === app)) return;
  } catch {}
  list.insertBefore(row, next?.parentNode === list ? next : null);
  section.hidden = false;
  failed("The app could not be removed. Try again.");
});
</script>`;
