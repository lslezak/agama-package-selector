// Startup flow (§8.2): authentication → Agama state → stage check → package data.

import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { checkAuth, UnauthorizedError, UnsupportedApiError } from "./api/agama.ts";
import { AppHeader } from "./components/AppHeader.tsx";
import { LoginView } from "./components/LoginView.tsx";
import { PackagesPage } from "./components/PackagesPage.tsx";
import { ErrorView, InstallationNotice, Loading, UnsupportedAgama } from "./components/StateViews.tsx";
import { UnofficialNotice } from "./components/UnofficialNotice.tsx";
import { agamaKeys, useAgama } from "./hooks/useAgama.ts";
import { _, setLocale } from "./i18n.ts";

const AUTH_KEY = agamaKeys.auth;

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: (count, error) =>
          !(error instanceof UnauthorizedError || error instanceof UnsupportedApiError) && count < 2,
      },
    },
    // A 401 anywhere: back to the login page (§8.8).
    queryCache: new QueryCache({
      onError: (e) => e instanceof UnauthorizedError && client.setQueryData(AUTH_KEY, false),
    }),
    mutationCache: new MutationCache({
      onError: (e) => e instanceof UnauthorizedError && client.setQueryData(AUTH_KEY, false),
    }),
  });
  return client;
}

/**
 * Agama's UI language (§12a): loads its catalog and returns a key that changes with the shown
 * language, or undefined until the first one is applied. English when Agama reports none.
 */
function useUiLanguage(locale: string | undefined, settled: boolean): string | undefined {
  const [key, setKey] = useState<string>();
  useEffect(() => {
    if (locale === undefined && !settled) return;
    let current = true;
    void setLocale(locale ?? "en_US").then((k) => current && setKey(k));
    return () => {
      current = false;
    };
  }, [locale, settled]);
  return key;
}

function Installer() {
  const agama = useAgama();
  const language = useUiLanguage(agama.system.data?.l10n?.locale, agama.system.isSuccess || agama.system.isError);
  const products = agama.system.data?.products;
  const productId = agama.config.data?.product?.id;
  const product = products?.find((p) => p.id === productId) ?? (productId ? { name: productId } : undefined);
  const stage = agama.status.data?.stage;

  let body;
  if (agama.status.error instanceof UnsupportedApiError)
    body = <UnsupportedAgama message={agama.status.error.message} />;
  else if (agama.status.error)
    body = <ErrorView error={agama.status.error} onRetry={() => void agama.status.refetch()} />;
  else if (!stage || !language) body = <Loading />;
  // Unmounting the packages page terminates the worker and drops the model (§8.7).
  else if (stage !== "configuring") body = <InstallationNotice />;
  else
    body = (
      <>
        <PackagesPage agama={agama} />
        <UnofficialNotice />
      </>
    );

  // A new language remounts the page with the new texts; the draft and the view state survive in
  // the session storage and the location hash.
  return (
    <div className="aps-app" key={language}>
      <AppHeader product={product} connection={agama.connection} />
      {body}
    </div>
  );
}

function Root() {
  const client = useQueryClient();
  const auth = useQuery({ queryKey: AUTH_KEY, queryFn: checkAuth, staleTime: Infinity });
  if (auth.error instanceof UnsupportedApiError) return <UnsupportedAgama message={auth.error.message} />;
  if (auth.error) return <ErrorView error={auth.error} onRetry={() => void auth.refetch()} />;
  if (auth.data === undefined) return <Loading text={_("Connecting to the installer…")} />;
  if (!auth.data) {
    return (
      <LoginView
        onLoggedIn={() => {
          // Drop data fetched without a session, then show the page.
          void client.resetQueries({ predicate: (q) => q.queryKey[0] !== AUTH_KEY[0] });
          client.setQueryData(AUTH_KEY, true);
        }}
      />
    );
  }
  return <Installer />;
}

export function App({ client }: { client?: QueryClient }) {
  const queryClient = useMemo(() => client ?? createQueryClient(), [client]);
  return (
    <QueryClientProvider client={queryClient}>
      <Root />
    </QueryClientProvider>
  );
}
