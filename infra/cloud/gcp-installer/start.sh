# The image-only link doesn't clone or run any repository. Let Cloud Shell
# finish initializing its gcloud configuration before the first prompt.
if [[ $- == *i* && -z ${WIDEFLEET_INSTALLER_STARTED:-} && $EUID -ne 0 ]]; then
  widefleet_first_prompt() {
    [[ -z ${WIDEFLEET_INSTALLER_STARTED:-} ]] || return 0
    export WIDEFLEET_INSTALLER_STARTED=1
    /usr/bin/python3 -I /opt/widefleet/installer.py
  }
  PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND; }widefleet_first_prompt"
fi
