FROM node:26.8.2-bookworm-slim@sha256:cd9f682fa2885cd1056e830424764158570061c59736a1da836bc3d73df095ae AS form
COPY infra/cloud/gcp-installer/install.ts /install.ts
RUN node --input-type=module -e "import {stripTypeScriptTypes} from 'node:module'; import fs from 'node:fs'; fs.writeFileSync('/install.js',stripTypeScriptTypes(fs.readFileSync('/install.ts','utf8')))"

FROM scratch AS installer
COPY --from=form /install.js /opt/widefleet/
COPY package.json infra/cloud/gcp-installer/installer.py infra/cloud/gcp-installer/index.html infra/cloud/gcp-installer/style.css /opt/widefleet/
COPY infra/cloud/gcp-installer/start.sh /google/devshell/bashrc.google.d/zz_widefleet.sh

FROM gcr.io/cloudshell-images/cloudshell@sha256:e2d6967ade3c6f64be35bd0548295f2b0bfa5147356bce8396deb61ff6814dcf
COPY --link --from=installer / /
