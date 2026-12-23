// The notice shown once per browser session (§8.5): the page is an unofficial extension, what it
// cannot do, and where the project is.

import { Button, Content, List, ListItem, Modal, ModalBody, ModalFooter, ModalHeader } from "@patternfly/react-core";
import { useState } from "react";
import { _ } from "../i18n.ts";

/** Set in the session storage once the notice was closed: a reload does not show it again. */
export const NOTICE_KEY = "aps-notice-seen";

function wasSeen(): boolean {
  try {
    return sessionStorage.getItem(NOTICE_KEY) !== null;
  } catch {
    return false;
  }
}

export function UnofficialNotice() {
  const [open, setOpen] = useState(() => !wasSeen());
  if (!open) return null;
  const close = () => {
    try {
      sessionStorage.setItem(NOTICE_KEY, "1");
    } catch {
      // Without a storage it is shown again after a reload.
    }
    setOpen(false);
  };
  return (
    <Modal
      isOpen
      onClose={close}
      variant="medium"
      elementToFocus="#aps-notice-continue"
      aria-labelledby="aps-notice-title"
      aria-describedby="aps-notice-text"
      className="aps-notice"
    >
      <ModalHeader title={_("Unofficial Agama extension")} titleIconVariant="warning" labelId="aps-notice-title" />
      <ModalBody id="aps-notice-text">
        <Content component="p">
          {_(
            "This package selection is an unofficial extension. It is not part of the Agama installer and it is not supported by the Agama project.",
          )}
        </Content>
        <Content component="p">{_("Known limitations:")}</Content>
        <List>
          <ListItem>
            {_(
              "Packages can only be added. Packages needed by the product, by the selected patterns or by other packages cannot be deselected.",
            )}
          </ListItem>
          <ListItem>
            {_(
              "Packages are selected by name. The installer decides which version, architecture and repository is used.",
            )}
          </ListItem>
          <ListItem>
            {_(
              "The list of all packages to install is exact only when the package selector is installed with the inst.dud= boot option, which also sets inst.solver_testcase=1, or when that option is set directly. Otherwise it is an estimate.",
            )}
          </ListItem>
          <ListItem>{_("Package summaries and descriptions are available only in English.")}</ListItem>
        </List>
        <Content component="p" className="pf-v6-u-mt-md">
          {_("Security and privacy:")}
        </Content>
        <List>
          <ListItem>
            {_(
              "When installed with the inst.dud= boot option, this extension disables remote access to the whole installer (inst.remote=0). To allow it, boot with inst.remote=1.",
            )}
          </ListItem>
          <ListItem>
            {_(
              "With remote access, anyone in the network can open the login page of the installer and can see the available packages and the packages to install without logging in. Allow it only in a trusted network.",
            )}
          </ListItem>
        </List>
        <Content component="p" className="pf-v6-u-mt-md">
          {_("For more details or to report a problem see the project page:")}{" "}
          <a href={__PROJECT_URL__} target="_blank" rel="noreferrer">
            {__PROJECT_URL__}
          </a>
        </Content>
      </ModalBody>
      <ModalFooter>
        <Button id="aps-notice-continue" variant="primary" onClick={close}>
          {_("Continue")}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
