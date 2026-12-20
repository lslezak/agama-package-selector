// Login with the Agama root password (§8.2): POST /api/auth sets the agamaToken cookie.

import {
  ActionGroup,
  Alert,
  Bullseye,
  Button,
  Card,
  CardBody,
  CardTitle,
  Form,
  FormGroup,
  TextInput,
  Title,
} from "@patternfly/react-core";
import { useState, type FormEvent } from "react";
import { ApiError, login } from "../api/agama.ts";
import { _ } from "../i18n.ts";

export function LoginView({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await login(password);
      onLoggedIn();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 401
          ? _("Could not log in. Please, make sure that the password is correct.")
          : String(err instanceof Error ? err.message : err),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Bullseye style={{ minHeight: "100vh" }}>
      <Card style={{ width: "min(28rem, 95vw)" }}>
        <CardTitle>
          <Title headingLevel="h1" size="xl">
            {_("Package selection")}
          </Title>
        </CardTitle>
        <CardBody>
          <p className="pf-v6-u-mb-md">
            {_("Log in with the installer password to select packages for installation.")}
          </p>
          {error && <Alert variant="danger" isInline isPlain title={error} className="pf-v6-u-mb-md" />}
          <Form onSubmit={(e) => void submit(e)}>
            <FormGroup label={_("Password")} fieldId="password">
              <TextInput
                id="password"
                type="password"
                value={password}
                onChange={(_e, v) => setPassword(v)}
                autoFocus
              />
            </FormGroup>
            <ActionGroup>
              <Button type="submit" variant="primary" isLoading={busy} isDisabled={busy || !password}>
                {_("Log in")}
              </Button>
            </ActionGroup>
          </Form>
        </CardBody>
      </Card>
    </Bullseye>
  );
}
