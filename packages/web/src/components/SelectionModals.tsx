// The Review modal (pending changes) and the "Manually selected" quick view (§8.5),
// which also lists the names that are not available.

import { Button, Label, Modal, ModalBody, ModalFooter, ModalHeader, Title } from "@patternfly/react-core";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";
import { _, format, n_ } from "../i18n.ts";
import type { Draft } from "../model/draft.ts";
import { compareNames } from "../model/names.ts";
import type { RowModel } from "../model/rows.ts";

function summaryOf(model: RowModel, name: string): string | undefined {
  const row = model.rowOfName.get(name);
  return row === undefined ? undefined : model.index.summary[model.rowBest[row]!];
}

function NameList({
  model,
  names,
  label,
  action,
  onAction,
  disabled,
  tag,
}: {
  model: RowModel;
  names: string[];
  label: string;
  action: (name: string) => string;
  onAction: (name: string) => void;
  disabled?: boolean | undefined;
  /** A label after the name, for example "Pending remove". */
  tag?: (name: string) => string | undefined;
}) {
  return (
    <Table variant="compact" aria-label={label} className="pf-v6-u-mb-md aps-name-list">
      <Thead>
        <Tr>
          <Th width={35}>{_("Name")}</Th>
          <Th>{_("Summary")}</Th>
          <Th width={20} screenReaderText={_("Actions")} />
        </Tr>
      </Thead>
      <Tbody>
        {names.map((name) => {
          const summary = summaryOf(model, name);
          const t = tag?.(name);
          return (
            <Tr key={name}>
              <Td dataLabel={_("Name")} className="aps-break">
                {name}{" "}
                {t && (
                  <Label color="orange" variant="outline" isCompact>
                    {t}
                  </Label>
                )}
              </Td>
              <Td dataLabel={_("Summary")}>
                {summary ?? (
                  <Label color="red" variant="outline" isCompact>
                    {_("Not found")}
                  </Label>
                )}
              </Td>
              <Td>
                <Button variant="link" isInline onClick={() => onAction(name)} isDisabled={disabled}>
                  {action(name)}
                </Button>
              </Td>
            </Tr>
          );
        })}
      </Tbody>
    </Table>
  );
}

export function ReviewModal({
  model,
  draft,
  onUndo,
  onApply,
  onClose,
  busy,
}: {
  model: RowModel;
  draft: Draft;
  onUndo: (name: string) => void;
  onApply: () => void;
  onClose: () => void;
  busy: boolean;
}) {
  const unavailable = draft.add.filter((n) => !model.rowOfName.has(n)).length;
  return (
    <Modal isOpen onClose={onClose} variant="medium" aria-labelledby="aps-review-title">
      <ModalHeader title={_("Review the changes")} labelId="aps-review-title" />
      <ModalBody>
        {draft.add.length === 0 && draft.remove.length === 0 && <p>{_("There are no pending changes.")}</p>}
        {draft.add.length > 0 && (
          <>
            <Title headingLevel="h3" size="md">
              {format(n_("%d package to add", "%d packages to add", draft.add.length), draft.add.length)}
            </Title>
            <NameList
              model={model}
              names={draft.add}
              label={_("Packages to add")}
              action={() => _("Undo")}
              onAction={onUndo}
              disabled={busy}
            />
          </>
        )}
        {draft.remove.length > 0 && (
          <>
            <Title headingLevel="h3" size="md">
              {format(n_("%d package to remove", "%d packages to remove", draft.remove.length), draft.remove.length)}
            </Title>
            <NameList
              model={model}
              names={draft.remove}
              label={_("Packages to remove")}
              action={() => _("Undo")}
              onAction={onUndo}
              disabled={busy}
            />
          </>
        )}
        {unavailable > 0 && (
          <p className="aps-muted">
            {_("Packages that are not found in the repositories make the installer report an issue.")}
          </p>
        )}
      </ModalBody>
      <ModalFooter>
        <Button
          variant="primary"
          onClick={onApply}
          isDisabled={busy || (draft.add.length === 0 && draft.remove.length === 0)}
          isLoading={busy}
        >
          {_("Apply")}
        </Button>
        <Button variant="link" onClick={onClose}>
          {_("Cancel")}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

/** Every name of software.packages plus the pending additions, unknown names included. */
export function SelectedModal({
  model,
  applied,
  draft,
  onToggle,
  onClose,
  busy,
}: {
  model: RowModel;
  applied: readonly string[];
  draft: Draft;
  onToggle: (name: string) => void;
  onClose: () => void;
  busy: boolean;
}) {
  const names = [...new Set([...applied, ...draft.add])].sort(compareNames);
  const removing = new Set(draft.remove);
  const adding = new Set(draft.add);
  return (
    <Modal isOpen onClose={onClose} variant="medium" aria-labelledby="aps-selected-title">
      <ModalHeader title={_("Manually selected packages")} labelId="aps-selected-title" />
      <ModalBody>
        {names.length === 0 ? (
          <p>{_("You have not selected any packages.")}</p>
        ) : (
          <NameList
            model={model}
            names={names}
            label={_("Manually selected packages")}
            action={(n) =>
              adding.has(n) ? _("Undo the addition") : removing.has(n) ? _("Undo the removal") : _("Remove")
            }
            onAction={onToggle}
            disabled={busy}
            tag={(n) => (adding.has(n) ? _("Pending add") : removing.has(n) ? _("Pending remove") : undefined)}
          />
        )}
        {draft.remove.length + draft.add.length > 0 && (
          <p className="aps-muted">{_("Changes are pending until they are applied.")}</p>
        )}
      </ModalBody>
      <ModalFooter>
        <Button variant="link" onClick={onClose}>
          {_("Done")}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
