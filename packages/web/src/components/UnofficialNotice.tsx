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
              "The list of all packages to install is exact only with inst.solver_testcase=1. This extension sets it unless the option was given at boot. Otherwise the list is an estimate.",
            )}
          </ListItem>
          <ListItem>{_("Package summaries and descriptions are available only in English.")}</ListItem>
        </List>
        <Content component="p" className="pf-v6-u-mt-md">
          {_("Security and privacy:")}
        </Content>
        <List>
          <ListItem>
            {_("All communication with the installer, including passwords, passes through this extension.")}
          </ListItem>
          <ListItem>{_("This extension does not collect any data and does not send anything outside Agama.")}</ListItem>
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
