type Plan = {
  project: string;
  region: string;
  account: string;
  automatic: boolean;
  roles: string[];
  customRoles: Record<string, { id: string; permissions: string[]; condition?: string }>;
  host: string;
  email: string;
  missing: string[];
};

type Progress = { plan: Plan } & (
  | {
      stage:
        | "starting"
        | "enabling"
        | "accounts"
        | "granting"
        | "deploying"
        | "finishing"
        | "checking";
    }
  | { stage: "done"; setup: string }
  | { stage: "stopped"; message: string }
);

type Responses = {
  projects: { projects: string[] };
  enable: Record<string, never>;
  options: { required: string[] } | { zones: Record<string, string>; accounts: string[] };
  review: { review: string; plan: Plan };
  install: Progress;
  status: { version: string; regions: Record<string, string> } & (
    | { stage: "configure" }
    | Progress
  );
};

function byId(id: string) {
  const element = document.getElementById(id);

  if (!element) throw new Error("Missing installer element " + id);

  return element;
}

function control<T extends HTMLElement>(id: string, type: new () => T) {
  const element = byId(id);

  if (!(element instanceof type)) throw new Error("Invalid installer control " + id);

  return element;
}

const project = control("project", HTMLSelectElement);

const review = control("review", HTMLButtonElement);

const install = control("install", HTMLButtonElement);

let reviewId: string;

let timer: number | undefined;

async function api<K extends keyof Responses>(action: K, data: Record<string, string> = {}) {
  const response = await fetch("/api/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Widefleet-Installer": "1" },
    body: JSON.stringify(data),
  });

  // SAFETY: Installer.dispatch returns the matching response for each route in this image.
  const result = (await response.json()) as Responses[K] & { error?: string };

  if (!response.ok) throw new Error(result.error || "Refresh the installer and try again.");

  return result;
}

function report(message: string, retry?: () => void) {
  byId("message").textContent = message;
  byId("retry").hidden = !retry;
  byId("retry").onclick = retry ?? null;
  byId("error").hidden = false;
}

function select(id: string, prompt: string, entries: [string, string][]) {
  const placeholder = new Option(prompt, "", true, true);
  placeholder.disabled = true;
  byId(id).replaceChildren(placeholder, ...entries.map(([value, name]) => new Option(name, value)));
}

function step(index: number) {
  byId("error").hidden = true;
  byId("configure").hidden = index !== 0;
  byId("result").hidden = index === 0;
  byId("confirm").hidden = index !== 1;
  byId("progress").hidden = index !== 2;

  for (const [position, item] of document.querySelectorAll("li").entries()) {
    if (position === index) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  }
}

async function options() {
  const id = project.value;
  control("console", HTMLAnchorElement).href =
    "https://console.cloud.google.com/home/dashboard?project=" + id;
  byId("error").hidden = true;
  byId("requirements").hidden = true;
  control("fields", HTMLFieldSetElement).disabled = true;
  review.disabled = true;
  select("zone", "Loading addresses…", []);
  select("account", "Loading accounts…", []);

  try {
    const result = await api("options", { project: id });

    if (project.value !== id) return;

    const enable = control("enable", HTMLButtonElement);
    const dns = control("dns", HTMLAnchorElement);
    enable.hidden = true;

    if ("required" in result) {
      select("zone", "Choose an address", []);
      select("account", "Choose a service account", []);
      dns.hidden = true;
      byId("requirementText").textContent =
        "Enable the following APIs in " +
        id +
        " to list addresses and service accounts. This step does not install Widefleet.";
      enable.textContent =
        "Enable " +
        result.required
          .map((service) => (service === "dns.googleapis.com" ? "Cloud DNS" : "IAM"))
          .join(" and ");
      enable.onclick = () => void enableServices(id, result.required);
      enable.hidden = false;
      byId("requirements").hidden = false;

      return;
    }

    const { zones, accounts } = result;

    const addresses: [string, string][] = Object.entries(zones).map(([key, host]) => [
      key,
      host + " · " + key,
    ]);

    select("zone", "Choose an address", addresses);
    byId("account").replaceChildren(
      new Option("Create automatically", "auto", true, true),
      ...accounts.map((a) => new Option(a, a)),
    );

    if (!addresses.length) {
      byId("requirementText").textContent =
        "Create a public Cloud DNS zone for your domain and point it to Google’s nameservers. Then check again.";
      dns.href = "https://console.cloud.google.com/net-services/dns/zones?project=" + id;
      dns.hidden = false;
      byId("requirements").hidden = false;

      return;
    }

    control("fields", HTMLFieldSetElement).disabled = false;
    review.disabled = false;
  } catch (error) {
    if (project.value !== id) return;
    select("zone", "Choose an address", []);
    select("account", "Choose a service account", []);
    report(
      error instanceof Error ? error.message : "Could not reach the installer.",
      () => void options(),
    );
  }
}

async function enableServices(id: string, services: string[]) {
  const enable = control("enable", HTMLButtonElement);
  const recheck = control("recheck", HTMLButtonElement);

  if (project.value !== id || enable.disabled) return;
  const label = enable.textContent;
  project.disabled = enable.disabled = recheck.disabled = true;
  enable.textContent = "Enabling APIs…";
  byId("error").hidden = true;

  try {
    await api("enable", { project: id, services: services.join(",") });
    await options();
  } catch (error) {
    report(error instanceof Error ? error.message : "Check the API status in Google Cloud.");
  } finally {
    project.disabled = enable.disabled = recheck.disabled = false;

    if (enable.textContent === "Enabling APIs…") enable.textContent = label;
  }
}

function summary(plan: Plan) {
  const list = byId("summary");
  list.replaceChildren();

  for (const [label, value] of [
    ["Project", plan.project],
    ["Region", plan.region],
    ["Address", plan.host],
    ["Administrator", plan.email],
    [plan.automatic ? "New account" : "Service account", plan.account],
  ] as const) {
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value;
    list.append(term, description);
  }
}

function permissions(plan: Plan) {
  byId("newAccount").hidden = !plan.automatic;
  byId("projectRoles").textContent = plan.roles.join("\n");
  const list = byId("customRoles");
  list.replaceChildren();

  for (const [scope, role] of Object.entries(plan.customRoles)) {
    const details = document.createElement("details");
    const heading = document.createElement("summary");
    heading.textContent = scope === "project" ? "Project permissions" : scope;
    const description = document.createElement("p");
    description.textContent = [role.id, ...role.permissions].join("\n");
    details.append(heading, description);
    list.append(details);

    if (role.condition) {
      const condition = document.createElement("p");
      condition.textContent = role.condition;
      details.append(condition);
    }
  }
}

async function checkProject() {
  if (review.disabled) return;
  byId("error").hidden = true;
  project.disabled = control("fields", HTMLFieldSetElement).disabled = review.disabled = true;
  review.textContent = "Checking project…";

  try {
    const fields = Object.fromEntries(
      ["project", "zone", "region", "account"].map((id) => [
        id,
        control(id, HTMLSelectElement).value,
      ]),
    );

    const result = await api("review", {
      ...fields,
      email: control("email", HTMLInputElement).value.trim(),
    });

    reviewId = result.review;
    summary(result.plan);
    permissions(result.plan);
    byId("title").textContent = "Review installation";
    byId("description").textContent = "Check your project and address before creating resources.";
    byId("apis").textContent = result.plan.missing.join(", ") || "All required APIs are enabled.";
    step(1);
    byId("title").focus();
  } catch (error) {
    report(error instanceof Error ? error.message : "Could not reach the installer.");
  } finally {
    project.disabled = control("fields", HTMLFieldSetElement).disabled = review.disabled = false;
    review.textContent = "Review installation →";
  }
}

control("back", HTMLButtonElement).onclick = () => {
  step(0);
  project.focus();
};

function progress(status: Progress) {
  const { stage, plan } = status;
  step(2);
  summary(plan);
  const finished = stage === "done";
  const stopped = stage === "stopped";
  byId("title").textContent = finished
    ? "Widefleet is deployed"
    : stopped
      ? "Check your deployment"
      : "Installing Widefleet";
  byId("description").textContent = stopped
    ? status.message
    : {
        starting: "Preparing your project…",
        enabling: "Enabling the required Google Cloud APIs…",
        accounts: "Creating the service accounts and granting the reviewed permissions…",
        granting: "Waiting for Google to apply the new account permissions…",
        deploying: "Infrastructure Manager is applying the Widefleet Terraform configuration…",
        finishing: "Retrieving your private setup link…",
        checking: "Waiting for DNS, HTTPS and the Widefleet health check…",
        done: "Create your administrator passkey. Keep this one-time link private.",
      }[stage];
  byId("notice").textContent = finished
    ? "Widefleet is responding over HTTPS at " + plan.host + "."
    : stopped
      ? "Resources may still be running and incurring charges. Check Google Cloud before retrying."
      : "Keep this Cloud Shell session open. Closing it won’t cancel a deployment already submitted to Google.";
  control("manager", HTMLAnchorElement).href =
    "https://console.cloud.google.com/infra-manager?project=" + plan.project;
  control("setup", HTMLAnchorElement).hidden = !finished;

  if (finished) control("setup", HTMLAnchorElement).href = status.setup;

  if (!finished && !stopped) timer = window.setTimeout(() => void refresh(), 4000);
}

async function refresh() {
  clearTimeout(timer);
  byId("error").hidden = true;

  try {
    const status = await api("status");
    byId("version").textContent = status.version;

    if (status.stage !== "configure") {
      progress(status);

      return;
    }

    step(0);
    select(
      "region",
      "Choose a region",
      Object.entries(status.regions).map(([id, name]) => [id, name + " · " + id]),
    );
    select("zone", "Choose an address", []);
    select("account", "Choose a service account", []);
    const { projects } = await api("projects");

    if (!projects.length) throw new Error("No active projects found. Check your Google account.");
    select(
      "project",
      "Choose a project",
      projects.map((id) => [id, id]),
    );
    project.disabled = false;
  } catch (error) {
    report(
      error instanceof Error ? error.message : "Could not reach the installer.",
      () => void refresh(),
    );
  }
}

async function start() {
  install.disabled = control("back", HTMLButtonElement).disabled = true;
  install.textContent = "Confirming project…";

  try {
    progress(await api("install", { review: reviewId }));
  } catch (error) {
    // A lost response can mean Google has already started the deployment.
    install.hidden = true;
    report(error instanceof Error ? error.message : "Could not reach the installer.", () =>
      location.reload(),
    );
  }
}

byId("settings").onsubmit = (event) => {
  event.preventDefault();
  void checkProject();
};

install.onclick = () => void start();

project.onchange = () => void options();

byId("recheck").onclick = () => void options();

void refresh();
