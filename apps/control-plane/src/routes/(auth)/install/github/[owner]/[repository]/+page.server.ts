import { error } from "@sveltejs/kit";
import { githubTemplateId } from "@platform/contracts";
import { openOrganization } from "#server/page-auth";
import type { PageServerLoad } from "./$types";

// The address an app's README links to. It names no organization, so the visitor's is
// opened or chosen before the app's install page.
export const load: PageServerLoad = ({ params }) => {
  const template = githubTemplateId.safeParse(`github/${params.owner}/${params.repository}`);

  if (!template.success) error(404, "Not found");

  return openOrganization(`/catalog/templates/${template.data}`);
};
