"""Embed the matching installer in a directly uploadable CloudFormation template."""
import os
from pathlib import Path
from textwrap import indent

cloud = Path("infra/cloud")
template = (cloud / "aws/stack.yaml").read_text()
script = (cloud / "client-tools.sh").read_text() + (cloud / "aws/install.sh").read_text()
template = template.replace("VERSION_FROM_RELEASE", os.environ["VERSION"])
template = template.replace("                  # INSTALLER", indent(script, " " * 18))
(Path(os.environ["RELEASE_IMAGES"]) / "widefleet-aws.yaml").write_text(template)
